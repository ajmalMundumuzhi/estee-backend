const { z } = require("zod");

const sizeOptionSchema = z.object({
  size: z.string().trim().min(1, "Size is required"),
  sku: z.string().trim().optional(),
  price: z.coerce.number().nonnegative(),
  compareAtPrice: z.coerce.number().nonnegative().nullable().optional(),
  weightGrams: z.coerce.number().int().positive({
    message: "Weight must be greater than 0 grams"
  }),
  stock: z.coerce.number().int().nonnegative().default(0),
  isActive: z.boolean().default(true)
});

const productVariantSchema = z.object({
  color: z.string().trim().min(1, "Colour is required"),
  images: z.array(z.string().url()).default([]),
  sizes: z.array(sizeOptionSchema).min(1),
  isActive: z.boolean().default(true)
});

const productSchema = z.object({
  name: z.string().trim().min(1),
  slug: z.string().trim().optional(),
  description: z.string().optional(),
  categoryId: z.string().nullable().optional(),
  subcategoryIds: z.array(z.string()).optional(),
  offerId: z.string().nullable().optional(),
  isActive: z.boolean().optional(),
  isBestSeller: z.boolean().optional(),
  isNewArrival: z.boolean().optional(),
  isOnSale: z.boolean().optional(),
  isSoldOut: z.boolean().optional(),
  details: z.record(z.string(), z.unknown()).optional(),
  variants: z.array(productVariantSchema).min(1)
});

const createProductSchema = productSchema.extend({
  description: z.string().default(""),
  subcategoryIds: z.array(z.string()).default([]),
  isActive: z.boolean().default(true),
  isBestSeller: z.boolean().default(false),
  isNewArrival: z.boolean().default(true),
  isOnSale: z.boolean().default(false),
  isSoldOut: z.boolean().default(false),
  details: z.record(z.string(), z.unknown()).default({})
});

const updateProductSchema = productSchema.partial();

module.exports = {
  createProductSchema,
  updateProductSchema
};