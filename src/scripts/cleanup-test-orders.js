require("dotenv").config();

const mongoose = require("mongoose");
const Order = require("../models/Order");
const ProductVariant = require("../models/ProductVariant");
const PaymentTransaction = require("../models/PaymentTransaction");

const {
  releaseCouponReservation
} = require("../modules/coupons/coupons.redemption.service");

const apply = process.argv.includes("--apply");

const ORDER_IDS = [
  "6b128af19c6de403f2c41fc3",
  "6b12cfa508484f11c87f4353",
  "6b13ace1b151f159b34c2ed8",
  "6b13c3644e4512d29b0b4464",
  "6b1bd87a29af8a45e0b702ff",
  "6b1bde3829af8a45e0b70324",
  "6b1be053d6949584af29e7bf",
  "6b1d2dfe854233533e47ac4f",
  "6b1d344e10136fe3c16a365e"
];

async function processOrders(session) {
  const orders = await Order.find({
    _id: { $in: ORDER_IDS },
    stockReserved: true
  }).session(session);

  let restoredUnits = 0;
  let cancelledOrders = 0;

  for (const order of orders) {
    if (
      order.paymentStatus !== "pending" ||
      !["pending", "delivered"].includes(order.status) ||
      order.paymentMethod !== "stripe"
    ) {
      throw new Error(
        `Unexpected order status: ${order.orderNumber}`
      );
    }

    if (
      !order.stockReservationExpiresAt ||
      new Date(order.stockReservationExpiresAt) > new Date()
    ) {
      throw new Error(
        `Reservation not expired: ${order.orderNumber}`
      );
    }

    const payments = await PaymentTransaction.find({
      orderId: order._id
    }).session(session);

    if (!payments.length) {
      throw new Error(
        `Missing payment record: ${order.orderNumber}`
      );
    }

    for (const payment of payments) {
      if (
        payment.transactionType !== "payment" ||
        !["initiated", "pending", "failed", "cancelled"]
          .includes(payment.status) ||
        payment.paidAt
      ) {
        throw new Error(
          `Payment requires review: ${order.orderNumber}`
        );
      }
    }

    for (const item of order.items) {
      if (
        !Number.isSafeInteger(item.quantity) ||
        item.quantity <= 0
      ) {
        throw new Error("Invalid item quantity");
      }

      const variant = await ProductVariant.findOne({
        _id: item.variantId,
        productId: item.productId
      }).session(session);

      if (!variant) {
        throw new Error(
          `Variant not found: ${item.productName}`
        );
      }

      const size = variant.sizes.id(item.sizeOptionId);

      if (!size) {
        throw new Error(
          `Size not found: ${item.productName}`
        );
      }

      if (size.markets?.length) {
        throw new Error(
          "Market migration already started"
        );
      }

      if (
        !Number.isSafeInteger(size.stock) ||
        size.stock < 0
      ) {
        throw new Error("Invalid existing stock");
      }

      if (apply) {
        const result = await ProductVariant.updateOne(
          {
            _id: item.variantId,
            productId: item.productId,
            sizes: {
              $elemMatch: {
                _id: item.sizeOptionId,
                "markets.0": { $exists: false }
              }
            }
          },
          {
            $inc: {
              "sizes.$.stock": item.quantity
            }
          },
          { session }
        );

        if (result.matchedCount !== 1) {
          throw new Error(
            `Stock restoration failed: ${item.productName}`
          );
        }
      }

      restoredUnits += item.quantity;

      console.log(
        `${apply ? "Restored" : "Will restore"}:`,
        item.productName,
        `Quantity: ${item.quantity}`
      );
    }

    if (apply) {
      await releaseCouponReservation(
        order._id,
        "Unpaid development test order cleanup",
        session
      );

      await PaymentTransaction.updateMany(
        {
          orderId: order._id,
          transactionType: "payment"
        },
        {
          $set: {
            status: "cancelled",
            failureCode: "TEST_ORDER_CLEANUP",
            failureMessage:
              "Manually verified unpaid test order"
          }
        },
        { session }
      );

      order.status = "cancelled";
      order.paymentStatus = "failed";
      order.stockReserved = false;
      order.stockReservationExpiresAt = null;

      await order.save({ session });
    }

    cancelledOrders++;
  }

  return {
    success: true,
    mode: apply ? "APPLIED" : "DRY_RUN",
    cancelledOrders,
    restoredUnits
  };
}

async function run() {
  await mongoose.connect(process.env.MONGO_URI);

  console.log("MongoDB connected");
  console.log("Mode:", apply ? "APPLY" : "DRY RUN");

  let result;

  if (apply) {
    const session = await mongoose.startSession();

    try {
      await session.withTransaction(async () => {
        result = await processOrders(session);
      });
    } finally {
      await session.endSession();
    }
  } else {
    result = await processOrders(null);
  }

  result.remainingReservedOrders =
    await Order.countDocuments({
      stockReserved: true
    });

  console.log(JSON.stringify(result, null, 2));
}

run()
  .catch(error => {
    console.error("Cleanup failed:", error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await mongoose.disconnect();
  });