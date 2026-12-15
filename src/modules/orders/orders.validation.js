const { z } = require("zod");

const {
  currencyCodeSchema
} = require("../currency/currency.validation");

const {
  couponCodeSchema
} = require("../coupons/coupons.validation");

const objectId = z
  .string()
  .trim()
  .regex(/^[a-fA-F0-9]{24}$/, "Invalid ID")
  .transform(value => value.toLowerCase());

const countryCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(
    /^[A-Z]{2}$/,
    "Invalid country code"
  );

const optionalCouponCodeSchema = z
  .union([
    couponCodeSchema,
    z.literal(""),
    z.null()
  ])
  .optional()
  .transform(value => value || null);

const createOrderSchema = z.object({
  paymentMethod: z
    .enum(["stripe", "razorpay"])
    .default("stripe"),

  addressId: objectId,

  countryCode: countryCodeSchema,

  currency: currencyCodeSchema,

  couponCode: optionalCouponCodeSchema,

  items: z.array(
    z.object({
      productId: objectId,

      variantId: objectId,

      sizeOptionId: objectId,

      quantity: z.coerce
        .number()
        .int()
        .min(1)
        .max(100)
    })
  ).min(1).max(50)
});

const updateOrderSchema = z.object({
  status: z.enum([
    "pending",
    "confirmed",
    "processing",
    "shipped",
    "delivered",
    "cancelled"
  ]).optional(),

  trackingProvider: z.string()
    .trim()
    .max(100)
    .optional(),

  trackingNumber: z.string()
    .trim()
    .max(100)
    .optional(),

  trackingUrl: z.string()
    .trim()
    .url()
    .optional()
    .or(z.literal(""))
}).refine(
  data => Object.keys(data).length > 0,
  {
    message: "Provide at least one field to update"
  }
);

module.exports = {
  createOrderSchema,
  updateOrderSchema
};