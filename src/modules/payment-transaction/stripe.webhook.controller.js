const mongoose = require("mongoose");

const Order = require("../../models/Order");
const PaymentTransaction = require("../../models/PaymentTransaction");

const {
  restoreMarketStock
} = require("../../utils/market-stock");

const {
  getStripeClient,
  getStripeWebhookSecret
} = require("./stripe.client");

const {
  validateStripePayment
} = require("../../utils/stripe-money");

const {
  confirmCouponRedemption,
  releaseCouponReservation
} = require("../coupons/coupons.redemption.service");

const {
  removePurchasedItems
} = require("../cart/cart.service");

function validateMetadata(stripeSession, transaction) {
  if (
    transaction.paymentMethod !== "stripe" ||
    transaction.transactionType !== "payment"
  ) {
    throw new Error("Invalid Stripe transaction");
  }

  if (
    stripeSession.metadata?.transactionId !==
      transaction._id.toString() ||
    stripeSession.metadata?.orderId !==
      transaction.orderId.toString()
  ) {
    throw new Error(
      "Stripe session metadata does not match transaction"
    );
  }
}

function validateStripeOrder(order, transaction) {
  if (order.paymentMethod !== "stripe") {
    throw new Error(
      "Stripe webhook cannot modify a non-Stripe order"
    );
  }

  if (
    String(order.customerId) !==
    String(transaction.customerId)
  ) {
    throw new Error(
      "Payment transaction customer does not match order"
    );
  }

  if (
    String(order._id) !==
    String(transaction.orderId)
  ) {
    throw new Error(
      "Payment transaction does not match order"
    );
  }
}

function validateInventoryMarket(order, stripeSession) {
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

  if (
    stripeSession.metadata?.countryCode &&
    stripeSession.metadata.countryCode !== countryCode
  ) {
    throw new Error(
      "Stripe session inventory country does not match order"
    );
  }

  for (const item of order.items) {
    if (
      item.countryCode !== countryCode ||
      item.currency !== currency
    ) {
      throw new Error(
        `Inventory market mismatch for ${item.productName}`
      );
    }
  }

  return {
    countryCode,
    currency
  };
}

async function markPaymentSucceeded(stripeSession) {
  const session = await mongoose.startSession();

  try {
    await session.withTransaction(async () => {
      const transaction =
        await PaymentTransaction.findOne({
          stripeCheckoutSessionId: stripeSession.id,
          paymentMethod: "stripe",
          transactionType: "payment"
        }).session(session);

      if (!transaction) {
        throw new Error(
          "Payment transaction not found"
        );
      }

      validateMetadata(
        stripeSession,
        transaction
      );

      if (stripeSession.payment_status !== "paid") {
        throw new Error(
          "Stripe payment is not completed"
        );
      }

      validateStripePayment(
        transaction.amount,
        transaction.currency,
        stripeSession.amount_total,
        stripeSession.currency
      );

      const order = await Order.findById(
        transaction.orderId
      ).session(session);

      if (!order) {
        throw new Error("Order not found");
      }

      validateStripeOrder(
        order,
        transaction
      );

      validateStripePayment(
        order.totalAmount,
        order.currency,
        stripeSession.amount_total,
        stripeSession.currency
      );

      if (
        [
          "succeeded",
          "refunded",
          "partially_refunded"
        ].includes(transaction.status)
      ) {
        return;
      }

      if (order.status === "cancelled") {
        transaction.status = "succeeded";

        transaction.stripePaymentIntentId =
          typeof stripeSession.payment_intent === "string"
            ? stripeSession.payment_intent
            : stripeSession.payment_intent?.id || null;

        transaction.paidAt =
          transaction.paidAt || new Date();

        transaction.reconciliationRequired = true;
        transaction.refundRequired = true;

        transaction.reconciliationReason =
          "late_payment_on_cancelled_order";

        transaction.failureCode =
          "late_payment_on_cancelled_order";

        transaction.failureMessage =
          "Payment received for a cancelled order. Refund review required.";

        transaction.metadata = {
          ...transaction.metadata,
          reconciliationRequired: true,
          refundRequired: true,
          latePaymentCapturedAt: new Date()
        };

        await transaction.save({ session });

        if (
          !["refunded", "partially_refunded"]
            .includes(order.paymentStatus)
        ) {
          order.paymentStatus = "paid";
        }

        await order.save({ session });

        return;
      }

if (
        order.paymentTransactionId?.toString() !==
        transaction._id.toString()
      ) {
        throw new Error(
          "Payment transaction is no longer associated with this order"
        );
      }

      if (
        [
          "paid",
          "refunded",
          "partially_refunded"
        ].includes(order.paymentStatus)
      ) {
        throw new Error(
          "Order payment has already been processed"
        );
      }

      if (
        order.status === "cancelled" ||
        !order.stockReserved
      ) {
        throw new Error(
          "Payment received without an active stock reservation"
        );
      }

      validateInventoryMarket(
        order,
        stripeSession
      );

      if (order.couponRedemptionId) {
        const redemption =
          await confirmCouponRedemption(
            order._id,
            session
          );

        if (
          !redemption ||
          redemption._id.toString() !==
            order.couponRedemptionId.toString()
        ) {
          throw new Error(
            "Coupon redemption does not match order"
          );
        }
      }

      transaction.status = "succeeded";

      transaction.stripePaymentIntentId =
        typeof stripeSession.payment_intent === "string"
          ? stripeSession.payment_intent
          : stripeSession.payment_intent?.id || null;

      transaction.paidAt =
        transaction.paidAt || new Date();

      transaction.failureCode = null;
      transaction.failureMessage = null;

      await transaction.save({
        session
      });

      order.paymentStatus = "paid";

      order.stockReserved = false;

      order.stockReservationExpiresAt = null;

      if (order.status === "pending") {
        order.status = "confirmed";
      }

      await order.save({
        session
      });

      await removePurchasedItems(
        order.customerId,
        order.items,
        session
      );
    });
  } finally {
    await session.endSession();
  }
}

async function releaseReservedStock(
  order,
  stripeSession,
  session
) {
  if (!order.stockReserved) {
    return;
  }

  const {
    countryCode,
    currency
  } = validateInventoryMarket(
    order,
    stripeSession
  );

  await restoreMarketStock(
    order.items,
    countryCode,
    currency,
    session
  );

  order.stockReserved = false;
  order.stockReservationExpiresAt = null;
}

async function markPaymentFailed(
  stripeSession,
  reason
) {
  if (
    stripeSession.payment_status === "paid" ||
    stripeSession.payment_status === "no_payment_required"
  ) {
    throw new Error(
      "Cannot release inventory for a completed payment"
    );
  }

  const isExpired =
    reason === "Checkout session expired";

  if (
    isExpired &&
    stripeSession.status !== "expired"
  ) {
    throw new Error(
      "Stripe checkout session has not expired"
    );
  }

  const session = await mongoose.startSession();

  try {
    await session.withTransaction(async () => {
      const transaction =
        await PaymentTransaction.findOne({
          stripeCheckoutSessionId: stripeSession.id,
          paymentMethod: "stripe",
          transactionType: "payment"
        }).session(session);

      if (
        !transaction ||
        [
          "succeeded",
          "refunded",
          "partially_refunded"
        ].includes(transaction.status)
      ) {
        return;
      }

      validateMetadata(
        stripeSession,
        transaction
      );

      const order = await Order.findById(
        transaction.orderId
      ).session(session);

      if (!order) {
        return;
      }

      validateStripeOrder(
        order,
        transaction
      );

      if (
        [
          "paid",
          "refunded",
          "partially_refunded"
        ].includes(order.paymentStatus)
      ) {
        return;
      }

      const isCurrentTransaction =
        order.paymentTransactionId?.toString() ===
        transaction._id.toString();

      if (
        isCurrentTransaction &&
        order.status === "cancelled" &&
        !order.stockReserved
      ) {
        return;
      }

      transaction.status = isExpired
        ? "cancelled"
        : "failed";

      transaction.failureCode = isExpired
        ? "checkout_session_expired"
        : "payment_failed";

      transaction.failureMessage = reason;

      await transaction.save({
        session
      });

      if (!isCurrentTransaction) {
        return;
      }

      await releaseCouponReservation(
        order._id,
        reason,
        session
      );

      await releaseReservedStock(
        order,
        stripeSession,
        session
      );

      order.paymentStatus = "failed";
      order.status = "cancelled";

      await order.save({
        session
      });
    });
  } finally {
    await session.endSession();
  }
}

async function handleWebhook(req, res) {
  let event;

  try {
    const stripe = getStripeClient();

    const webhookSecret =
      getStripeWebhookSecret();

    const signature =
      req.headers["stripe-signature"];

    if (!signature) {
      return res.status(400).json({
        success: false,
        message: "Missing Stripe signature"
      });
    }

    event = stripe.webhooks.constructEvent(
      req.body,
      signature,
      webhookSecret
    );
  } catch (error) {
    console.error(
      "Stripe webhook signature error:",
      error.message
    );

    return res.status(400).json({
      success: false,
      message: "Invalid Stripe webhook signature"
    });
  }

  try {
    switch (event.type) {
      case "checkout.session.completed":
        if (
          event.data.object.payment_status === "paid"
        ) {
          await markPaymentSucceeded(
            event.data.object
          );
        }

        break;

      case "checkout.session.async_payment_succeeded":
        await markPaymentSucceeded(
          event.data.object
        );

        break;

      case "checkout.session.async_payment_failed":
        await markPaymentFailed(
          event.data.object,
          "Asynchronous payment failed"
        );

        break;

      case "checkout.session.expired":
        await markPaymentFailed(
          event.data.object,
          "Checkout session expired"
        );

        break;

      default:
        break;
    }

    return res.status(200).json({
      success: true,
      received: true
    });
  } catch (error) {
    console.error(
      "Stripe webhook processing error:",
      error
    );

    return res.status(500).json({
      success: false,
      message: "Webhook processing failed"
    });
  }
}

module.exports = {
  handleWebhook
};