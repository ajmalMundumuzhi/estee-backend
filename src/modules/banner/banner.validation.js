const { z } = require("zod");

const categoryIdSchema = z
  .string()
  .trim()
  .regex(/^[a-fA-F0-9]{24}$/, "Invalid category ID")
  .nullable();

const bannerSchema = z.object({
  categoryId: categoryIdSchema.optional().default(null),
  eyebrow: z.string().trim().max(100).optional().default(""),
  title: z.string().trim().min(1, "Banner title is required").max(150),
  description: z.string().trim().max(500).optional().default(""),
  imageUrl: z.string().trim().min(1, "Desktop banner image is required"),
  mobileImageUrl: z.string().trim().optional().default(""),
  altText: z.string().trim().max(200).optional().default(""),
  ctaText: z.string().trim().max(60).optional().default("Shop now"),
  ctaLink: z.string().trim().max(500).optional().default("/shop"),
  imagePosition: z.string().trim().max(100).optional().default("center 20%"),
  displayOrder: z.coerce.number().int().min(0).optional().default(0),
  isActive: z.boolean().optional().default(true)
});

const createBannerSchema = bannerSchema;

const updateBannerSchema = z.object({
  categoryId: categoryIdSchema.optional(),
  eyebrow: z.string().trim().max(100).optional(),
  title: z.string().trim().min(1).max(150).optional(),
  description: z.string().trim().max(500).optional(),
  imageUrl: z.string().trim().min(1).optional(),
  mobileImageUrl: z.string().trim().optional(),
  altText: z.string().trim().max(200).optional(),
  ctaText: z.string().trim().max(60).optional(),
  ctaLink: z.string().trim().max(500).optional(),
  imagePosition: z.string().trim().max(100).optional(),
  displayOrder: z.coerce.number().int().min(0).optional(),
  isActive: z.boolean().optional()
}).refine(
  data => Object.keys(data).length > 0,
  "Provide at least one field to update"
);

module.exports = {
  createBannerSchema,
  updateBannerSchema
};