const { z } = require("zod");

const {
  couponCodeSchema
} = require("./coupons.validation");

const {
  currencyCodeSchema
} = require("../currency/currency.validation");

const objectIdSchema = z
  .string()
  .trim()
  .regex(
    /^[a-fA-F0-9]{24}$/,
    "Invalid ID"
  )
  .transform(
    value => value.toLowerCase()
  );

const countryCodeSchema = z
  .string()
  .trim()
  .transform(
    value => value.toUpperCase()
  )
  .refine(
    value => /^[A-Z]{2}$/.test(value),
    "Invalid country code"
  );

const cartItemSchema = z.object({
  productId: objectIdSchema,

  variantId: objectIdSchema,

  sizeOptionId: objectIdSchema,

  quantity: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
}).strict();

const validateCartCouponSchema = z.object({
  code: couponCodeSchema,

  currency:
    currencyCodeSchema.default("AUD"),

  country: z.string()
    .trim()
    .min(2)
    .max(100),

  countryCode:
    countryCodeSchema.optional(),

  city: z.string()
    .trim()
    .max(100)
    .default(""),

  items: z.array(cartItemSchema)
    .min(1)
    .max(50)
}).strict();

module.exports = {
  cartItemSchema,
  validateCartCouponSchema
};