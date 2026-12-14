const mongoose = require("mongoose");

const Order = require("../../models/Order");
const PaymentTransaction = require("../../models/PaymentTransaction");

const {
  restoreMarketStock
} = require("../../utils/market-stock");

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

      const countryCode = String(
        order.countryCode || ""
      ).trim().toUpperCase();

      const currency = String(
        order.currency || ""
      ).trim().toUpperCase();

      if (!/^[A-Z]{2}$/.test(countryCode)) {
        throw new Error(
          `Original inventory country is missing for order ${order._id}`
        );
      }

      if (!/^[A-Z]{3}$/.test(currency)) {
        throw new Error(
          `Invalid inventory currency for order ${order._id}`
        );
      }

      await restoreMarketStock(
        order.items,
        countryCode,
        currency,
        session
      );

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