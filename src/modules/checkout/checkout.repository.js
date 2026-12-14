const Cart = require("../../models/Cart");
const User = require("../../models/User");
const Product = require("../../models/Product");
const ProductVariant = require("../../models/ProductVariant");
const Address = require("../../models/Address");
const ShippingRate = require("../../models/ShippingRate");
const PaymentSetting = require("../../models/PaymentSettings");
const Order = require("../../models/Order");

const {
  reserveMarketStock
} = require("../../utils/market-stock");

async function findCart(userId, session = null) {
  let query = Cart.findOne({ userId });

  if (session) query = query.session(session);

  return query;
}

async function findUser(userId) {
  return User.findById(userId)
    .select("name email phone isActive");
}

async function findAddress(addressId, userId) {
  return Address.findOne({
    _id: addressId,
    userId
  }).lean();
}

async function findProduct(productId, session = null) {
  let query = Product.findById(productId);

  if (session) query = query.session(session);

  return query;
}

async function findVariant(variantId, session = null) {
  let query = ProductVariant.findById(variantId);

  if (session) query = query.session(session);

  return query;
}

function escapeRegex(value) {
  return String(value).replace(
    /[.*+?^${}()|[\]\\]/g,
    "\\$&"
  );
}

async function findShippingRate(country, city) {
  return ShippingRate.findOne({
    country: {
      $regex: `^${escapeRegex(country.trim())}$`,
      $options: "i"
    },
    isActive: true
  }).lean();
}

async function findPaymentSettings() {
  return PaymentSetting.findOne({
    key: "default"
  }).lean();
}

async function createOrder(data, session) {
  const [order] = await Order.create(
    [data],
    { session }
  );

  return order;
}

async function reserveStock(items, session) {
  if (!Array.isArray(items) || !items.length) {
    throw Object.assign(
      new Error("No items to reserve"),
      { statusCode: 400 }
    );
  }

  const countryCode = items[0].countryCode;
  const currency = items[0].currency;

  if (
    items.some(item =>
      item.countryCode !== countryCode ||
      item.currency !== currency
    )
  ) {
    throw Object.assign(
      new Error("Mixed inventory markets are not allowed"),
      { statusCode: 400 }
    );
  }

  return reserveMarketStock(
    items,
    countryCode,
    currency,
    session
  );
}

async function clearCart(userId, session) {
  return Cart.updateOne(
    { userId },
    { $set: { items: [] } },
    { session }
  );
}

module.exports = {
  findCart,
  findUser,
  findAddress,
  findProduct,
  findVariant,
  findShippingRate,
  findPaymentSettings,
  createOrder,
  reserveStock,
  clearCart
};