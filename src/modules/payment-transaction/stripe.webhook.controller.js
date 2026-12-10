const mongoose = require("mongoose");

const Order = require("../../models/Order");
const PaymentTransaction = require("../../models/PaymentTransaction");
const ProductVariant = require("../../models/ProductVariant");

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

function validateMetadata(stripeSession, transaction) {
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

async function markPaymentSucceeded(stripeSession) {
  const session = await mongoose.startSession();

  try {
    await session.withTransaction(async () => {
      const transaction = await PaymentTransaction.findOne({
        stripeCheckoutSessionId: stripeSession.id,
        paymentMethod: "stripe",
        transactionType: "payment"
      }).session(session);

      if (!transaction) {
        throw new Error("Payment transaction not found");
      }

      validateMetadata(stripeSession, transaction);

      if (stripeSession.payment_status !== "paid") {
        throw new Error("Stripe payment is not completed");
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

      validateStripePayment(
        order.totalAmount,
        order.currency,
        stripeSession.amount_total,
        stripeSession.currency
      );

      if (transaction.status === "succeeded") {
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

      if (order.paymentStatus === "paid") {
        throw new Error("Order is already paid");
      }

      if (
        order.status === "cancelled" ||
        !order.stockReserved
      ) {
        throw new Error(
          "Payment received without an active stock reservation"
        );
      }

      if (order.couponRedemptionId) {
        const redemption = await confirmCouponRedemption(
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

      await transaction.save({ session });

      order.paymentStatus = "paid";
      order.stockReserved = false;
      order.stockReservationExpiresAt = null;

      if (order.status === "pending") {
        order.status = "confirmed";
      }

      await order.save({ session });
    });
  } finally {
    await session.endSession();
  }
}

async function releaseReservedStock(order, session) {
  if (!order.stockReserved) return;

  for (const item of order.items) {
    const result = await ProductVariant.updateOne(
      {
        _id: item.variantId,
        productId: item.productId,
        "sizes._id": item.sizeOptionId
      },
      {
        $inc: {
          "sizes.$.stock": Number(item.quantity)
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

  order.stockReserved = false;
  order.stockReservationExpiresAt = null;
}

async function markPaymentFailed(stripeSession, reason) {
  const session = await mongoose.startSession();

  try {
    await session.withTransaction(async () => {
      const transaction = await PaymentTransaction.findOne({
        stripeCheckoutSessionId: stripeSession.id,
        paymentMethod: "stripe",
        transactionType: "payment"
      }).session(session);

      if (
        !transaction ||
        transaction.status === "succeeded"
      ) {
        return;
      }

      validateMetadata(stripeSession, transaction);

      const order = await Order.findById(
        transaction.orderId
      ).session(session);

      if (
        !order ||
        order.paymentStatus === "paid"
      ) {
        return;
      }

      const isCurrentTransaction =
        order.paymentTransactionId?.toString() ===
        transaction._id.toString();

      const isExpired =
        reason === "Checkout session expired";

      transaction.status = isExpired
        ? "cancelled"
        : "failed";

      transaction.failureCode = isExpired
        ? "checkout_session_expired"
        : "payment_failed";

      transaction.failureMessage = reason;

      await transaction.save({ session });

      if (!isCurrentTransaction) {
        return;
      }

      await releaseCouponReservation(
        order._id,
        reason,
        session
      );

      await releaseReservedStock(order, session);

      order.paymentStatus = "failed";
      order.status = "cancelled";

      await order.save({ session });
    });
  } finally {
    await session.endSession();
  }
}

async function handleWebhook(req, res) {
  let event;

  try {
    const stripe = getStripeClient();
    const webhookSecret = getStripeWebhookSecret();
    const signature = req.headers["stripe-signature"];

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
        if (event.data.object.payment_status === "paid") {
          await markPaymentSucceeded(event.data.object);
        }
        break;

      case "checkout.session.async_payment_succeeded":
        await markPaymentSucceeded(event.data.object);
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