const crypto = require("crypto");
const mongoose = require("mongoose");
const Order = require("../../models/Order");
const repository = require("./payment.transactions.repository");
const { getStripeClient } = require("./stripe.client");

const {
  restoreMarketStock
} = require("../../utils/market-stock");

const {
  releaseCouponReservation
} = require("../coupons/coupons.redemption.service");

const {
  toStripeMinorUnits,
  validateStripePayment
} = require("../../utils/stripe-money");

function makeError(message, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode });
}

function getFrontendUrl() {
  const url = process.env.CLIENT_URL;

  if (!url) {
    throw makeError("CLIENT_URL is not configured", 500);
  }

  return url.trim().replace(/\/+$/, "");
}

function validateOrder(order, customerId) {
  if (!order) {
    throw makeError("Order not found", 404);
  }

  if (order.customerId.toString() !== customerId.toString()) {
    throw makeError("You are not authorized to pay for this order", 403);
  }

  if (order.paymentStatus === "paid") {
    throw makeError("This order has already been paid", 409);
  }

  if (["cancelled", "delivered", "shipped"].includes(order.status)) {
    throw makeError("This order can no longer be paid", 400);
  }

  if (!order.stockReserved) {
    throw makeError("The stock reservation for this order has expired", 409);
  }

  if (
    !order.stockReservationExpiresAt ||
    new Date(order.stockReservationExpiresAt) <= new Date()
  ) {
    throw makeError("The stock reservation for this order has expired", 409);
  }

  if (
    !Number.isFinite(Number(order.totalAmount)) ||
    Number(order.totalAmount) <= 0
  ) {
    throw makeError("Invalid order amount");
  }

  if (!/^[A-Z]{3}$/.test(String(order.currency || ""))) {
    throw makeError("Invalid order currency");
  }

  if (!/^[A-Z]{2}$/.test(String(order.countryCode || ""))) {
    throw makeError("Invalid order inventory country", 409);
  }

  toStripeMinorUnits(
    order.totalAmount,
    order.currency
  );
}

function validateTransactionAmount(order, transaction) {
  validateStripePayment(
    order.totalAmount,
    order.currency,
    toStripeMinorUnits(
      transaction.amount,
      transaction.currency
    ),
    transaction.currency
  );
}

function validateCheckoutSession(order, transaction, session) {
  validateTransactionAmount(order, transaction);

  validateStripePayment(
    order.totalAmount,
    order.currency,
    session.amount_total,
    session.currency
  );

  if (
    session.metadata?.orderId !== order._id.toString() ||
    session.metadata?.transactionId !== transaction._id.toString()
  ) {
    throw makeError(
      "Stripe checkout session does not match the order",
      409
    );
  }
}

async function getOrCreateTransaction(order) {
  let transaction = await repository.findByOrderId(order._id);

  if (transaction?.status === "succeeded") {
    throw makeError("This order has already been paid", 409);
  }

  const stripe = getStripeClient();

  if (transaction?.stripeCheckoutSessionId) {
    const session = await stripe.checkout.sessions.retrieve(
      transaction.stripeCheckoutSessionId
    );

    if (session.status === "open" && session.url) {
      validateCheckoutSession(
        order,
        transaction,
        session
      );

      if (
        order.paymentTransactionId?.toString() !==
        transaction._id.toString()
      ) {
        throw makeError(
          "Checkout session is not associated with this order",
          409
        );
      }

      return {
        transaction,
        session,
        reused: true
      };
    }

    if (session.status === "complete") {
      throw makeError(
        "Your payment is being verified. Please wait before retrying.",
        409
      );
    }

    if (session.status === "expired") {
      if (session.payment_status === "paid") {
        throw makeError(
          "Payment requires reconciliation",
          409
        );
      }

      await repository.updateTransaction(transaction._id, {
        status: "cancelled",
        failureCode: "checkout_session_expired",
        failureMessage: "Stripe Checkout session expired"
      });

      transaction = null;
    }
  }

  if (transaction && transaction.status === "initiated") {
    validateTransactionAmount(order, transaction);

    return {
      transaction,
      session: null,
      reused: false
    };
  }

  transaction = await repository.createTransaction({
    orderId: order._id,
    customerId: order.customerId,
    paymentMethod: "stripe",
    transactionType: "payment",
    status: "initiated",
    amount: Number(order.totalAmount),
    currency: order.currency,
    idempotencyKey: crypto.randomUUID(),
    metadata: {
      orderNumber: order.orderNumber,
      countryCode: order.countryCode
    }
  });

  return {
    transaction,
    session: null,
    reused: false
  };
}

async function createCheckoutSession(orderId, customerId) {
  if (!mongoose.isValidObjectId(orderId)) {
    throw makeError("Invalid order ID");
  }

  const order = await Order.findById(orderId);

  validateOrder(order, customerId);

  const frontendUrl = getFrontendUrl();

  const amount = toStripeMinorUnits(
    order.totalAmount,
    order.currency
  );

  const stripe = getStripeClient();

  const existing = await getOrCreateTransaction(order);

  if (existing.session) {
    return {
      checkoutUrl: existing.session.url,
      sessionId: existing.session.id,
      orderId: order._id,
      reused: true
    };
  }

  const transaction = existing.transaction;

  validateTransactionAmount(order, transaction);

  let createdSession = null;

  try {
    const expiresAt =
      Math.floor(Date.now() / 1000) + 30 * 60;

    const session = await stripe.checkout.sessions.create(
      {
        mode: "payment",

        customer_email: order.customerEmail,

        line_items: [
          {
            price_data: {
              currency: order.currency.toLowerCase(),

              product_data: {
                name: `ESTEE Order ${order.orderNumber || order._id}`,
                description: "ESTEE eyewear order"
              },

              unit_amount: amount
            },

            quantity: 1
          }
        ],

        metadata: {
          orderId: order._id.toString(),
          transactionId: transaction._id.toString(),
          countryCode: order.countryCode
        },

        client_reference_id: order._id.toString(),

        expires_at: expiresAt,

        success_url: `${frontendUrl}/payment/success?session_id={CHECKOUT_SESSION_ID}`,

        cancel_url: `${frontendUrl}/payment/cancel?order_id=${order._id}`
      },
      {
        idempotencyKey: transaction.idempotencyKey
      }
    );

    createdSession = session;

    validateCheckoutSession(
      order,
      transaction,
      session
    );

    await repository.updateTransaction(transaction._id, {
      stripeCheckoutSessionId: session.id,
      status: "initiated",
      failureCode: null,
      failureMessage: null
    });

    const updatedOrder = await Order.findOneAndUpdate(
      {
        _id: order._id,

        customerId,

        paymentStatus: {
          $ne: "paid"
        },

        status: {
          $nin: ["cancelled", "delivered", "shipped"]
        },

        stockReserved: true,

        stockReservationExpiresAt: {
          $gt: new Date()
        },

        totalAmount: order.totalAmount,

        currency: order.currency,

        countryCode: order.countryCode
      },
      {
        $set: {
          paymentTransactionId: transaction._id,

          stockReservationExpiresAt:
            new Date(expiresAt * 1000)
        }
      },
      {
        returnDocument: "after",
        runValidators: true
      }
    );

    if (!updatedOrder) {
      throw makeError(
        "Order is no longer available for payment",
        409
      );
    }

    return {
      checkoutUrl: session.url,
      sessionId: session.id,
      orderId: order._id,
      reused: false
    };
  } catch (error) {
    if (createdSession?.id) {
      try {
        let currentSession =
          await stripe.checkout.sessions.retrieve(
            createdSession.id
          );

        if (currentSession.status === "open") {
          currentSession =
            await stripe.checkout.sessions.expire(
              currentSession.id
            );
        }

        if (
          currentSession.status !== "expired" ||
          currentSession.payment_status === "paid"
        ) {
          throw makeError(
            "Payment session requires reconciliation",
            409
          );
        }
      } catch (expirationError) {
        console.error(
          "Unable to safely expire Stripe session:",
          expirationError.message
        );

        throw makeError(
          "Payment session requires verification before retrying",
          409
        );
      }
    } else {
      throw error;
    }

    await repository.updateTransaction(transaction._id, {
      stripeCheckoutSessionId: createdSession.id,

      status: "failed",

      failureCode:
        error.code || "checkout_session_creation_failed",

      failureMessage:
        "Unable to create Stripe Checkout session"
    });

    throw error;
  }
}

async function getCustomerPaymentStatus(sessionId, customerId) {
  if (!sessionId || typeof sessionId !== "string") {
    throw makeError("Invalid Stripe session ID");
  }

  const transaction =
    await repository.findByStripeSessionId(sessionId);

  if (
    !transaction ||
    transaction.customerId?.toString() !== customerId.toString()
  ) {
    throw makeError("Payment transaction not found", 404);
  }

  return {
    status: transaction.status,
    orderId: transaction.orderId,
    amount: transaction.amount,
    currency: transaction.currency,
    paidAt: transaction.paidAt
  };
}

async function listTransactions(query) {
  const page = Math.max(1, Number(query.page) || 1);

  const limit = Math.min(
    100,
    Math.max(1, Number(query.limit) || 20)
  );

  const filter = {};

  if (query.orderId) {
    filter.orderId = query.orderId;
  }

  if (query.customerId) {
    filter.customerId = query.customerId;
  }

  if (query.paymentMethod) {
    filter.paymentMethod = query.paymentMethod;
  }

  if (query.status) {
    filter.status = query.status;
  }

  const [data, total] = await Promise.all([
    repository.findTransactions(
      filter,
      (page - 1) * limit,
      limit
    ),

    repository.countTransactions(filter)
  ]);

  return {
    data,

    pagination: {
      page,
      limit,
      total,
      pages: Math.ceil(total / limit)
    }
  };
}

async function getTransactionById(id) {
  if (!mongoose.isValidObjectId(id)) {
    throw makeError("Invalid transaction ID");
  }

  const transaction =
    await repository.findTransactionById(id);

  if (!transaction) {
    throw makeError("Payment transaction not found", 404);
  }

  return transaction;
}

async function cancelCheckoutSession(orderId, customerId) {
  if (!mongoose.isValidObjectId(orderId)) {
    throw makeError("Invalid order ID");
  }

  const order = await Order.findById(orderId);

  if (!order) {
    throw makeError("Order not found", 404);
  }

  if (order.customerId.toString() !== customerId.toString()) {
    throw makeError("You are not authorized to cancel this order", 403);
  }

  if (
    ["paid", "refunded", "partially_refunded"]
      .includes(order.paymentStatus)
  ) {
    throw makeError("This order requires separate refund handling", 409);
  }

  if (!order.stockReserved) {
    return {
      message: "Stock reservation has already been released",
      released: false
    };
  }

  const countryCode = String(
    order.countryCode || ""
  ).trim().toUpperCase();

  const currency = String(
    order.currency || ""
  ).trim().toUpperCase();

  if (!/^[A-Z]{2}$/.test(countryCode)) {
    throw makeError(
      "Original inventory country is missing. Manual stock review is required.",
      409
    );
  }

  if (!/^[A-Z]{3}$/.test(currency)) {
    throw makeError(
      "Invalid inventory currency",
      409
    );
  }

  const transaction =
    await repository.findByOrderId(order._id);

  if (!transaction || !transaction.stripeCheckoutSessionId) {
    throw makeError("Checkout transaction not found", 404);
  }

  if (transaction.status === "succeeded") {
    throw makeError("This payment has already succeeded", 409);
  }

  if (
    order.paymentTransactionId?.toString() !==
    transaction._id.toString()
  ) {
    throw makeError(
      "This checkout session is no longer associated with the order",
      409
    );
  }

  const stripe = getStripeClient();

  let stripeSession =
    await stripe.checkout.sessions.retrieve(
      transaction.stripeCheckoutSessionId
    );

  validateCheckoutSession(
    order,
    transaction,
    stripeSession
  );

  if (stripeSession.payment_status === "paid") {
    throw makeError("Payment has already succeeded", 409);
  }

  if (stripeSession.status === "complete") {
    throw makeError(
      "Payment is being processed. Stock has not been released.",
      409
    );
  }

  if (stripeSession.status === "open") {
    try {
      stripeSession =
        await stripe.checkout.sessions.expire(
          stripeSession.id
        );
    } catch (error) {
      stripeSession =
        await stripe.checkout.sessions.retrieve(
          transaction.stripeCheckoutSessionId
        );

      if (
        stripeSession.status !== "expired" ||
        stripeSession.payment_status === "paid"
      ) {
        throw makeError(
          "Unable to safely cancel this payment session. Please check payment status.",
          409
        );
      }
    }
  }

  if (
    stripeSession.status !== "expired" ||
    stripeSession.payment_status === "paid"
  ) {
    throw makeError(
      "Payment session is not safely cancellable",
      409
    );
  }

  const dbSession = await mongoose.startSession();

  let released = false;

  try {
    await dbSession.withTransaction(async () => {
      released = false;

      const currentTransaction =
        await repository.findTransactionById(
          transaction._id
        );

      if (
        !currentTransaction ||
        currentTransaction.status === "succeeded"
      ) {
        throw makeError("Payment has already succeeded", 409);
      }

      const currentOrder = await Order.findOne({
        _id: order._id,
        customerId
      }).session(dbSession);

      if (!currentOrder) {
        throw makeError("Order not found", 404);
      }

      if (
        ["paid", "refunded", "partially_refunded"]
          .includes(currentOrder.paymentStatus)
      ) {
        throw makeError(
          "This order requires separate refund handling",
          409
        );
      }

      if (!currentOrder.stockReserved) {
        return;
      }

      if (
        currentOrder.paymentTransactionId?.toString() !==
        transaction._id.toString()
      ) {
        throw makeError(
          "This checkout session is no longer associated with the order",
          409
        );
      }

      if (
        currentOrder.countryCode !== countryCode ||
        currentOrder.currency !== currency
      ) {
        throw makeError(
          "Order inventory market has changed",
          409
        );
      }

      const updatedOrder = await Order.findOneAndUpdate(
        {
          _id: currentOrder._id,

          customerId,

          stockReserved: true,

          paymentStatus: {
            $in: ["pending", "failed"]
          },

          paymentTransactionId: transaction._id,

          countryCode,

          currency
        },
        {
          $set: {
            stockReserved: false,

            stockReservationExpiresAt: null,

            paymentStatus: "failed",

            status: "cancelled"
          }
        },
        {
          session: dbSession,

          returnDocument: "after",

          runValidators: true
        }
      );

      if (!updatedOrder) {
        throw makeError(
          "Could not safely release the stock reservation",
          409
        );
      }

      await restoreMarketStock(
        updatedOrder.items,
        updatedOrder.countryCode,
        updatedOrder.currency,
        dbSession
      );

      await releaseCouponReservation(
        updatedOrder._id,
        "Customer cancelled Stripe Checkout",
        dbSession
      );

      await repository.updateTransaction(
        transaction._id,
        {
          status: "cancelled",

          failureCode: "checkout_cancelled",

          failureMessage: "Customer cancelled Stripe Checkout"
        },
        {
          session: dbSession
        }
      );

      released = true;
    });
  } finally {
    await dbSession.endSession();
  }

  return {
    message: released
      ? "Checkout cancelled and stock restored successfully"
      : "Stock reservation was already released",

    released
  };
}

module.exports = {
  createCheckoutSession,
  getCustomerPaymentStatus,
  listTransactions,
  getTransactionById,
  cancelCheckoutSession
};