const { z } = require("zod");

const objectIdSchema = z
  .string()
  .trim()
  .regex(/^[a-fA-F0-9]{24}$/, "Invalid ID");

const couponCodeSchema = z
  .string()
  .trim()
  .min(1)
  .max(50)
  .transform(value => value.toUpperCase());

const moneySchema = z
  .number()
  .finite()
  .nonnegative();

const usageLimitSchema = z
  .number()
  .int()
  .positive()
  .max(Number.MAX_SAFE_INTEGER)
  .nullable();

const dateSchema = z.coerce
  .date()
  .nullable();

const couponFields = z.object({
  code: couponCodeSchema,

  name: z.string().trim().max(150),

  description: z.string().trim().max(500),

  discountType: z.enum([
    "percent",
    "fixed",
    "free_shipping"
  ]),

  discountAmount: moneySchema,

  minimumOrderAmount: moneySchema,

  maximumDiscountAmount: moneySchema.nullable(),

  firstOrderOnly: z.boolean(),

  applicableProducts: z.array(objectIdSchema),

  applicableCategories: z.array(objectIdSchema),

  usageLimit: usageLimitSchema,

  perCustomerLimit: usageLimitSchema,

  visibility: z.enum(["public", "private"]),

  startDate: dateSchema,

  expiryDate: dateSchema,

  isActive: z.boolean()
}).strict();

function validateCouponRules(data, context) {
  if (
    data.discountType === "percent" &&
    (
      data.discountAmount <= 0 ||
      data.discountAmount > 100
    )
  ) {
    context.addIssue({
      code: "custom",
      path: ["discountAmount"],
      message: "Percentage discount must be greater than 0 and at most 100"
    });
  }

  if (
    data.discountType === "fixed" &&
    data.discountAmount <= 0
  ) {
    context.addIssue({
      code: "custom",
      path: ["discountAmount"],
      message: "Fixed discount must be greater than zero"
    });
  }

  if (
    data.discountType === "free_shipping" &&
    data.discountAmount !== 0
  ) {
    context.addIssue({
      code: "custom",
      path: ["discountAmount"],
      message: "Free shipping coupons must have a discount amount of zero"
    });
  }

  if (
    data.startDate &&
    data.expiryDate &&
    data.expiryDate <= data.startDate
  ) {
    context.addIssue({
      code: "custom",
      path: ["expiryDate"],
      message: "Expiry date must be after the start date"
    });
  }

  if (
    data.usageLimit !== null &&
    data.usageLimit !== undefined &&
    data.perCustomerLimit !== null &&
    data.perCustomerLimit !== undefined &&
    data.perCustomerLimit > data.usageLimit
  ) {
    context.addIssue({
      code: "custom",
      path: ["perCustomerLimit"],
      message: "Customer usage limit cannot exceed total usage limit"
    });
  }
}

const createCouponSchema = couponFields.extend({
  name: couponFields.shape.name.default(""),

  description:
    couponFields.shape.description.default(""),

  minimumOrderAmount: moneySchema.default(0),

  maximumDiscountAmount:
    moneySchema.nullable().default(null),

  firstOrderOnly: z.boolean().default(false),

  applicableProducts:
    z.array(objectIdSchema).default([]),

  applicableCategories:
    z.array(objectIdSchema).default([]),

  usageLimit: usageLimitSchema.default(null),

  perCustomerLimit:
    usageLimitSchema.default(null),

  visibility:
    z.enum(["public", "private"]).default("public"),

  startDate: dateSchema.default(null),

  expiryDate: dateSchema.default(null),

  isActive: z.boolean().default(true)
}).superRefine(validateCouponRules);

const updateCouponSchema = couponFields
  .partial()
  .refine(
    data => Object.keys(data).length > 0,
    {
      message: "Provide at least one field to update"
    }
  );

const validateCouponSchema = z.object({
  code: couponCodeSchema,
  orderAmount: z.coerce.number().finite().nonnegative()
});

module.exports = {
  couponCodeSchema,
  createCouponSchema,
  updateCouponSchema,
  validateCouponSchema,
  validateCouponRules
};