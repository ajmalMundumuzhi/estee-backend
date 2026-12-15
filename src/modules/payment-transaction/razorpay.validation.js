const { z } = require("zod");

const orderIdSchema = z.string().regex(
  /^[0-9a-fA-F]{24}$/,
  "Invalid order ID"
);

const razorpayOrderIdSchema = z
  .string()
  .trim()
  .min(7)
  .max(100)
  .regex(
    /^order_[a-zA-Z0-9]+$/,
    "Invalid Razorpay order ID"
  );

const razorpayPaymentIdSchema = z
  .string()
  .trim()
  .min(5)
  .max(100)
  .regex(
    /^pay_[a-zA-Z0-9]+$/,
    "Invalid Razorpay payment ID"
  );

const razorpaySignatureSchema = z
  .string()
  .regex(
    /^[a-fA-F0-9]{64}$/,
    "Invalid Razorpay payment signature"
  );

const createRazorpayOrderSchema = z.object({
  orderId: orderIdSchema
}).strict();

const verifyRazorpayPaymentSchema = z.object({
  orderId: orderIdSchema,

  razorpay_order_id:
    razorpayOrderIdSchema,

  razorpay_payment_id:
    razorpayPaymentIdSchema,

  razorpay_signature:
    razorpaySignatureSchema
}).strict();

const paymentMethodsQuerySchema = z.object({
  countryCode: z
    .string()
    .trim()
    .toUpperCase()
    .regex(
      /^[A-Z]{2}$/,
      "Invalid country code"
    ),

  currency: z
    .string()
    .trim()
    .toUpperCase()
    .regex(
      /^[A-Z]{3}$/,
      "Invalid currency"
    )
}).strict();

module.exports = {
  orderIdSchema,
  razorpayOrderIdSchema,
  razorpayPaymentIdSchema,
  razorpaySignatureSchema,
  createRazorpayOrderSchema,
  verifyRazorpayPaymentSchema,
  paymentMethodsQuerySchema
};