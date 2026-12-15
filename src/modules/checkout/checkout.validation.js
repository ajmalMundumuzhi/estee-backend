const { z } = require("zod");

const {
  currencyCodeSchema
} = require("../currency/currency.validation");

const {
  couponCodeSchema
} = require("../coupons/coupons.validation");

const checkoutPreviewSchema = z.object({
  addressId: z
    .string()
    .trim()
    .regex(
      /^[a-fA-F0-9]{24}$/,
      "Invalid address ID"
    ),

  countryCode: z
    .string()
    .trim()
    .toUpperCase()
    .regex(
      /^[A-Z]{2}$/,
      "Invalid country code"
    ),

  currency: currencyCodeSchema,

  couponCode: z.union([
    couponCodeSchema,
    z.literal(""),
    z.null()
  ]).optional()
});

const createCheckoutSchema =
  checkoutPreviewSchema.extend({
    paymentMethod: z.literal("cod")
  });

module.exports = {
  checkoutPreviewSchema,
  createCheckoutSchema
};