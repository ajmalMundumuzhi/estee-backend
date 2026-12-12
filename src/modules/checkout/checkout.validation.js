const { z } = require("zod");

const {
  currencyCodeSchema
} = require("../currency/currency.validation");

const addressIdSchema = z
  .string()
  .trim()
  .regex(/^[0-9a-fA-F]{24}$/, "Invalid address ID");

const checkoutPreviewSchema = z.object({
  addressId: addressIdSchema,
  currency: currencyCodeSchema
}).strict();

const createCheckoutSchema = z.object({
  addressId: addressIdSchema,
  currency: currencyCodeSchema,
  paymentMethod: z.enum(["stripe", "cod"])
}).strict();

module.exports = {
  checkoutPreviewSchema,
  createCheckoutSchema
};