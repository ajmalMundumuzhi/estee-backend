const mongoose = require("mongoose");

const Order = require("../../models/Order");
const PaymentTransaction = require("../../models/PaymentTransaction");

const {
  getRazorpayClient,
  getRazorpayConfig,
  isRazorpayAvailable,
  assertRazorpayAvailable,
  verifyPaymentSignature
} = require("./razorpay.client");

const {
  toRazorpayMinorUnits,
  validateRazorpayPayment
} = require("../../utils/razorpay-money");

const {
  confirmCouponRedemption
} = require("../coupons/coupons.redemption.service");

const {
  removePurchasedItems
} = require("../cart/cart.service");

function makeError(message, statusCode = 400) {
  return Object.assign(new Error(message), {
    statusCode
  });
}

function getPaymentMethods(countryCode, currency) {
  return {
    countryCode,
    currency,

    stripe:
      process.env.STRIPE_ENABLED === "true",

    razorpay:
      isRazorpayAvailable(countryCode, currency)
  };
}

function validateOrderMarket(order) {
  if (
    order.countryCode !== "IN" ||
    order.currency !== "INR"
  ) {
    throw makeError(
      "Razorpay is available only for Indian orders in INR"
    );
  }

  if (order.paymentMethod !== "razorpay") {
    throw makeError(
      "This order is not configured for Razorpay",
      409
    );
  }

  for (const item of order.items) {
    if (
      item.countryCode !== "IN" ||
      item.currency !== "INR"
    ) {
      throw makeError(
        "Order inventory market does not match Razorpay payment",
        409
      );
    }
  }
}

function validatePayableOrder(order, customerId) {
  if (!order) {
    throw makeError("Order not found", 404);
  }

  if (
    String(order.customerId) !== String(customerId)
  ) {
    throw makeError(
      "You are not authorized to pay for this order",
      403
    );
  }

  validateOrderMarket(order);

  assertRazorpayAvailable(
    order.countryCode,
    order.currency
  );

  if (
    order.paymentStatus !== "pending" ||
    order.status !== "pending"
  ) {
    throw makeError(
      "This order is no longer available for payment",
      409
    );
  }

  if (!order.stockReserved) {
    throw makeError(
      "Order stock reservation is unavailable",
      409
    );
  }

  if (
    !order.stockReservationExpiresAt ||
    new Date(order.stockReservationExpiresAt) <= new Date()
  ) {
    throw makeError(
      "Order reservation has expired",
      409
    );
  }
}

function buildCheckoutResponse(order, transaction) {
  const { keyId } = getRazorpayConfig();

  if (!transaction.razorpayOrderId) {
    throw makeError(
      "Payment initialization is incomplete. Contact customer support.",
      409
    );
  }

  return {
    orderId: String(order._id),

    orderNumber: order.orderNumber,

    transactionId: String(transaction._id),

    razorpayOrderId:
      transaction.razorpayOrderId,

    keyId,

    amount: toRazorpayMinorUnits(
      transaction.amount,
      transaction.currency
    ),

    currency: transaction.currency,

    name: "ESTEE",

    description:
      `Payment for order ${order.orderNumber}`,

    prefill: {
      name: order.customerName,
      email: order.customerEmail,
      contact: order.phone
    },

    expiresAt:
      order.stockReservationExpiresAt
  };
}

async function createRazorpayOrder(
  customerId,
  orderId
) {
  const razorpay = getRazorpayClient();

  const session = await mongoose.startSession();

  let order;
  let transaction;
  let shouldCreate = false;

  try {
    await session.withTransaction(async () => {
      shouldCreate = false;

      order = await Order.findById(orderId)
        .session(session);

      validatePayableOrder(order, customerId);

      if (order.paymentTransactionId) {
        transaction =
          await PaymentTransaction.findById(
            order.paymentTransactionId
          ).session(session);

        if (
          !transaction ||
          transaction.paymentMethod !== "razorpay" ||
          String(transaction.orderId) !== String(order._id) ||
          String(transaction.customerId) !== String(customerId)
        ) {
          throw makeError(
            "An incompatible payment transaction already exists",
            409
          );
        }

        if (
          !["initiated", "pending"].includes(
            transaction.status
          )
        ) {
          throw makeError(
            "This payment transaction cannot be reused",
            409
          );
        }

        return;
      }

      const transactionId =
        new mongoose.Types.ObjectId();

      transaction = new PaymentTransaction({
        _id: transactionId,

        orderId: order._id,

        customerId,

        paymentMethod: "razorpay",

        transactionType: "payment",

        status: "initiated",

        amount: order.totalAmount,

        currency: order.currency,

        idempotencyKey:
          `razorpay-order-${order._id}`,

        metadata: {
          countryCode: order.countryCode,

          orderNumber: order.orderNumber,

          initializationStartedAt:
            new Date()
        }
      });

      await transaction.save({ session });

      order.paymentTransactionId =
        transaction._id;

      await order.save({ session });

      shouldCreate = true;
    });
  } finally {
    await session.endSession();
  }

  if (!shouldCreate) {
    const latestOrder = await Order.findById(order._id);

    validatePayableOrder(latestOrder, customerId);

    return buildCheckoutResponse(
      order,
      transaction
    );
  }

  try {
    const amount = toRazorpayMinorUnits(
      order.totalAmount,
      order.currency
    );

    const gatewayOrder =
      await razorpay.orders.create({
        amount,

        currency: "INR",

        receipt: String(transaction._id),

        partial_payment: false,

        notes: {
          orderId: String(order._id),

          transactionId:
            String(transaction._id),

          countryCode: "IN",

          orderNumber:
            order.orderNumber
        }
      });

    validateRazorpayPayment(
      transaction.amount,
      transaction.currency,
      gatewayOrder.amount,
      gatewayOrder.currency
    );

    if (
      typeof gatewayOrder.id !== "string" ||
      !gatewayOrder.id.startsWith("order_")
    ) {
      throw new Error(
        "Invalid Razorpay order response"
      );
    }

    const updatedTransaction =
      await PaymentTransaction.findOneAndUpdate(
        {
          _id: transaction._id,

          paymentMethod: "razorpay",

          status: "initiated",

          razorpayOrderId: null
        },
        {
          $set: {
            razorpayOrderId:
              gatewayOrder.id,

            status: "pending",

            failureCode: null,

            failureMessage: null,

            "metadata.gatewayOrderStatus":
              gatewayOrder.status
          }
        },
        {
          new: true,
          runValidators: true
        }
      );

    if (!updatedTransaction) {
      throw new Error(
        "Unable to associate Razorpay order"
      );
    }

    const latestOrder = await Order.findById(order._id);

    validatePayableOrder(latestOrder, customerId);

    return buildCheckoutResponse(
      latestOrder,
      updatedTransaction
    );
  } catch (error) {
    console.error(
      "Razorpay initialization failed:",
      transaction._id,
      error.message
    );

    await PaymentTransaction.updateOne(
      {
        _id: transaction._id,

        status: "initiated",

        razorpayOrderId: null
      },
      {
        $set: {
          failureCode:
            "razorpay_initialization_uncertain",

          failureMessage:
            "Gateway initialization requires reconciliation"
        }
      }
    );

    throw makeError(
      "Unable to initialize Razorpay payment. Contact support before retrying.",
      502
    );
  }
}

async function markPaymentSucceeded(payment) {
  if (
    !payment ||
    payment.status !== "captured" ||
    payment.captured !== true
  ) {
    throw makeError(
      "Razorpay payment has not been captured",
      409
    );
  }

  if (
    typeof payment.id !== "string" ||
    typeof payment.order_id !== "string"
  ) {
    throw makeError(
      "Invalid Razorpay payment response"
    );
  }

  const session = await mongoose.startSession();

  let result;

  try {
    await session.withTransaction(async () => {
      const transaction =
        await PaymentTransaction.findOne({
          razorpayOrderId:
            payment.order_id,

          paymentMethod: "razorpay",

          transactionType: "payment"
        }).session(session);

      if (!transaction) {
        throw makeError(
          "Razorpay transaction not found",
          404
        );
      }

      validateRazorpayPayment(
        transaction.amount,
        transaction.currency,
        payment.amount,
        payment.currency
      );

      const order = await Order.findById(
        transaction.orderId
      ).session(session);

      if (!order) {
        throw makeError(
          "Order not found",
          404
        );
      }

      validateOrderMarket(order);

      if (
        String(order.customerId) !==
        String(transaction.customerId)
      ) {
        throw makeError(
          "Payment transaction customer does not match order",
          409
        );
      }

      validateRazorpayPayment(
        order.totalAmount,
        order.currency,
        payment.amount,
        payment.currency
      );

      if (transaction.status === "succeeded") {
        if (
          transaction.razorpayPaymentId !==
          payment.id
        ) {
          throw makeError(
            "A different payment has already been processed",
            409
          );
        }

        result = {
          orderId: String(order._id),

          orderNumber: order.orderNumber,

          paymentStatus: order.paymentStatus,

          status: order.status,

          alreadyProcessed: true
        };

        return;
      }

      if (
        String(order.paymentTransactionId) !==
        String(transaction._id)
      ) {
        throw makeError(
          "Payment transaction does not match order",
          409
        );
      }

      if (order.status === "cancelled") {
        transaction.status = "succeeded";

        transaction.razorpayPaymentId = payment.id;

        transaction.paidAt =
          transaction.paidAt || new Date();

        transaction.reconciliationRequired = true;
        transaction.refundRequired = true;
        transaction.reconciliationReason =
          "late_payment_on_cancelled_order";

        transaction.failureCode =
          "late_payment_on_cancelled_order";

        transaction.failureMessage =
          "Captured payment requires refund reconciliation";

        transaction.metadata = {
          ...transaction.metadata,
          reconciliationRequired: true,
          refundRequired: true,
          latePaymentCapturedAt: new Date()
        };

        await transaction.save({ session });

        order.paymentStatus = "paid";

        await order.save({ session });

        result = {
          orderId: String(order._id),
          orderNumber: order.orderNumber,
          paymentStatus: order.paymentStatus,
          status: order.status,
          refundRequired: true,
          alreadyProcessed: false
        };

        return;
      }

if (
        order.status !== "pending" ||
        order.paymentStatus !== "pending" ||
        !order.stockReserved
      ) {
        throw makeError(
          "Captured payment requires manual reconciliation",
          409
        );
      }

      if (order.couponRedemptionId) {
        const redemption =
          await confirmCouponRedemption(
            order._id,
            session
          );

        if (
          !redemption ||
          String(redemption._id) !==
            String(order.couponRedemptionId)
        ) {
          throw new Error(
            "Coupon redemption does not match order"
          );
        }
      }

      transaction.status = "succeeded";

      transaction.razorpayPaymentId =
        payment.id;

      transaction.paidAt =
        transaction.paidAt || new Date();

      transaction.failureCode = null;

      transaction.failureMessage = null;

      transaction.metadata = {
        ...transaction.metadata,

        gatewayPaymentStatus:
          payment.status,

        gatewayPaymentMethod:
          payment.method || null
      };

      await transaction.save({ session });

      order.paymentStatus = "paid";

      order.status = "confirmed";

      order.stockReserved = false;

      order.stockReservationExpiresAt = null;

      await order.save({ session });

      await removePurchasedItems(
        order.customerId,
        order.items,
        session
      );

      result = {
        orderId: String(order._id),

        orderNumber: order.orderNumber,

        paymentStatus: order.paymentStatus,

        status: order.status,

        alreadyProcessed: false
      };
    });

    return result;
  } finally {
    await session.endSession();
  }
}

async function verifyRazorpayPayment(
  customerId,
  data
) {
  const order = await Order.findOne({
    _id: data.orderId,
    customerId
  });

  if (!order) {
    throw makeError(
      "Order not found",
      404
    );
  }

  validateOrderMarket(order);

  const transaction =
    await PaymentTransaction.findOne({
      _id: order.paymentTransactionId,

      orderId: order._id,

      customerId,

      paymentMethod: "razorpay",

      transactionType: "payment"
    });

  if (!transaction) {
    throw makeError(
      "Payment transaction not found",
      404
    );
  }

  if (
    !transaction.razorpayOrderId ||
    transaction.razorpayOrderId !==
      data.razorpay_order_id
  ) {
    throw makeError(
      "Razorpay order ID does not match",
      400
    );
  }

  const validSignature =
    verifyPaymentSignature({
      razorpayOrderId:
        transaction.razorpayOrderId,

      razorpayPaymentId:
        data.razorpay_payment_id,

      signature:
        data.razorpay_signature
    });

  if (!validSignature) {
    throw makeError(
      "Invalid Razorpay payment signature",
      400
    );
  }

  const razorpay = getRazorpayClient({
    allowDisabled: true
  });

  const payment =
    await razorpay.payments.fetch(
      data.razorpay_payment_id
    );

  if (
    payment.id !== data.razorpay_payment_id ||
    payment.order_id !==
      transaction.razorpayOrderId
  ) {
    throw makeError(
      "Razorpay payment does not match the order",
      400
    );
  }

  validateRazorpayPayment(
    transaction.amount,
    transaction.currency,
    payment.amount,
    payment.currency
  );

  if (payment.status === "authorized") {
    return {
      orderId: String(order._id),

      paymentStatus: "pending",

      status: order.status,

      message:
        "Payment authorized. Waiting for capture."
    };
  }

  return markPaymentSucceeded(payment);
}

async function recordFailedPayment(payment) {
  if (
    !payment ||
    payment.status !== "failed" ||
    !payment.order_id
  ) {
    return;
  }

  await PaymentTransaction.updateOne(
    {
      razorpayOrderId:
        payment.order_id,

      paymentMethod: "razorpay",

      transactionType: "payment",

      status: {
        $in: ["initiated", "pending"]
      }
    },
    {
      $set: {
        failureCode:
          payment.error_code ||
          "razorpay_payment_failed",

        failureMessage:
          payment.error_description ||
          "Payment attempt failed",

        "metadata.lastFailedPaymentId":
          payment.id,

        "metadata.lastFailedPaymentAt":
          new Date()
      }
    }
  );
}

async function getRazorpayPaymentStatus(
  customerId,
  orderId
) {
  const order = await Order.findOne({
    _id: orderId,
    customerId,
    paymentMethod: "razorpay"
  });

  if (!order) {
    throw makeError(
      "Order not found",
      404
    );
  }

  const transaction =
    await PaymentTransaction.findOne({
      _id: order.paymentTransactionId,

      orderId: order._id,

      customerId,

      paymentMethod: "razorpay"
    });

  return {
    orderId: String(order._id),

    orderNumber: order.orderNumber,

    paymentMethod: "razorpay",

    paymentStatus: order.paymentStatus,

    status: order.status,

    amount: order.totalAmount,

    currency: order.currency,

    transactionStatus:
      transaction?.status || null,

    razorpayOrderId:
      transaction?.razorpayOrderId || null,

    razorpayPaymentId:
      transaction?.razorpayPaymentId || null
  };
}

async function cancelRazorpayOrder(orderId, customerId) {
  if (!mongoose.isValidObjectId(orderId)) {
    throw makeError("Invalid order ID", 400);
  }

  const order = await Order.findOne({
    _id: orderId,
    customerId,
    paymentMethod: "razorpay"
  });

  if (!order) {
    throw makeError("Order not found", 404);
  }

  if (
    order.status === "cancelled" &&
    !order.stockReserved
  ) {
    return order;
  }

  if (
    ["paid", "refunded", "partially_refunded"]
      .includes(order.paymentStatus)
  ) {
    throw makeError(
      "This order requires refund handling",
      409
    );
  }

  if (["shipped", "delivered"].includes(order.status)) {
    throw makeError(
      "This order requires return handling",
      409
    );
  }

  const transaction = await PaymentTransaction.findOne({
    _id: order.paymentTransactionId,
    orderId: order._id,
    customerId,
    paymentMethod: "razorpay",
    transactionType: "payment"
  });

  if (!transaction || !transaction.razorpayOrderId) {
    throw makeError(
      "Payment initialization requires reconciliation before cancellation",
      409
    );
  }

  const razorpay = getRazorpayClient({
    allowDisabled: true
  });

  const gatewayOrder = await razorpay.orders.fetch(
    transaction.razorpayOrderId
  );

  validateRazorpayPayment(
    order.totalAmount,
    order.currency,
    gatewayOrder.amount,
    gatewayOrder.currency
  );

  if (
    gatewayOrder.status === "paid" ||
    Number(gatewayOrder.amount_paid || 0) > 0
  ) {
    throw makeError(
      "Payment has been received. Verify the payment and process a refund before cancelling.",
      409
    );
  }

  const session = await mongoose.startSession();

  try {
    await session.withTransaction(async () => {
      const currentOrder = await Order.findOne({
        _id: orderId,
        customerId,
        paymentMethod: "razorpay"
      }).session(session);

      if (!currentOrder) {
        throw makeError("Order not found", 404);
      }

      const currentTransaction =
        await PaymentTransaction.findById(
          transaction._id
        ).session(session);

      if (
        !currentTransaction ||
        String(currentOrder.paymentTransactionId) !==
          String(currentTransaction._id) ||
        currentTransaction.razorpayOrderId !==
          gatewayOrder.id
      ) {
        throw makeError(
          "Payment transaction requires reconciliation",
          409
        );
      }

      if (
        currentOrder.status === "cancelled" &&
        currentTransaction.metadata?.cancellationRequestedAt
      ) {
        return;
      }

      if (
        currentOrder.status !== "pending" ||
        currentOrder.paymentStatus !== "pending" ||
        !["initiated", "pending"].includes(
          currentTransaction.status
        ) ||
        currentTransaction.razorpayPaymentId ||
        currentTransaction.paidAt
      ) {
        throw makeError(
          "Order or payment status has changed",
          409
        );
      }

      currentTransaction.metadata = {
        ...currentTransaction.metadata,
        cancellationRequestedAt: new Date(),
        reconciliationRequired: true,
        reconciliationReason:
          "razorpay_order_may_still_accept_payment"
      };

      await currentTransaction.save({ session });

      currentOrder.status = "cancelled";

      await currentOrder.save({ session });
    });

    return await Order.findById(orderId);
  } finally {
    await session.endSession();
  }
}

module.exports = {
  cancelRazorpayOrder,
  getPaymentMethods,
  createRazorpayOrder,
  verifyRazorpayPayment,
  markPaymentSucceeded,
  recordFailedPayment,
  getRazorpayPaymentStatus
};