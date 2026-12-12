const { z } = require("zod");

const currencyCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/, "Invalid currency code");

const currencyQuerySchema = z.object({
  currency: currencyCodeSchema.optional(),
  _: z.coerce.number().optional()
}).strict();

const conversionQuerySchema = z.object({
  currency: currencyCodeSchema,
  amount: z.coerce.number().finite().min(0)
}).strict();

module.exports = {
  currencyCodeSchema,
  currencyQuerySchema,
  conversionQuerySchema
};