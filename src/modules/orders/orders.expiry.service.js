const mongoose = require("mongoose");

const Order = require("../../models/Order");
const PaymentTransaction = require("../../models/PaymentTransaction");

const {
  restoreMarketStock
} = require("../../utils/market-stock");

const {
  releaseCouponReservation
} = require("../coupons/coupons.redemption.service");

const {
  getRazorpayClient
} = require("../payment-transaction/razorpay.client");

const {
  markPaymentSucceeded
} = require("../payment-transaction/razorpay.service");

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

        paymentMethod: {
          $in: ["stripe", "razorpay"]
        },

        stockReservationExpiresAt: {
          $ne: null,
          $lte: new Date()
        }
      }).session(session);

      if (!order) {
        return;
      }

      const payment = await PaymentTransaction.exists({
        orderId: order._id,

        transactionType: "payment"
      }).session(session);

      if (
        payment ||
        order.paymentTransactionId
      ) {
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

      await order.save({
        session
      });

      released = true;
    });

    return released;
  } finally {
    await session.endSession();
  }
}

async function flagRazorpayReconciliation(
  transactionId,
  reason
) {
  await PaymentTransaction.updateOne(
    {
      _id: transactionId,

      paymentMethod: "razorpay",

      transactionType: "payment",

      status: {
        $in: ["initiated", "pending"]
      }
    },
    {
      $set: {
        "metadata.reconciliationRequired": true,

        "metadata.reconciliationReason":
          reason,

        "metadata.lastReconciliationAt":
          new Date()
      }
    }
  );
}

async function reconcileExpiredRazorpayOrder(orderId) {
  const order = await Order.findOne({
    _id: orderId,

    paymentMethod: "razorpay",

    status: "pending",

    paymentStatus: "pending",

    stockReserved: true,

    stockReservationExpiresAt: {
      $ne: null,
      $lte: new Date()
    }
  });

  if (!order) {
    return "skipped";
  }

  if (!order.paymentTransactionId) {
    const released =
      await releaseExpiredOrder(order._id);

    return released
      ? "released"
      : "skipped";
  }

  const transaction =
    await PaymentTransaction.findOne({
      _id: order.paymentTransactionId,

      orderId: order._id,

      paymentMethod: "razorpay",

      transactionType: "payment"
    });

  if (!transaction) {
    console.error(
      "Missing Razorpay transaction:",
      String(order._id)
    );

    return "review";
  }

  if (!transaction.razorpayOrderId) {
    await flagRazorpayReconciliation(
      transaction._id,
      "Razorpay order initialization is unresolved"
    );

    return "review";
  }

  const razorpay = getRazorpayClient({
    allowDisabled: true
  });

  const gatewayOrder =
    await razorpay.orders.fetch(
      transaction.razorpayOrderId
    );

  if (
    gatewayOrder.id !==
    transaction.razorpayOrderId
  ) {
    await flagRazorpayReconciliation(
      transaction._id,
      "Razorpay gateway order ID mismatch"
    );

    return "review";
  }

  const payments =
    await razorpay.orders.fetchPayments(
      transaction.razorpayOrderId
    );

  const paymentItems = Array.isArray(
    payments?.items
  )
    ? payments.items
    : [];

  const capturedPayments =
    paymentItems.filter(payment =>
      payment.status === "captured" &&
      payment.captured === true &&
      payment.order_id ===
        transaction.razorpayOrderId
    );

  if (capturedPayments.length > 1) {
    await flagRazorpayReconciliation(
      transaction._id,
      "Multiple captured payments require manual review"
    );

    return "review";
  }

  if (capturedPayments.length === 1) {
    await markPaymentSucceeded(
      capturedPayments[0]
    );

    await PaymentTransaction.updateOne(
      {
        _id: transaction._id,
        status: "succeeded"
      },
      {
        $set: {
          "metadata.reconciliationRequired": false,

          "metadata.reconciliationReason": null,

          "metadata.lastReconciliationAt":
            new Date()
        }
      }
    );

    return "paid";
  }

  const hasAuthorizedPayment =
    paymentItems.some(payment =>
      payment.status === "authorized"
    );

  if (hasAuthorizedPayment) {
    await flagRazorpayReconciliation(
      transaction._id,
      "Authorized payment is awaiting capture or reversal"
    );

    return "review";
  }

  await flagRazorpayReconciliation(
    transaction._id,
    "Expired local reservation with a potentially payable Razorpay order"
  );

  return "review";
}

async function cleanupExpiredOrders(limit = 100) {
  const safeLimit = Math.min(
    500,
    Math.max(1, Number(limit) || 100)
  );

  const orders = await Order.find({
    status: "pending",

    paymentStatus: "pending",

    stockReserved: true,

    paymentMethod: {
      $in: ["stripe", "razorpay"]
    },

    paymentTransactionId: null,

    stockReservationExpiresAt: {
      $ne: null,
      $lte: new Date()
    }
  })
    .select("_id")
    .sort({
      stockReservationExpiresAt: 1
    })
    .limit(safeLimit)
    .lean();

  let released = 0;

  for (const order of orders) {
    try {
      if (
        await releaseExpiredOrder(order._id)
      ) {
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

  const reconciliationCutoff = new Date(
    Date.now() - 5 * 60 * 1000
  );

  const razorpayTransactions =
    await PaymentTransaction.find({
      paymentMethod: "razorpay",

      transactionType: "payment",

      status: {
        $in: ["initiated", "pending"]
      },

      $or: [
        {
          "metadata.lastReconciliationAt": {
            $exists: false
          }
        },
        {
          "metadata.lastReconciliationAt": null
        },
        {
          "metadata.lastReconciliationAt": {
            $lte: reconciliationCutoff
          }
        }
      ]
    })
      .select("_id orderId")
      .sort({
        "metadata.lastReconciliationAt": 1,
        createdAt: 1
      })
      .limit(safeLimit)
      .lean();

  let razorpayPaid = 0;
  let razorpayReview = 0;

  for (const transaction of razorpayTransactions) {
    try {
      const result =
        await reconcileExpiredRazorpayOrder(
          transaction.orderId
        );

      if (result === "paid") {
        razorpayPaid++;
      }

      if (result === "review") {
        razorpayReview++;
      }

      if (result === "released") {
        released++;
      }

      if (result === "skipped") {
        await PaymentTransaction.updateOne(
          {
            _id: transaction._id,

            status: {
              $in: ["initiated", "pending"]
            }
          },
          {
            $set: {
              "metadata.lastReconciliationAt":
                new Date()
            }
          }
        );
      }
    } catch (error) {
      razorpayReview++;

      console.error(
        "Razorpay reconciliation failed:",
        transaction.orderId,
        error.message
      );

      try {
        await flagRazorpayReconciliation(
          transaction._id,
          "Gateway reconciliation failed"
        );
      } catch (updateError) {
        console.error(
          "Unable to flag Razorpay transaction:",
          updateError.message
        );
      }
    }
  }

  return {
    checked: orders.length,

    released,

    razorpayChecked:
      razorpayTransactions.length,

    razorpayPaid,

    razorpayReview
  };
}

function startOrderExpiryCleanup(intervalMs = 60000) {
  let running = false;

  async function run() {
    if (running) {
      return;
    }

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

  const timer = setInterval(
    run,
    intervalMs
  );

  timer.unref();

  return timer;
}

module.exports = {
  releaseExpiredOrder,
  reconcileExpiredRazorpayOrder,
  cleanupExpiredOrders,
  startOrderExpiryCleanup
};