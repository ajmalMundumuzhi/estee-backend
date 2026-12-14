const Product = require("../../models/Product");
const ProductVariant = require("../../models/ProductVariant");
const Category = require("../../models/Category");
const ShippingRate = require("../../models/ShippingRate");

const {
  BASE_CURRENCY,
  normalizeCurrency,
  roundMoney,
  convertMoney,
  calculateItemSubtotal,
  sumMoney
} = require("../../utils/money");

const {
  getMarketAvailability
} = require("../../utils/market");

const {
  getCurrencyRates
} = require("../currency/currency.service");

const {
  evaluateCoupon
} = require("./coupons.service");

const {
  validateCartCouponSchema
} = require("./coupons.cart.validation");

function makeError(message, statusCode = 400) {
  return Object.assign(new Error(message), {
    statusCode
  });
}

function withSession(query, session) {
  return session
    ? query.session(session)
    : query;
}

function normalize(value) {
  return String(value || "")
    .trim()
    .toLowerCase();
}

function escapeRegex(value) {
  return String(value).replace(
    /[.*+?^${}()|[\]\\]/g,
    "\\$&"
  );
}

function mergeCartItems(items) {
  if (!Array.isArray(items) || !items.length) {
    throw makeError("Your cart is empty");
  }

  const merged = new Map();

  for (const item of items) {
    const key = [
      item.productId,
      item.variantId,
      item.sizeOptionId
    ].map(value =>
      String(value).toLowerCase()
    ).join(":");

    const quantity = Number(item.quantity);

    if (
      !Number.isSafeInteger(quantity) ||
      quantity < 1 ||
      quantity > 100
    ) {
      throw makeError(
        "Invalid product quantity"
      );
    }

    const existing = merged.get(key);

    if (existing) {
      existing.quantity += quantity;
    } else {
      merged.set(key, {
        ...item,
        quantity
      });
    }
  }

  const result = [...merged.values()];

  if (
    result.some(item => item.quantity > 100)
  ) {
    throw makeError(
      "Maximum quantity per product size is 100"
    );
  }

  return result;
}

async function getCountryConfiguration(
  country,
  session = null
) {
  const value = String(country || "").trim();

  if (!value) {
    throw makeError("Country is required");
  }

  const countryConfig = await withSession(
    ShippingRate.findOne({
      isActive: true,

      $or: [
        {
          country: new RegExp(
            `^${escapeRegex(value)}$`,
            "i"
          )
        },
        {
          countryCode: value.toUpperCase()
        }
      ]
    }),
    session
  );

  if (!countryConfig) {
    throw makeError(
      "Shipping is not available for this country",
      404
    );
  }

  return countryConfig;
}

async function getProductCategoryIds(
  product,
  session = null,
  categoryCache = new Map()
) {
  const categoryIds = new Set();

  const pending = [
    product.categoryId,
    ...(product.subcategoryIds || [])
  ].filter(Boolean);

  while (pending.length) {
    const categoryId = String(
      pending.shift()
    );

    if (categoryIds.has(categoryId)) {
      continue;
    }

    categoryIds.add(categoryId);

    let category;

    if (categoryCache.has(categoryId)) {
      category = categoryCache.get(categoryId);
    } else {
      category = await withSession(
        Category.findById(categoryId)
          .select("parentId")
          .lean(),
        session
      );

      categoryCache.set(
        categoryId,
        category
      );
    }

    if (category?.parentId) {
      pending.push(category.parentId);
    }
  }

  return [...categoryIds];
}

async function getCartItems({
  items,
  countryCode,
  currency,
  exchangeRate,
  session = null
}) {
  const selectedCountryCode = String(
    countryCode || ""
  ).trim().toUpperCase();

  if (!/^[A-Z]{2}$/.test(selectedCountryCode)) {
    throw makeError(
      "A valid market country is required"
    );
  }

  const selectedCurrency =
    normalizeCurrency(currency);

  const rate = Number(exchangeRate);

  if (
    !Number.isFinite(rate) ||
    rate <= 0
  ) {
    throw makeError(
      "Invalid exchange rate",
      503
    );
  }

  const requestedItems =
    mergeCartItems(items);

  const cartItems = [];
  const categoryCache = new Map();

  let totalWeightGrams = 0;

  for (const item of requestedItems) {
    const product = await withSession(
      Product.findOne({
        _id: item.productId,
        isActive: true
      }).lean(),
      session
    );

    if (!product) {
      throw makeError(
        "A selected product is no longer available",
        404
      );
    }

    if (product.isSoldOut === true) {
      throw makeError(
        `${product.name} is sold out`,
        409
      );
    }

    const variant = await withSession(
      ProductVariant.findOne({
        _id: item.variantId,
        productId: product._id,
        isActive: true
      }),
      session
    );

    if (!variant) {
      throw makeError(
        "A selected product variant is unavailable",
        404
      );
    }

    const size = variant.sizes.id(
      item.sizeOptionId
    );

    if (!size || !size.isActive) {
      throw makeError(
        "A selected product size is unavailable",
        404
      );
    }

    const availability =
      getMarketAvailability(
        size,
        selectedCountryCode
      );

    if (!availability.isAvailable) {
      throw makeError(
        `${product.name} is unavailable in the selected country`,
        409
      );
    }

    if (
      availability.currency !==
      selectedCurrency
    ) {
      throw makeError(
        `Invalid market currency for ${product.name}`,
        409
      );
    }

    const stock = Number(
      availability.stock
    );

    if (
      !Number.isSafeInteger(stock) ||
      stock < 0
    ) {
      throw makeError(
        `Invalid inventory for ${product.name}`,
        409
      );
    }

    if (
      availability.isSoldOut ||
      stock < item.quantity
    ) {
      throw makeError(
        `Insufficient stock for ${product.name}. Only ${stock} available in ${selectedCountryCode}`,
        409
      );
    }

    if (
      availability.price === null ||
      availability.price === undefined
    ) {
      throw makeError(
        `Regional price is not configured for ${product.name}`,
        409
      );
    }

    const price = Number(
      availability.price
    );

    const weightGrams = Number(
      size.weightGrams
    );

    if (
      !Number.isFinite(price) ||
      price < 0
    ) {
      throw makeError(
        `Invalid regional price for ${product.name}`
      );
    }

    if (
      !Number.isFinite(weightGrams) ||
      weightGrams <= 0
    ) {
      throw makeError(
        `Invalid weight for ${product.name}`
      );
    }

    const unitPrice = roundMoney(
      price,
      selectedCurrency
    );

    const subtotal =
      calculateItemSubtotal(
        unitPrice,
        item.quantity,
        selectedCurrency
      );

    const unitPriceAUD = roundMoney(
      unitPrice / rate,
      BASE_CURRENCY
    );

    const subtotalAUD = roundMoney(
      subtotal / rate,
      BASE_CURRENCY
    );

    const categoryIds =
      await getProductCategoryIds(
        product,
        session,
        categoryCache
      );

    const itemWeightGrams =
      weightGrams * item.quantity;

    totalWeightGrams += itemWeightGrams;

    cartItems.push({
      productId: product._id,
      variantId: variant._id,
      sizeOptionId: size._id,

      productName: product.name,

      categoryId: product.categoryId,
      categoryIds,

      variantColor: variant.color,
      selectedSize: size.size,
      sku: size.sku || "",
      image: variant.images?.[0] || "",

      countryCode: selectedCountryCode,
      currency: selectedCurrency,

      quantity: item.quantity,

      stock,

      compareAtPrice:
        availability.compareAtPrice,

      weightGrams,

      totalWeightGrams:
        itemWeightGrams,

      unitPriceAUD,
      unitPrice,

      subtotalAUD,
      subtotal
    });
  }

  return {
    items: cartItems,

    totalWeightGrams:
      Math.ceil(totalWeightGrams)
  };
}

function calculateCartShipping({
  countryConfig,
  city,
  totalWeightGrams,
  currency,
  exchangeRate
}) {
  const cityConfig = (
    countryConfig.cityOverrides || []
  ).find(entry =>
    entry.isActive &&
    normalize(entry.city) === normalize(city)
  );

  const slabs = cityConfig
    ? cityConfig.weightSlabs
    : countryConfig.weightSlabs;

  const slab = (slabs || []).find(entry =>
    totalWeightGrams >
      Number(entry.minWeightGrams) &&
    totalWeightGrams <=
      Number(entry.maxWeightGrams)
  );

  if (!slab) {
    throw makeError(
      `Shipping is not configured for a total weight of ${totalWeightGrams}g`,
      422
    );
  }

  const rate = Number(slab.rate);

  if (
    !Number.isFinite(rate) ||
    rate < 0
  ) {
    throw makeError(
      "Invalid shipping rate",
      422
    );
  }

  const shippingChargeAUD = roundMoney(
    rate,
    BASE_CURRENCY
  );

  const shippingCharge = convertMoney(
    shippingChargeAUD,
    exchangeRate,
    currency
  );

  return {
    shippingChargeAUD,
    shippingCharge,

    shippingSlab: {
      label: slab.label,

      minWeightGrams:
        slab.minWeightGrams,

      maxWeightGrams:
        slab.maxWeightGrams,

      rate: slab.rate,

      rateType:
        cityConfig ? "city" : "country",

      city: cityConfig?.city || null
    }
  };
}

async function buildCartPricing({
  items,
  country,
  countryCode,
  city = "",
  currency = BASE_CURRENCY,
  session = null
}) {
  const selectedCurrency =
    normalizeCurrency(currency);

  const countryConfig =
    await getCountryConfiguration(
      country || countryCode,
      session
    );

  const selectedCountryCode = String(
    countryConfig.countryCode
  ).trim().toUpperCase();

  if (
    countryCode &&
    String(countryCode).trim().toUpperCase() !==
      selectedCountryCode
  ) {
    throw makeError(
      "Selected market does not match the delivery country",
      409
    );
  }

  const configuredCurrency =
    normalizeCurrency(
      countryConfig.currency
    );

  if (
    configuredCurrency !== selectedCurrency
  ) {
    throw makeError(
      "Selected currency does not match the delivery country",
      409
    );
  }

  const currencyData =
    await getCurrencyRates(
      selectedCurrency
    );

  if (
    currencyData.baseCurrency !==
    BASE_CURRENCY
  ) {
    throw makeError(
      "Invalid base currency configuration",
      503
    );
  }

  const exchangeRate = Number(
    currencyData.exchangeRate ??
    currencyData.rates?.[selectedCurrency]
  );

  if (
    !Number.isFinite(exchangeRate) ||
    exchangeRate <= 0
  ) {
    throw makeError(
      "Unable to obtain a valid exchange rate",
      503
    );
  }

  if (
    selectedCurrency === BASE_CURRENCY &&
    exchangeRate !== 1
  ) {
    throw makeError(
      "Invalid AUD exchange rate",
      503
    );
  }

  const cart = await getCartItems({
    items,

    countryCode:
      selectedCountryCode,

    currency:
      selectedCurrency,

    exchangeRate,
    session
  });

  const shipping =
    calculateCartShipping({
      countryConfig,
      city,

      totalWeightGrams:
        cart.totalWeightGrams,

      currency:
        selectedCurrency,

      exchangeRate
    });

  const subtotalAUD = sumMoney(
    cart.items.map(
      item => item.subtotalAUD
    ),
    BASE_CURRENCY
  );

  const subtotal = sumMoney(
    cart.items.map(
      item => item.subtotal
    ),
    selectedCurrency
  );

  const totalAmountAUD = sumMoney(
    [
      subtotalAUD,
      shipping.shippingChargeAUD
    ],
    BASE_CURRENCY
  );

  const totalAmount = sumMoney(
    [
      subtotal,
      shipping.shippingCharge
    ],
    selectedCurrency
  );

  return {
    baseCurrency: BASE_CURRENCY,

    currency: selectedCurrency,

    exchangeRate,

    exchangeRateDate:
      currencyData.rateDate,

    exchangeRateFetchedAt:
      currencyData.fetchedAt,

    isStale:
      currencyData.isStale ?? false,

    country:
      countryConfig.country,

    countryCode:
      selectedCountryCode,

    city,

    items: cart.items,

    totalWeightGrams:
      cart.totalWeightGrams,

    subtotalAUD,
    subtotal,

    ...shipping,

    totalAmountAUD,
    totalAmount
  };
}

async function validateCartCoupon(
  data,
  customerId = null
) {
  const parsed =
    validateCartCouponSchema.parse(data);

  const pricing = await buildCartPricing({
    items: parsed.items,

    country: parsed.country,

    countryCode:
      parsed.countryCode,

    city: parsed.city,

    currency:
      parsed.currency
  });

  const {
    coupon,
    calculation
  } = await evaluateCoupon({
    code: parsed.code,

    customerId,

    items: pricing.items,

    shippingChargeAUD:
      pricing.shippingChargeAUD,

    shippingCharge:
      pricing.shippingCharge,

    currency:
      pricing.currency,

    exchangeRate:
      pricing.exchangeRate
  });

  return {
    valid: true,

    coupon: {
      id: coupon._id,

      code: coupon.code,

      name: coupon.name,

      description:
        coupon.description,

      discountType:
        coupon.discountType,

      discountAmount:
        coupon.discountAmount,

      baseCurrency:
        coupon.baseCurrency ||
        BASE_CURRENCY
    },

    ...calculation,

    originalTotalAmountAUD:
      pricing.totalAmountAUD,

    originalTotalAmount:
      pricing.totalAmount,

    exchangeRateDate:
      pricing.exchangeRateDate,

    exchangeRateFetchedAt:
      pricing.exchangeRateFetchedAt,

    isStale:
      pricing.isStale,

    country:
      pricing.country,

    countryCode:
      pricing.countryCode,

    currency:
      pricing.currency,

    exchangeRate:
      pricing.exchangeRate,

    city:
      pricing.city,

    totalWeightGrams:
      pricing.totalWeightGrams,

    shippingSlab:
      pricing.shippingSlab
  };
}

module.exports = {
  mergeCartItems,
  getCountryConfiguration,
  getProductCategoryIds,
  getCartItems,
  calculateCartShipping,
  buildCartPricing,
  validateCartCoupon
};