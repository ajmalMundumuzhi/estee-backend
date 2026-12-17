const mongoose = require("mongoose");
const repository = require("./products.repository");
const { listFilteredProducts } = require("./products.filters");

const Product = require("../../models/Product");
const ProductVariant = require("../../models/ProductVariant");
const InventoryLog = require("../../models/InventoryLogs");
const ProductReview = require("../../models/ProductReview");
const Order = require("../../models/Order");
const Cart = require("../../models/Cart");
const Wishlist = require("../../models/Wishlist");

const {
  getConfiguredMarkets,
  resolveMarket,
  validateMarketConfigurations,
  getMarketAvailability,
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

async function prepareVariants(variants, session) {
  await validateMarketConfigurations(variants, session);

  const configuredMarkets = await getConfiguredMarkets(session);

  const primaryMarket = configuredMarkets.find(
    market => market.isPrimary
  );

  if (!primaryMarket) {
    throw makeError("Primary market is not configured");
  }

  const colors = new Set();

  return variants.map(variant => {
    const colorKey = normalize(variant.color);

    if (colors.has(colorKey)) {
      throw makeError(`Duplicate variant colour: ${variant.color}`);
    }

    colors.add(colorKey);

    const sizeNames = new Set();

    return {
      ...variant,
      sizes: variant.sizes.map(size => {
        const sizeKey = normalize(size.size);

        if (sizeNames.has(sizeKey)) {
          throw makeError(
            `Duplicate size ${size.size} in ${variant.color}`
          );
        }

        sizeNames.add(sizeKey);

        const markets = size.markets.map(market => ({
          countryCode: market.countryCode,
          currency: market.currency,
          price: market.price,
          compareAtPrice: market.compareAtPrice ?? null,
          stock: market.stock,
          isActive: market.isActive !== false
        }));

        const primary = markets.find(
          market =>
            market.countryCode === primaryMarket.countryCode
        );

        return {
          ...size,
          markets,
          price: primary?.price ?? 0,
          compareAtPrice: primary?.compareAtPrice ?? null,
          stock: getTotalStock({ markets })
        };
      })
    };
  });
}

function projectMarketVariants(variants, market) {
  return variants
    .filter(variant => variant.isActive !== false)
    .map(variant => ({
      ...variant,
      sizes: (variant.sizes || [])
        .filter(size => size.isActive !== false)
        .map(size => {
          const availability = getMarketAvailability(
            size,
            market.countryCode
          );

          const validCurrency =
            availability.currency === market.currency;

          const available =
            availability.isAvailable && validCurrency;

          const { markets, ...publicSize } = size;

          return {
            ...publicSize,
            countryCode: market.countryCode,
            currency: market.currency,
            price: available ? availability.price : null,
            compareAtPrice: available
              ? availability.compareAtPrice
              : null,
            stock: available ? availability.stock : 0,
            isAvailable: available,
            isSoldOut: available && availability.stock <= 0
          };
        })
    }));
}

function projectProductMarket(product, market) {
  const variants = projectMarketVariants(
    product.variants || [],
    market
  );

  const sizes = variants.flatMap(
    variant => variant.sizes || []
  );

  const availableSizes = sizes.filter(
    size => size.isAvailable
  );

  const available =
    product.isActive !== false &&
    availableSizes.length > 0;

  const stock = available
    ? availableSizes.reduce(
        (total, size) => total + size.stock,
        0
      )
    : 0;

  const prices = availableSizes
    .map(size => size.price)
    .filter(Number.isFinite);

  return {
    ...product,
    variants,
    countryCode: market.countryCode,
    currency: market.currency,
    isAvailable: available,
    isSoldOut: available && stock === 0,
    marketStock: stock,
    marketPrice: available && prices.length
      ? Math.min(...prices)
      : null
  };
}

async function list(query = {}) {
  const page = Math.max(
    1,
    Math.floor(Number(query.page) || 1)
  );

  const limit = Math.min(
    100,
    Math.max(1, Math.floor(Number(query.limit) || 20))
  );

  const skip = (page - 1) * limit;
  const filter = {
    isArchived: { $ne: true }
  };

  if (query.search) {
    const search = String(query.search).trim();

    const escapedSearch = search.replace(
      /[.*+?^${}()|[\]\\]/g,
      "\\$&"
    );

    filter.$or = [
      { name: { $regex: escapedSearch, $options: "i" } },
      { slug: { $regex: escapedSearch, $options: "i" } },
      { sku: { $regex: escapedSearch, $options: "i" } }
    ];
  }

  if (query.categoryId) {
    if (!mongoose.isValidObjectId(query.categoryId)) {
      throw makeError("Invalid category ID");
    }

    filter.$and = [
      {
        $or: [
          { categoryId: query.categoryId },
          { subcategoryIds: query.categoryId }
        ]
      }
    ];
  }

  if (query.isActive !== undefined) {
    filter.isActive = String(query.isActive) === "true";
  }

  if (String(query.storefront) === "true") {
    filter.isActive = true;

    const market = query.countryCode
      ? await resolveMarket(query.countryCode)
      : (await getConfiguredMarkets()).find(
          item => item.isPrimary
        );

    if (!market) {
      throw makeError("Shopping market is not configured");
    }

    return listFilteredProducts(
      filter,
      query,
      page,
      limit,
      market,
      projectProductMarket
    );
  }

  const [products, total] = await Promise.all([
    repository.findAll(filter).skip(skip).limit(limit),
    repository.count(filter)
  ]);

  const productIds = products.map(product => product._id);

  const variants = productIds.length
    ? await repository.findVariants(productIds)
    : [];

  const productsWithVariants = products.map(product => ({
    ...product,
    variants: variants.filter(
      variant =>
        String(variant.productId) === String(product._id)
    )
  }));

  return {
    products: productsWithVariants,
    pagination: {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit)
    }
  };
}

async function getById(id, query = {}) {
  const product = await repository.findById(id);

  if (!product || product.isArchived === true) {
    return null;
  }

  const variants = await repository.findVariants([
    product._id
  ]);

  const result = {
    ...product,
    variants
  };

  if (
    query.countryCode ||
    String(query.storefront) === "true"
  ) {
    if (product.isActive === false) {
      return null;
    }

    const market = query.countryCode
      ? await resolveMarket(query.countryCode)
      : (await getConfiguredMarkets()).find(
          item => item.isPrimary
        );

    if (!market) {
      throw makeError("Shopping market is not configured");
    }

    return projectProductMarket(result, market);
  }

  return result;
}

async function create(data) {
  const { variants, ...productData } = data;

  if (!Array.isArray(variants) || !variants.length) {
    throw makeError("At least one product variant is required");
  }

  const session = await mongoose.startSession();

  let productId;

  try {
    await session.withTransaction(async () => {
      const preparedVariants = await prepareVariants(
        variants,
        session
      );

      const [product] = await Product.create(
        [productData],
        { session }
      );

      productId = product._id;

      const documents = preparedVariants.map(variant => ({
        productId,
        color: variant.color,
        images: variant.images || [],
        sizes: variant.sizes.map(size => {
          const { _id, ...sizeData } = size;
          return sizeData;
        }),
        isActive: variant.isActive !== false
      }));

      await ProductVariant.insertMany(documents, {
        session,
        ordered: true
      });
    });

    return getById(productId);
  } finally {
    await session.endSession();
  }
}

async function updateExistingVariant(
  existing,
  incoming,
  session
) {
  const oldSizes = [...existing.sizes];

  const matchedIds = new Set();
  const updatedSizes = [];

  for (const size of incoming.sizes) {
    const previous = size._id
      ? oldSizes.find(
          item => String(item._id) === String(size._id)
        )
      : oldSizes.find(
          item => normalize(item.size) === normalize(size.size)
        );

    if (size._id && !previous) {
      throw makeError("Invalid size option ID");
    }

    if (previous) {
      const previousId = String(previous._id);

      if (matchedIds.has(previousId)) {
        throw makeError("Duplicate size option ID");
      }

      matchedIds.add(previousId);

      const incomingCodes = new Set(
        size.markets.map(market => market.countryCode)
      );

      const retainedMarkets = (previous.markets || [])
        .filter(
          market => !incomingCodes.has(market.countryCode)
        )
        .map(market => ({
          ...market.toObject(),
          isActive: false
        }));

      const markets = [
        ...size.markets,
        ...retainedMarkets
      ];

      updatedSizes.push({
        ...size,
        _id: previous._id,
        markets,
        stock: getTotalStock({ markets })
      });
    } else {
      const { _id, ...sizeData } = size;
      updatedSizes.push(sizeData);
    }
  }

  for (const oldSize of oldSizes) {
    if (!matchedIds.has(String(oldSize._id))) {
      updatedSizes.push({
        ...oldSize.toObject(),
        isActive: false
      });
    }
  }

  existing.color = incoming.color;
  existing.images = incoming.images || [];
  existing.sizes = updatedSizes;
  existing.isActive = incoming.isActive !== false;

  await existing.save({ session });
}

async function update(id, data) {
  if (!mongoose.isValidObjectId(id)) {
    throw makeError("Invalid product ID");
  }

  const { variants, ...productData } = data;
  const session = await mongoose.startSession();

  let found = false;

  try {
    await session.withTransaction(async () => {
      const product = await Product.findById(id)
        .session(session);

      if (!product) {
        found = false;
        return;
      }

      found = true;

      if (variants !== undefined) {
        const reservedOrders = await Order.find({
          "items.productId": product._id,
          stockReserved: true
        }).session(session).lean();

        const reservedItems = reservedOrders
          .flatMap(order => order.items || [])
          .filter(item =>
            String(item.productId) === String(product._id)
          );

        for (const item of reservedItems) {
          const currentVariant =
            await ProductVariant.findOne({
              _id: item.variantId,
              productId: product._id
            }).session(session);

          if (!currentVariant) {
            throw makeError(
              "Reserved inventory requires reconciliation",
              409
            );
          }

          const incomingVariant = variants.find(variant =>
            variant._id
              ? String(variant._id) === String(item.variantId)
              : normalize(variant.color) ===
                normalize(currentVariant.color)
          );

          if (!incomingVariant) {
            continue;
          }

          const currentSize = currentVariant.sizes.find(
            size =>
              String(size._id) === String(item.sizeOptionId)
          );

          if (!currentSize) {
            throw makeError(
              "Reserved size requires reconciliation",
              409
            );
          }

          const incomingSize = incomingVariant.sizes.find(
            size =>
              size._id
                ? String(size._id) === String(item.sizeOptionId)
                : normalize(size.size) ===
                  normalize(currentSize.size)
          );

          if (!incomingSize) {
            continue;
          }

          const countryCode = item.countryCode;

          const currentMarket = currentSize.markets.find(
            market => market.countryCode === countryCode
          );

          const incomingMarket = incomingSize.markets.find(
            market => market.countryCode === countryCode
          );

          if (
            currentMarket &&
            incomingMarket &&
            Number(currentMarket.stock) !==
              Number(incomingMarket.stock)
          ) {
            throw makeError(
              "Available stock changed or is reserved. Refresh inventory before adjusting this size.",
              409
            );
          }
        }

        const preparedVariants = await prepareVariants(
          variants,
          session
        );

        const existingVariants = await ProductVariant.find({
          productId: product._id
        }).session(session);

        const matchedIds = new Set();

        for (const incoming of preparedVariants) {
          const existing = incoming._id
            ? existingVariants.find(
                variant =>
                  String(variant._id) === String(incoming._id)
              )
            : existingVariants.find(
                variant =>
                  normalize(variant.color) ===
                  normalize(incoming.color)
              );

          if (incoming._id && !existing) {
            throw makeError("Invalid product variant ID");
          }

          if (existing) {
            const variantId = String(existing._id);

            if (matchedIds.has(variantId)) {
              throw makeError("Duplicate product variant ID");
            }

            matchedIds.add(variantId);

            await updateExistingVariant(
              existing,
              incoming,
              session
            );
          } else {
            await ProductVariant.create(
              [{
                productId: product._id,
                color: incoming.color,
                images: incoming.images || [],
                sizes: incoming.sizes.map(size => {
                  const { _id, ...sizeData } = size;
                  return sizeData;
                }),
                isActive: incoming.isActive !== false
              }],
              { session }
            );
          }
        }

        for (const existing of existingVariants) {
          if (!matchedIds.has(String(existing._id))) {
            existing.isActive = false;
            await existing.save({ session });
          }
        }
      }

      product.set(productData);

      await product.save({ session });
    });

    return found ? getById(id) : null;
  } finally {
    await session.endSession();
  }
}

async function deactivate(id) {
  if (!mongoose.isValidObjectId(id)) {
    throw makeError("Invalid product ID");
  }

  const session = await mongoose.startSession();

  let product = null;

  try {
    await session.withTransaction(async () => {
      product = await Product.findByIdAndUpdate(
        id,
        { isActive: false },
        {
          returnDocument: "after",
          session
        }
      );

      if (!product) return;

      await ProductVariant.updateMany(
        { productId: id },
        { $set: { isActive: false } },
        { session }
      );
    });

    return product;
  } finally {
    await session.endSession();
  }
}

async function deletePermanently(id) {
  if (!mongoose.isValidObjectId(id)) {
    throw makeError("Invalid product ID");
  }

  const session = await mongoose.startSession();

  let deletedProduct = null;

  try {
    await session.withTransaction(async () => {
      const product = await Product.findById(id)
        .session(session);

      if (!product) {
        throw makeError("Product not found", 404);
      }

      const existingOrder = await Order.exists({
        "items.productId": product._id
      }).session(session);

      if (existingOrder) {
        product.isActive = false;
        product.isArchived = true;
        product.archivedAt = new Date();

        product.isBestSeller = false;
        product.isNewArrival = false;
        product.isOnSale = false;

        await product.save({ session });

        await Cart.updateMany(
          { "items.productId": product._id },
          {
            $pull: {
              items: { productId: product._id }
            }
          },
          { session }
        );

        await Wishlist.deleteMany(
          { productId: product._id },
          { session }
        );

        deletedProduct = product;

        return;
      }

      await Cart.updateMany(
        { "items.productId": product._id },
        {
          $pull: {
            items: { productId: product._id }
          }
        },
        { session }
      );

      await Wishlist.deleteMany(
        { productId: product._id },
        { session }
      );

      await ProductReview.deleteMany(
        { productId: product._id },
        { session }
      );

      await InventoryLog.deleteMany(
        { productId: product._id },
        { session }
      );

      await ProductVariant.deleteMany(
        { productId: product._id },
        { session }
      );

      deletedProduct = await Product.findByIdAndDelete(
        product._id,
        { session }
      );

      if (!deletedProduct) {
        throw makeError("Product not found", 404);
      }
    });

    return deletedProduct;
  } finally {
    await session.endSession();
  }
}

module.exports = {
  list,
  getById,
  create,
  update,
  deactivate,
  deletePermanently
};