const mongoose = require("mongoose");
const ProductVariant = require("../models/ProductVariant");

function stockError(message, statusCode = 409) {
  return Object.assign(new Error(message), {
    statusCode
  });
}

function validateItem(item) {
  if (
    !mongoose.isValidObjectId(item.productId) ||
    !mongoose.isValidObjectId(item.variantId) ||
    !mongoose.isValidObjectId(item.sizeOptionId)
  ) {
    throw stockError("Invalid inventory item", 400);
  }

  if (
    !Number.isSafeInteger(item.quantity) ||
    item.quantity <= 0
  ) {
    throw stockError("Invalid stock quantity", 400);
  }
}

function validateMarket(countryCode, currency) {
  const code = String(countryCode || "")
    .trim()
    .toUpperCase();

  const selectedCurrency = String(currency || "")
    .trim()
    .toUpperCase();

  if (
    !/^[A-Z]{2}$/.test(code) ||
    !/^[A-Z]{3}$/.test(selectedCurrency)
  ) {
    throw stockError("Invalid inventory market", 400);
  }

  return {
    countryCode: code,
    currency: selectedCurrency
  };
}

function requireTransaction(session) {
  if (!session || !session.inTransaction()) {
    throw stockError(
      "Inventory operations require a database transaction",
      500
    );
  }
}

async function reserveMarketStock(
  items,
  countryCode,
  currency,
  session
) {
  requireTransaction(session);

  const market = validateMarket(
    countryCode,
    currency
  );

  for (const item of items) {
    validateItem(item);

    const result = await ProductVariant.updateOne(
      {
        _id: item.variantId,
        productId: item.productId,
        isActive: true,

        sizes: {
          $elemMatch: {
            _id: item.sizeOptionId,
            isActive: true,

            markets: {
              $elemMatch: {
                countryCode: market.countryCode,
                currency: market.currency,
                isActive: true,
                stock: { $gte: item.quantity }
              }
            }
          }
        }
      },
      {
        $inc: {
          "sizes.$[size].markets.$[market].stock":
            -item.quantity,

          "sizes.$[size].stock":
            -item.quantity
        }
      },
      {
        arrayFilters: [
          {
            "size._id": item.sizeOptionId,
            "size.isActive": true
          },
          {
            "market.countryCode": market.countryCode,
            "market.currency": market.currency,
            "market.isActive": true,
            "market.stock": { $gte: item.quantity }
          }
        ],
        session
      }
    );

    if (result.modifiedCount !== 1) {
      throw stockError(
        `Insufficient stock for ${
          item.productName || "selected product"
        } in ${market.countryCode}`
      );
    }
  }
}

async function restoreMarketStock(
  items,
  countryCode,
  currency,
  session
) {
  requireTransaction(session);

  const market = validateMarket(
    countryCode,
    currency
  );

  for (const item of items) {
    validateItem(item);

    const result = await ProductVariant.updateOne(
      {
        _id: item.variantId,
        productId: item.productId,

        sizes: {
          $elemMatch: {
            _id: item.sizeOptionId,

            markets: {
              $elemMatch: {
                countryCode: market.countryCode,
                currency: market.currency
              }
            }
          }
        }
      },
      {
        $inc: {
          "sizes.$[size].markets.$[market].stock":
            item.quantity,

          "sizes.$[size].stock":
            item.quantity
        }
      },
      {
        arrayFilters: [
          {
            "size._id": item.sizeOptionId
          },
          {
            "market.countryCode": market.countryCode,
            "market.currency": market.currency
          }
        ],
        session
      }
    );

    if (result.modifiedCount !== 1) {
      throw stockError(
        `Unable to restore stock for ${
          item.productName || "selected product"
        } in ${market.countryCode}`
      );
    }
  }
}

module.exports = {
  reserveMarketStock,
  restoreMarketStock
};