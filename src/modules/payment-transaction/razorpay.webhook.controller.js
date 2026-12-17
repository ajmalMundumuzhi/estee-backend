const {
  verifyWebhookSignature
} = require("./razorpay.client");

const {
  markPaymentSucceeded,
  recordFailedPayment
} = require("./razorpay.service");

async function processCapturedPayment(payment) {
  if (!payment) {
    throw new Error(
      "Missing captured payment entity"
    );
  }

  const result = await markPaymentSucceeded(
    payment
  );

  if (result?.refundRequired) {
    console.warn(
      "Razorpay refund reconciliation required:",
      {
        orderId: result.orderId,
        orderNumber: result.orderNumber,
        paymentId: payment.id,
        razorpayOrderId: payment.order_id
      }
    );
  }

  return result;
}

async function handleWebhook(req, res) {
  const signature =
    req.headers["x-razorpay-signature"];

  if (!signature) {
    return res.status(400).json({
      success: false,
      message:
        "Missing Razorpay webhook signature"
    });
  }

  if (!Buffer.isBuffer(req.body)) {
    return res.status(400).json({
      success: false,
      message:
        "Invalid Razorpay webhook body"
    });
  }

  let event;

  try {
    const validSignature =
      verifyWebhookSignature(
        req.body,
        signature
      );

    if (!validSignature) {
      return res.status(400).json({
        success: false,
        message:
          "Invalid Razorpay webhook signature"
      });
    }

    event = JSON.parse(
      req.body.toString("utf8")
    );

    if (
      !event ||
      typeof event.event !== "string"
    ) {
      throw new Error(
        "Invalid Razorpay event"
      );
    }
  } catch (error) {
    console.error(
      "Razorpay webhook validation failed:",
      error.message
    );

    return res.status(400).json({
      success: false,
      message:
        "Unable to validate Razorpay webhook"
    });
  }

  try {
    switch (event.event) {
      case "payment.captured": {
        const payment =
          event.payload?.payment?.entity;

        await processCapturedPayment(
          payment
        );

        break;
      }

      case "order.paid": {
        const payment =
          event.payload?.payment?.entity;

        if (
          payment &&
          payment.status === "captured"
        ) {
          await processCapturedPayment(
            payment
          );
        }

        break;
      }

      case "payment.failed": {
        const payment =
          event.payload?.payment?.entity;

        if (payment) {
          await recordFailedPayment(
            payment
          );
        }

        break;
      }

      case "payment.authorized":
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
      "Razorpay webhook processing failed:",
      event.event,
      error.message
    );

    return res.status(500).json({
      success: false,
      message:
        "Razorpay webhook processing failed"
    });
  }
}

module.exports = {
  handleWebhook
};