const mongoose = require("mongoose");

const Order = require("../../models/Order");
const ProductVariant = require("../../models/ProductVariant");
const PaymentTransaction = require("../../models/PaymentTransaction");

const {
  releaseCouponReservation
} = require("../coupons/coupons.redemption.service");

async function releaseExpiredOrder(orderId) {
  const session = await mongoose.startSession();

  let released = false;

  try {
    await session.withTransaction(async () => {
      released = false;

      const order = await Order.findOne({
        _id: orderId,
        status: "pending",
        paymentStatus: "pending",
        stockReserved: true,
        stockReservationExpiresAt: {
          $ne: null,
          $lte: new Date()
        }
      }).session(session);

      if (!order) return;

      const payment = await PaymentTransaction.exists({
        orderId: order._id,
        transactionType: "payment"
      }).session(session);

      if (payment || order.paymentTransactionId) {
        return;
      }

      for (const item of order.items) {
        const result = await ProductVariant.updateOne(
          {
            _id: item.variantId,
            productId: item.productId,
            "sizes._id": item.sizeOptionId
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
            `Unable to restore stock for ${item.productName}`
          );
        }
      }

      await releaseCouponReservation(
        order._id,
        "Order reservation expired",
        session
      );

      order.status = "cancelled";
      order.paymentStatus = "failed";
      order.stockReserved = false;
      order.stockReservationExpiresAt = null;

      await order.save({ session });

      released = true;
    });

    return released;
  } finally {
    await session.endSession();
  }
}

async function cleanupExpiredOrders(limit = 100) {
  const orders = await Order.find({
    status: "pending",
    paymentStatus: "pending",
    stockReserved: true,
    paymentTransactionId: null,
    stockReservationExpiresAt: {
      $ne: null,
      $lte: new Date()
    }
  })
    .select("_id")
    .sort({ stockReservationExpiresAt: 1 })
    .limit(limit)
    .lean();

  let released = 0;

  for (const order of orders) {
    try {
      if (await releaseExpiredOrder(order._id)) {
        released++;
      }
    } catch (error) {
      console.error(
        "Expired order cleanup failed:",
        order._id,
        error.message
      );
    }
  }

  return {
    checked: orders.length,
    released
  };
}

function startOrderExpiryCleanup(intervalMs = 60000) {
  let running = false;

  async function run() {
    if (running) return;

    running = true;

    try {
      await cleanupExpiredOrders();
    } catch (error) {
      console.error(
        "Order cleanup error:",
        error.message
      );
    } finally {
      running = false;
    }
  }

  const timer = setInterval(run, intervalMs);

  timer.unref();

  return timer;
}

module.exports = {
  releaseExpiredOrder,
  cleanupExpiredOrders,
  startOrderExpiryCleanup
};