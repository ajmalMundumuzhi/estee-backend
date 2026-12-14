const mongoose = require("mongoose");

const Product = require("../../models/Product");
const ProductVariant = require("../../models/ProductVariant");
const InventoryLog = require("../../models/InventoryLogs");

const {
  normalizeCountryCode,
  resolveMarket,
  getConfiguredMarkets,
  getSizeMarket,
  getTotalStock
} = require("../../utils/market");

function makeError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function normalize(value) {
  return String(value || "").trim().toLowerCase();
}

function validateId(value, label) {
  if (!mongoose.isValidObjectId(value)) {
    throw makeError(`Invalid ${label}`);
  }
}

function getPagination(query = {}) {
  return {
    page: Math.max(
      1,
      Number.parseInt(query.page, 10) || 1
    ),
    limit: Math.min(
      100,
      Math.max(
        1,
        Number.parseInt(query.limit, 10) || 20
      )
    )
  };
}

function getLowStockThreshold(query = {}) {
  if (
    query.lowStockThreshold === undefined ||
    query.lowStockThreshold === ""
  ) {
    return 5;
  }

  const threshold = Number(query.lowStockThreshold);

  if (
    !Number.isSafeInteger(threshold) ||
    threshold < 0
  ) {
    throw makeError("Invalid low stock threshold");
  }

  return threshold;
}

function getStockStatus(
  configured,
  active,
  stock,
  threshold
) {
  if (!configured) return "unavailable";
  if (!active) return "inactive";
  if (stock === 0) return "out_of_stock";
  if (stock <= threshold) return "low_stock";

  return "in_stock";
}

async function adjustStock({
  variantId,
  sizeOptionId,
  countryCode,
  action,
  quantity,
  reason,
  performedBy
}) {
  validateId(variantId, "variant ID");
  validateId(sizeOptionId, "size option ID");

  const code = normalizeCountryCode(countryCode);

  if (!/^[A-Z]{2}$/.test(code)) {
    throw makeError("Country code is required");
  }

  if (!["increase", "decrease", "set"].includes(action)) {
    throw makeError("Invalid stock adjustment action");
  }

  if (
    quantity === null ||
    quantity === undefined ||
    typeof quantity === "boolean" ||
    String(quantity).trim() === ""
  ) {
    throw makeError("Stock quantity is required");
  }

  const amount = Number(quantity);

  if (
    !Number.isSafeInteger(amount) ||
    amount < 0
  ) {
    throw makeError(
      "Quantity must be a non-negative whole number"
    );
  }

  if (action !== "set" && amount <= 0) {
    throw makeError(
      "Increase and decrease quantities must be greater than zero"
    );
  }

  const adjustmentReason = String(reason || "").trim();

  if (!adjustmentReason) {
    throw makeError("Adjustment reason is required");
  }

  if (adjustmentReason.length > 500) {
    throw makeError(
      "Adjustment reason cannot exceed 500 characters"
    );
  }

  const session = await mongoose.startSession();

  let result;

  try {
    await session.withTransaction(async () => {
      const configuredMarket = await resolveMarket(
        code,
        session
      );

      const variant = await ProductVariant.findById(
        variantId
      ).session(session);

      if (!variant) {
        throw makeError(
          "Product variant not found",
          404
        );
      }

      const sizeOption = variant.sizes.id(
        sizeOptionId
      );

      if (!sizeOption) {
        throw makeError(
          "Product size option not found",
          404
        );
      }

      const market = getSizeMarket(
        sizeOption,
        code
      );

      if (!market) {
        throw makeError(
          "Configure the product price for this country before adjusting stock"
        );
      }

      if (
        market.currency !== configuredMarket.currency
      ) {
        throw makeError(
          "Product market currency does not match the configured country currency"
        );
      }

      const previousStock = Number(market.stock);

      if (
        !Number.isSafeInteger(previousStock) ||
        previousStock < 0
      ) {
        throw makeError(
          "Existing market stock is invalid",
          409
        );
      }

      let newStock;

      switch (action) {
        case "increase":
          newStock = previousStock + amount;
          break;

        case "decrease":
          newStock = previousStock - amount;
          break;

        case "set":
          newStock = amount;
          break;
      }

      if (
        !Number.isSafeInteger(newStock) ||
        newStock < 0
      ) {
        throw makeError(
          "Insufficient stock or invalid resulting quantity"
        );
      }

      const product = await Product.findById(
        variant.productId
      )
        .select("name")
        .session(session);

      if (!product) {
        throw makeError("Product not found", 404);
      }

      market.stock = newStock;

      const totalStock = getTotalStock(sizeOption);

      if (!Number.isSafeInteger(totalStock)) {
        throw makeError(
          "Total stock exceeds the supported quantity"
        );
      }

      sizeOption.stock = totalStock;

      await variant.save({ session });

      const [log] = await InventoryLog.create(
        [
          {
            productId: variant.productId,
            variantId: variant._id,
            sizeOptionId: sizeOption._id,
            productName: product.name,
            color: variant.color,
            size: sizeOption.size,
            sku: sizeOption.sku || "",
            countryCode: code,
            country: configuredMarket.country,
            currency: configuredMarket.currency,
            action,
            quantityChange: newStock - previousStock,
            previousStock,
            newStock,
            reason: adjustmentReason,
            performedBy: performedBy || null,
            source: "manual"
          }
        ],
        { session }
      );

      result = {
        productId: variant.productId,
        variantId: variant._id,
        sizeOptionId: sizeOption._id,
        countryCode: code,
        country: configuredMarket.country,
        currency: configuredMarket.currency,
        price: market.price,
        previousStock,
        stock: newStock,
        totalStock,
        log
      };
    });
  } finally {
    await session.endSession();
  }

  return result;
}

async function buildInventoryRows(query = {}) {
  const threshold = getLowStockThreshold(query);

  const selectedCountry = query.countryCode
    ? normalizeCountryCode(query.countryCode)
    : "";

  const configuredMarkets = selectedCountry
    ? [await resolveMarket(selectedCountry)]
    : await getConfiguredMarkets();

  const productFilter = {};

  if (query.productId) {
    validateId(query.productId, "product ID");
    productFilter._id = query.productId;
  }

  if (query.categoryId) {
    validateId(query.categoryId, "category ID");

    productFilter.$or = [
      { categoryId: query.categoryId },
      { subcategoryIds: query.categoryId }
    ];
  }

  const products = await Product.find(productFilter)
    .select(
      "name slug categoryId subcategoryIds isActive isSoldOut"
    )
    .lean();

  const productMap = new Map(
    products.map(product => [
      String(product._id),
      product
    ])
  );

  const variantFilter = {
    productId: {
      $in: products.map(product => product._id)
    }
  };

  if (query.variantId) {
    validateId(query.variantId, "variant ID");
    variantFilter._id = query.variantId;
  }

  if (query.sizeOptionId) {
    validateId(
      query.sizeOptionId,
      "size option ID"
    );

    variantFilter["sizes._id"] =
      query.sizeOptionId;
  }

  const variants = await ProductVariant.find(
    variantFilter
  ).lean();

  const search = normalize(query.search);
  const colorFilter = normalize(query.color);
  const sizeFilter = normalize(query.size);

  const rows = [];

  for (const variant of variants) {
    const product = productMap.get(
      String(variant.productId)
    );

    if (!product) continue;

    if (
      colorFilter &&
      normalize(variant.color) !== colorFilter
    ) {
      continue;
    }

    for (const size of variant.sizes || []) {
      if (
        query.sizeOptionId &&
        String(size._id) !== String(query.sizeOptionId)
      ) {
        continue;
      }

      if (
        sizeFilter &&
        normalize(size.size) !== sizeFilter
      ) {
        continue;
      }

      if (search) {
        const searchableText = [
          product.name,
          product.slug,
          variant.color,
          size.size,
          size.sku
        ]
          .map(normalize)
          .join(" ");

        if (!searchableText.includes(search)) {
          continue;
        }
      }

      for (const country of configuredMarkets) {
        const market = getSizeMarket(
          size,
          country.countryCode
        );

        const configured = Boolean(
          market &&
          market.currency === country.currency &&
          Number.isFinite(market.price) &&
          market.price >= 0
        );

        const active =
          configured &&
          product.isActive !== false &&
          variant.isActive !== false &&
          size.isActive !== false &&
          market.isActive !== false;

        const stock = configured
          ? Number(market.stock || 0)
          : 0;

        const price = configured
          ? market.price
          : null;

        const status = getStockStatus(
          configured,
          active,
          stock,
          threshold
        );

        rows.push({
          productId: product._id,
          productName: product.name,
          slug: product.slug,
          categoryId: product.categoryId,
          variantId: variant._id,
          sizeOptionId: size._id,
          color: variant.color,
          size: size.size,
          sku: size.sku || "",
          image: variant.images?.[0] || "",
          weightGrams: size.weightGrams,
          countryCode: country.countryCode,
          country: country.country,
          currency: country.currency,
          price,
          compareAtPrice: configured
            ? market.compareAtPrice ?? null
            : null,
          stock,
          totalStock: getTotalStock(size),
          isConfigured: configured,
          isActive: active,
          isAvailable:
            active && product.isSoldOut !== true,
          isSoldOut:
            active &&
            (
              stock === 0 ||
              product.isSoldOut === true
            ),
          status,
          inventoryValue: configured
            ? stock * price
            : 0,
          updatedAt: variant.updatedAt
        });
      }
    }
  }

  return {
    rows,
    countries: configuredMarkets,
    lowStockThreshold: threshold
  };
}

function summarizeRows(rows, countries) {
  const countryMap = new Map(
    countries.map(country => [
      country.countryCode,
      {
        countryCode: country.countryCode,
        country: country.country,
        currency: country.currency,
        totalStock: 0,
        availableStock: 0,
        totalItems: 0,
        configuredItems: 0,
        unavailableItems: 0,
        inactiveItems: 0,
        inStockItems: 0,
        lowStockItems: 0,
        outOfStockItems: 0,
        inventoryValue: 0
      }
    ])
  );

  const summary = {
    totalProducts: new Set(
      rows.map(row => String(row.productId))
    ).size,
    totalVariants: new Set(
      rows.map(row => String(row.variantId))
    ).size,
    totalSizeOptions: new Set(
      rows.map(row => String(row.sizeOptionId))
    ).size,
    totalItems: rows.length,
    totalStock: 0,
    availableStock: 0,
    configuredItems: 0,
    unavailableItems: 0,
    inactiveItems: 0,
    inStockItems: 0,
    lowStockItems: 0,
    outOfStockItems: 0
  };

  for (const row of rows) {
    const country = countryMap.get(
      row.countryCode
    );

    summary.totalStock += row.stock;
    country.totalStock += row.stock;
    country.totalItems++;

    if (row.isAvailable) {
      summary.availableStock += row.stock;
      country.availableStock += row.stock;
    }

    if (row.isConfigured) {
      summary.configuredItems++;
      country.configuredItems++;
    }

    switch (row.status) {
      case "unavailable":
        summary.unavailableItems++;
        country.unavailableItems++;
        break;

      case "inactive":
        summary.inactiveItems++;
        country.inactiveItems++;
        break;

      case "out_of_stock":
        summary.outOfStockItems++;
        country.outOfStockItems++;
        break;

      case "low_stock":
        summary.lowStockItems++;
        country.lowStockItems++;
        break;

      case "in_stock":
        summary.inStockItems++;
        country.inStockItems++;
        break;
    }

    country.inventoryValue += row.inventoryValue;
  }

  return {
    ...summary,
    countries: [...countryMap.values()].map(country => ({
      ...country,
      inventoryValue: Number(
        country.inventoryValue.toFixed(2)
      )
    }))
  };
}

async function listInventory(query = {}) {
  const { page, limit } = getPagination(query);

  const {
    rows,
    countries,
    lowStockThreshold
  } = await buildInventoryRows(query);

  const summary = summarizeRows(rows, countries);

  const allowedStatuses = [
    "unavailable",
    "inactive",
    "out_of_stock",
    "low_stock",
    "in_stock"
  ];

  const status = normalize(query.status);

  if (
    status &&
    status !== "all" &&
    !allowedStatuses.includes(status)
  ) {
    throw makeError("Invalid inventory status");
  }

  let filtered = rows;

  if (status && status !== "all") {
    filtered = filtered.filter(
      row => row.status === status
    );
  }

  if (query.configured !== undefined) {
    const configured =
      String(query.configured) === "true";

    filtered = filtered.filter(
      row => row.isConfigured === configured
    );
  }

  const compareNames = (a, b) =>
    a.productName.localeCompare(
      b.productName,
      undefined,
      { sensitivity: "base" }
    );

  switch (query.sort) {
    case "stock-asc":
      filtered.sort(
        (a, b) =>
          a.stock - b.stock ||
          compareNames(a, b)
      );
      break;

    case "stock-desc":
      filtered.sort(
        (a, b) =>
          b.stock - a.stock ||
          compareNames(a, b)
      );
      break;

    case "name-desc":
      filtered.sort(
        (a, b) => compareNames(b, a)
      );
      break;

    case "updated":
      filtered.sort(
        (a, b) =>
          new Date(b.updatedAt).getTime() -
          new Date(a.updatedAt).getTime()
      );
      break;

    case "name-asc":
    default:
      filtered.sort(compareNames);
      break;
  }

  const total = filtered.length;
  const skip = (page - 1) * limit;

  return {
    items: filtered.slice(skip, skip + limit),
    countries,
    summary,
    lowStockThreshold,
    page,
    limit,
    total,
    pages: Math.ceil(total / limit),
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit)
    }
  };
}

async function getSummary(query = {}) {
  const {
    rows,
    countries,
    lowStockThreshold
  } = await buildInventoryRows(query);

  return {
    ...summarizeRows(rows, countries),
    lowStockThreshold
  };
}

async function getHistory(query = {}) {
  const { page, limit } = getPagination(query);

  const filter = {};

  for (const field of [
    "productId",
    "variantId",
    "sizeOptionId",
    "orderId"
  ]) {
    if (query[field]) {
      validateId(query[field], field);
      filter[field] = query[field];
    }
  }

  if (query.countryCode) {
    const countryCode = normalizeCountryCode(
      query.countryCode
    );

    if (!/^[A-Z]{2}$/.test(countryCode)) {
      throw makeError("Invalid country code");
    }

    filter.countryCode = countryCode;
  }

  if (query.action) {
    if (
      !["increase", "decrease", "set"]
        .includes(query.action)
    ) {
      throw makeError("Invalid inventory action");
    }

    filter.action = query.action;
  }

  if (query.source) {
    if (
      ![
        "manual",
        "order",
        "cancellation",
        "expiry",
        "migration"
      ].includes(query.source)
    ) {
      throw makeError("Invalid inventory source");
    }

    filter.source = query.source;
  }

  if (query.from || query.to) {
    filter.createdAt = {};

    if (query.from) {
      const from = new Date(query.from);

      if (Number.isNaN(from.getTime())) {
        throw makeError("Invalid start date");
      }

      filter.createdAt.$gte = from;
    }

    if (query.to) {
      const to = new Date(query.to);

      if (Number.isNaN(to.getTime())) {
        throw makeError("Invalid end date");
      }

      if (/^\d{4}-\d{2}-\d{2}$/.test(query.to)) {
        to.setUTCDate(to.getUTCDate() + 1);
        filter.createdAt.$lt = to;
      } else {
        filter.createdAt.$lte = to;
      }
    }
  }

  const [logs, total] = await Promise.all([
    InventoryLog.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate("productId", "name slug")
      .lean(),

    InventoryLog.countDocuments(filter)
  ]);

  return {
    logs,
    page,
    limit,
    total,
    pages: Math.ceil(total / limit)
  };
}

module.exports = {
  adjustStock,
  listInventory,
  getSummary,
  getHistory
};