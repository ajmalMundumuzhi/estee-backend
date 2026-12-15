const mongoose = require("mongoose");
const Cart = require("../../models/Cart");
const Product = require("../../models/Product");
const ProductVariant = require("../../models/ProductVariant");
const ShippingRate = require("../../models/ShippingRate");
const repository = require("./cart.repository");

const {
  resolveMarket,
  getMarketAvailability
} = require("../../utils/market");

const {
  roundMoney,
  calculateItemSubtotal,
  sumMoney
} = require("../../utils/money");

function makeError(message, statusCode = 400) {
  return Object.assign(new Error(message), {
    statusCode
  });
}

function validateId(id, label) {
  if (!mongoose.isValidObjectId(id)) {
    throw makeError(`Invalid ${label}`);
  }
}

function validateQuantity(value) {
  const quantity = Number(value);

  if (
    !Number.isSafeInteger(quantity) ||
    quantity < 1 ||
    quantity > 100
  ) {
    throw makeError(
      "Quantity must be an integer between 1 and 100"
    );
  }

  return quantity;
}

async function getSelectedMarket(countryCode) {
  if (countryCode) {
    return resolveMarket(countryCode);
  }

  const primary = await ShippingRate.findOne({
    isPrimary: true,
    isActive: true
  }).lean();

  if (!primary) {
    throw makeError(
      "Primary country is not configured",
      503
    );
  }

  return resolveMarket(primary.countryCode);
}

function findSize(variant, sizeOptionId) {
  return variant?.sizes?.find(
    size =>
      String(size._id) === String(sizeOptionId)
  );
}

function getAvailability(
  product,
  variant,
  size,
  market
) {
  const unavailable = {
    countryCode: market.countryCode,
    currency: market.currency,
    price: null,
    compareAtPrice: null,
    stock: 0,
    isAvailable: false,
    isSoldOut: false
  };

  if (
    !product ||
    product.isActive === false ||
    !variant ||
    variant.isActive === false ||
    !size ||
    size.isActive === false ||
    String(variant.productId) !== String(product._id)
  ) {
    return unavailable;
  }

  const availability = getMarketAvailability(
    size,
    market.countryCode
  );

  if (availability.currency !== market.currency) {
    return unavailable;
  }

  if (product.isSoldOut === true) {
    return {
      ...availability,
      stock: 0,
      isSoldOut: true
    };
  }

  return availability;
}

function assertStock(availability, quantity) {
  if (!availability.isAvailable) {
    throw makeError(
      "This product is unavailable in the selected country",
      409
    );
  }

  if (
    availability.isSoldOut ||
    availability.stock < quantity
  ) {
    throw makeError(
      `Only ${availability.stock} items are available in the selected country`,
      409
    );
  }
}

async function getOrCreateCart(userId) {
  let cart = await repository.findDocumentByUser(
    userId
  );

  if (!cart) {
    try {
      cart = await repository.create({
        userId,
        items: []
      });
    } catch (error) {
      if (error.code !== 11000) {
        throw error;
      }

      cart = await repository.findDocumentByUser(
        userId
      );
    }
  }

  return cart;
}

async function loadSelection(
  productId,
  variantId,
  sizeOptionId
) {
  const product = await Product.findOne({
    _id: productId,
    isActive: true
  }).lean();

  if (!product) {
    throw makeError(
      "Product not found or unavailable",
      404
    );
  }

  const variant = await ProductVariant.findOne({
    _id: variantId,
    productId,
    isActive: true
  }).lean();

  if (!variant) {
    throw makeError(
      "Product variant is unavailable",
      404
    );
  }

  const size = findSize(
    variant,
    sizeOptionId
  );

  if (!size || size.isActive === false) {
    throw makeError(
      "Selected size is unavailable",
      404
    );
  }

  return {
    product,
    variant,
    size
  };
}

function projectVariant(product, variant, market) {
  if (!variant) {
    return null;
  }

  return {
    ...variant,

    sizes: (variant.sizes || []).map(size => {
      const availability = getAvailability(
        product,
        variant,
        size,
        market
      );

      const {
        markets,
        ...sizeData
      } = size;

      return {
        ...sizeData,
        ...availability
      };
    })
  };
}

function projectCartItem(item, market) {
  const product = item.productId;
  const variant = item.variantId;

  const size = findSize(
    variant,
    item.sizeOptionId
  );

  const availability = getAvailability(
    product,
    variant,
    size,
    market
  );

  const quantity = Number(item.quantity);

  const validQuantity =
    Number.isSafeInteger(quantity) &&
    quantity >= 1 &&
    quantity <= 100;

  const canCheckout =
    availability.isAvailable &&
    !availability.isSoldOut &&
    validQuantity &&
    availability.stock >= quantity;

  const unitPrice = availability.isAvailable
    ? roundMoney(
        availability.price,
        market.currency
      )
    : null;

  const subtotal =
    unitPrice !== null && validQuantity
      ? calculateItemSubtotal(
          unitPrice,
          quantity,
          market.currency
        )
      : null;

  let unavailableReason = null;

  if (!availability.isAvailable) {
    unavailableReason =
      "Unavailable in selected country";
  } else if (availability.isSoldOut) {
    unavailableReason = "Out of stock";
  } else if (!validQuantity) {
    unavailableReason = "Invalid quantity";
  } else if (availability.stock < quantity) {
    unavailableReason =
      `Only ${availability.stock} items available`;
  }

  return {
    ...item,

    productId: product,

    variantId: projectVariant(
      product,
      variant,
      market
    ),

    countryCode: market.countryCode,
    currency: market.currency,

    price: unitPrice,
    unitPrice,

    compareAtPrice:
      availability.compareAtPrice,

    stock: availability.stock,

    isAvailable:
      availability.isAvailable,

    isSoldOut:
      availability.isSoldOut,

    canCheckout,
    unavailableReason,
    subtotal,

    weightGrams:
      Number(size?.weightGrams || 0),

    totalWeightGrams:
      validQuantity
        ? Number(size?.weightGrams || 0) *
          quantity
        : 0
  };
}

async function getCart(userId, countryCode) {
  const market = await getSelectedMarket(
    countryCode
  );

  const cart = await repository.findByUser(
    userId
  );

  const items = (cart?.items || []).map(
    item => projectCartItem(item, market)
  );

  const availableItems = items.filter(
    item => item.canCheckout
  );

  const subtotal = sumMoney(
    availableItems.map(item => item.subtotal),
    market.currency
  );

  return {
    ...(cart || { userId }),

    country: market.country,
    countryCode: market.countryCode,
    currency: market.currency,

    items,
    subtotal,

    totalQuantity: items.reduce(
      (total, item) =>
        total + Number(item.quantity || 0),
      0
    ),

    totalWeightGrams: availableItems.reduce(
      (total, item) =>
        total + item.totalWeightGrams,
      0
    ),

    availableItemCount:
      availableItems.length,

    unavailableItemCount:
      items.length - availableItems.length,

    canCheckout:
      items.length > 0 &&
      items.every(item => item.canCheckout)
  };
}

async function addItem(userId, data) {
  const {
    productId,
    variantId,
    sizeOptionId,
    countryCode
  } = data;

  const quantity = validateQuantity(
    data.quantity ?? 1
  );

  validateId(productId, "product ID");
  validateId(variantId, "variant ID");
  validateId(sizeOptionId, "size option ID");

  const market = await getSelectedMarket(
    countryCode
  );

  const {
    product,
    variant,
    size
  } = await loadSelection(
    productId,
    variantId,
    sizeOptionId
  );

  const availability = getAvailability(
    product,
    variant,
    size,
    market
  );

  const cart = await getOrCreateCart(
    userId
  );

  const existingItem = cart.items.find(
    item =>
      String(item.productId) ===
        String(productId) &&
      String(item.variantId) ===
        String(variantId) &&
      String(item.sizeOptionId) ===
        String(sizeOptionId)
  );

  const nextQuantity = validateQuantity(
    existingItem
      ? existingItem.quantity + quantity
      : quantity
  );

  assertStock(
    availability,
    nextQuantity
  );

  if (existingItem) {
    existingItem.quantity = nextQuantity;
  } else {
    cart.items.push({
      productId,
      variantId,
      sizeOptionId,
      quantity
    });
  }

  await repository.save(cart);

  return getCart(
    userId,
    market.countryCode
  );
}

async function updateItem(
  userId,
  itemId,
  quantity,
  countryCode
) {
  validateId(itemId, "cart item ID");

  const nextQuantity =
    validateQuantity(quantity);

  const market = await getSelectedMarket(
    countryCode
  );

  const cart =
    await repository.findDocumentByUser(
      userId
    );

  if (!cart) {
    throw makeError(
      "Cart not found",
      404
    );
  }

  const item = cart.items.id(itemId);

  if (!item) {
    throw makeError(
      "Cart item not found",
      404
    );
  }

  const {
    product,
    variant,
    size
  } = await loadSelection(
    item.productId,
    item.variantId,
    item.sizeOptionId
  );

  const availability = getAvailability(
    product,
    variant,
    size,
    market
  );

  assertStock(
    availability,
    nextQuantity
  );

  item.quantity = nextQuantity;

  await repository.save(cart);

  return getCart(
    userId,
    market.countryCode
  );
}

async function removeItem(
  userId,
  itemId,
  countryCode
) {
  validateId(itemId, "cart item ID");

  const market = await getSelectedMarket(
    countryCode
  );

  const cart =
    await repository.findDocumentByUser(
      userId
    );

  if (!cart) {
    throw makeError(
      "Cart not found",
      404
    );
  }

  const item = cart.items.id(itemId);

  if (!item) {
    throw makeError(
      "Cart item not found",
      404
    );
  }

  item.deleteOne();

  await repository.save(cart);

  return getCart(
    userId,
    market.countryCode
  );
}

async function clearCart(
  userId,
  countryCode
) {
  const market = await getSelectedMarket(
    countryCode
  );

  const cart =
    await repository.findDocumentByUser(
      userId
    );

  if (cart) {
    cart.items = [];
    await repository.save(cart);
  }

  return getCart(
    userId,
    market.countryCode
  );
}

function getCartItemKey(item) {
  return [
    item.productId,
    item.variantId,
    item.sizeOptionId
  ].map(String).join(":");
}

async function removePurchasedItems(
  userId,
  orderItems,
  session
) {
  if (
    !session ||
    !session.inTransaction()
  ) {
    throw new Error(
      "Cart cleanup requires an active transaction"
    );
  }

  validateId(userId, "customer ID");

  if (
    !Array.isArray(orderItems) ||
    orderItems.length === 0
  ) {
    return;
  }

  const cart = await Cart.findOne({
    userId
  }).session(session);

  if (
    !cart ||
    !cart.items ||
    cart.items.length === 0
  ) {
    return;
  }

  const purchasedQuantities = new Map();

  for (const item of orderItems) {
    validateId(item.productId, "product ID");
    validateId(item.variantId, "variant ID");
    validateId(item.sizeOptionId, "size option ID");

    const quantity = Number(item.quantity);

    if (
      !Number.isSafeInteger(quantity) ||
      quantity <= 0
    ) {
      throw new Error(
        "Invalid purchased quantity"
      );
    }

    const key = getCartItemKey(item);

    purchasedQuantities.set(
      key,
      (purchasedQuantities.get(key) || 0) +
        quantity
    );
  }

  let changed = false;

  for (const item of [...cart.items]) {
    const key = getCartItemKey(item);

    const purchasedQuantity =
      purchasedQuantities.get(key) || 0;

    if (purchasedQuantity <= 0) {
      continue;
    }

    const currentQuantity =
      Number(item.quantity);

    if (
      !Number.isSafeInteger(currentQuantity) ||
      currentQuantity <= 0
    ) {
      continue;
    }

    const quantityToRemove = Math.min(
      currentQuantity,
      purchasedQuantity
    );

    const remainingQuantity =
      currentQuantity - quantityToRemove;

    purchasedQuantities.set(
      key,
      purchasedQuantity - quantityToRemove
    );

    if (remainingQuantity <= 0) {
      item.deleteOne();
    } else {
      item.quantity = remainingQuantity;
    }

    changed = true;
  }

  if (changed) {
    await cart.save({
      session
    });
  }
}

module.exports = {
  getCart,
  addItem,
  updateItem,
  removeItem,
  clearCart,
  removePurchasedItems
};