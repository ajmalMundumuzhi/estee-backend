const service = require("./razorpay.service");

const {
  orderIdSchema,
  createRazorpayOrderSchema,
  verifyRazorpayPaymentSchema,
  paymentMethodsQuerySchema
} = require("./razorpay.validation");

function sendError(res, error) {
  if (error.name === "ZodError") {
    return res.status(400).json({
      success: false,

      message:
        error.issues?.[0]?.message ||
        "Invalid request"
    });
  }

  const statusCode =
    Number.isInteger(error.statusCode) &&
    error.statusCode >= 400 &&
    error.statusCode <= 599
      ? error.statusCode
      : 500;

  if (statusCode >= 500) {
    console.error(
      "Razorpay request failed:",
      error.message
    );
  }

  return res.status(statusCode).json({
    success: false,

    message:
      statusCode === 500
        ? "Unable to process Razorpay request"
        : error.message
  });
}

async function getPaymentMethods(req, res) {
  try {
    const data =
      paymentMethodsQuerySchema.parse(
        req.query
      );

    const result =
      service.getPaymentMethods(
        data.countryCode,
        data.currency
      );

    return res.status(200).json({
      success: true,
      data: result
    });
  } catch (error) {
    return sendError(res, error);
  }
}

async function createOrder(req, res) {
  try {
    const data =
      createRazorpayOrderSchema.parse(
        req.body
      );

    const result =
      await service.createRazorpayOrder(
        req.user.id,
        data.orderId
      );

    return res.status(200).json({
      success: true,
      data: result
    });
  } catch (error) {
    return sendError(res, error);
  }
}

async function verifyPayment(req, res) {
  try {
    const data =
      verifyRazorpayPaymentSchema.parse(
        req.body
      );

    const result =
      await service.verifyRazorpayPayment(
        req.user.id,
        data
      );

    return res.status(200).json({
      success: true,
      data: result
    });
  } catch (error) {
    return sendError(res, error);
  }
}

async function getPaymentStatus(req, res) {
  try {
    const orderId =
      orderIdSchema.parse(
        req.params.orderId
      );

    const result =
      await service.getRazorpayPaymentStatus(
        req.user.id,
        orderId
      );

    return res.status(200).json({
      success: true,
      data: result
    });
  } catch (error) {
    return sendError(res, error);
  }
}

module.exports = {
  getPaymentMethods,
  createOrder,
  verifyPayment,
  getPaymentStatus
};