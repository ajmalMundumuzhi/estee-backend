const { z } = require("zod");
const {
  currencyCodeSchema
} = require("../currency/currency.validation");

const checkoutPreviewSchema = z.object({
  addressId: z.string().regex(/^[0-9a-fA-F]{24}$/),
  currency: currencyCodeSchema.default("AUD")
}).strict();

const createCheckoutSchema = z.object({
  addressId: z.string().regex(/^[0-9a-fA-F]{24}$/),
  currency: currencyCodeSchema.default("AUD"),
  paymentMethod: z.enum(["stripe", "cod"])
}).strict();

module.exports = {
  checkoutPreviewSchema,
  createCheckoutSchema
};