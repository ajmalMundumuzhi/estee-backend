const mongoose = require("mongoose");
const Coupon = require("../../models/Coupon");
const Product = require("../../models/Product");
const Category = require("../../models/Category");

const repository = require("./coupons.repository");

const {
  createCouponSchema,
  updateCouponSchema,
  couponCodeSchema
} = require("./coupons.validation");

const {
  calculateCouponDiscount
} = require("./coupons.calculator");

const {
  validateCouponEligibility
} = require("./coupons.eligibility");

function makeError(message, statusCode = 400) {
  return Object.assign(new Error(message), {
    statusCode
  });
}

function normalizeIds(values = []) {
  return [
    ...new Set(
      values.map(value =>
        String(value?._id || value)
      )
    )
  ];
}

function getPublicCouponFilter() {
  const now = new Date();

  return {
    isActive: true,
    visibility: "public",

    $and: [
      {
        $or: [
          { startDate: null },
          { startDate: { $lte: now } }
        ]
      },
      {
        $or: [
          { expiryDate: null },
          { expiryDate: { $gt: now } }
        ]
      },
      {
        $or: [
          { usageLimit: null },
          {
            $expr: {
              $lt: [
                {
                  $add: [
                    {
                      $ifNull: [
                        "$usedCount",
                        0
                      ]
                    },
                    {
                      $ifNull: [
                        "$reservedCount",
                        0
                      ]
                    }
                  ]
                },
                "$usageLimit"
              ]
            }
          }
        ]
      }
    ]
  };
}

async function validateReferences(data) {
  if (data.applicableProducts !== undefined) {
    const productIds = normalizeIds(
      data.applicableProducts
    );

    if (productIds.length) {
      const count = await Product.countDocuments({
        _id: {
          $in: productIds
        }
      });

      if (count !== productIds.length) {
        throw makeError(
          "One or more selected products do not exist"
        );
      }
    }

    data.applicableProducts = productIds;
  }

  if (data.applicableCategories !== undefined) {
    const categoryIds = normalizeIds(
      data.applicableCategories
    );

    if (categoryIds.length) {
      const count = await Category.countDocuments({
        _id: {
          $in: categoryIds
        }
      });

      if (count !== categoryIds.length) {
        throw makeError(
          "One or more selected categories do not exist"
        );
      }
    }

    data.applicableCategories = categoryIds;
  }

  return data;
}

function getCouponConfiguration(coupon) {
  return {
    code: coupon.code,

    name: coupon.name ?? "",

    description: coupon.description ?? "",

    discountType: coupon.discountType,

    discountAmount: coupon.discountAmount,

    minimumOrderAmount:
      coupon.minimumOrderAmount ?? 0,

    maximumDiscountAmount:
      coupon.maximumDiscountAmount ?? null,

    firstOrderOnly:
      coupon.firstOrderOnly ?? false,

    applicableProducts: normalizeIds(
      coupon.applicableProducts || []
    ),

    applicableCategories: normalizeIds(
      coupon.applicableCategories || []
    ),

    usageLimit: coupon.usageLimit ?? null,

    perCustomerLimit:
      coupon.perCustomerLimit ?? null,

    visibility: coupon.visibility ?? "private",

    startDate: coupon.startDate ?? null,

    expiryDate: coupon.expiryDate ?? null,

    isActive: coupon.isActive ?? true
  };
}

function formatPublicCoupon(coupon) {
  return {
    _id: coupon._id,
    code: coupon.code,
    name: coupon.name,
    description: coupon.description,
    discountType: coupon.discountType,
    discountAmount: coupon.discountAmount,
    baseCurrency: coupon.baseCurrency || "AUD",
    minimumOrderAmount:
      coupon.minimumOrderAmount ?? 0,
    maximumDiscountAmount:
      coupon.maximumDiscountAmount ?? null,
    firstOrderOnly:
      coupon.firstOrderOnly ?? false,
    applicableProducts:
      coupon.applicableProducts || [],
    applicableCategories:
      coupon.applicableCategories || [],
    startDate: coupon.startDate,
    expiryDate: coupon.expiryDate,
    isActive: coupon.isActive
  };
}

async function listCoupons(includeAll = false) {
  if (includeAll) {
    return repository.findAll();
  }

  const coupons = await repository.findAll(
    getPublicCouponFilter()
  );

  return coupons.map(formatPublicCoupon);
}

async function getCoupon(
  id,
  session = null
) {
  if (!mongoose.isValidObjectId(id)) {
    throw makeError(
      "Invalid coupon ID"
    );
  }

  const coupon = await repository.findById(
    id,
    session
  );

  if (!coupon) {
    throw makeError(
      "Coupon not found",
      404
    );
  }

  return coupon;
}

async function createCoupon(data) {
  const parsed = createCouponSchema.parse(
    data
  );

  const existing =
    await repository.findByCodeIncludingDeleted(
      parsed.code
    );

  if (existing) {
    throw makeError(
      "Coupon code already exists",
      409
    );
  }

  await validateReferences(parsed);

  try {
    return await repository.create(parsed);
  } catch (error) {
    if (error.code === 11000) {
      throw makeError(
        "Coupon code already exists",
        409
      );
    }

    throw error;
  }
}

async function updateCoupon(id, data) {
  const updates = updateCouponSchema.parse(
    data
  );

  const current = await getCoupon(id);

  const configuration =
    getCouponConfiguration(current);

  const merged = createCouponSchema.parse({
    ...configuration,
    ...updates
  });

  const usageCount =
    Number(current.usedCount ?? 0) +
    Number(current.reservedCount ?? 0);

  if (
    merged.usageLimit != null &&
    merged.usageLimit < usageCount
  ) {
    throw makeError(
      "Usage limit cannot be lower than existing redemptions and reservations",
      409
    );
  }

  if (merged.code !== current.code) {
    const existing =
      await repository.findByCodeIncludingDeleted(
        merged.code
      );

    if (
      existing &&
      String(existing._id) !== String(id)
    ) {
      throw makeError(
        "Coupon code already exists",
        409
      );
    }
  }

  await validateReferences(merged);

  const filter = {
    _id: current._id,
    isDeleted: { $ne: true },
    updatedAt: current.updatedAt
  };

  if (merged.usageLimit != null) {
    filter.$expr = {
      $lte: [
        {
          $add: [
            {
              $ifNull: [
                "$usedCount",
                0
              ]
            },
            {
              $ifNull: [
                "$reservedCount",
                0
              ]
            }
          ]
        },
        merged.usageLimit
      ]
    };
  }

  try {
    const updated =
      await Coupon.findOneAndUpdate(
        filter,
        {
          $set: merged
        },
        {
          returnDocument: "after"
        }
      );

    if (!updated) {
      throw makeError(
        "Coupon changed during the update. Please retry.",
        409
      );
    }

    return updated;
  } catch (error) {
    if (error.code === 11000) {
      throw makeError(
        "Coupon code already exists",
        409
      );
    }

    throw error;
  }
}

async function deleteCoupon(id) {
  await getCoupon(id);

  const coupon = await repository.remove(
    id
  );

  if (!coupon) {
    throw makeError(
      "Coupon not found",
      404
    );
  }

  return coupon;
}

async function getEligibleCoupon({
  code,
  customerId = null,
  session = null
}) {
  const normalizedCode =
    couponCodeSchema.parse(code);

  const coupon = await repository.findByCode(
    normalizedCode,
    session
  );

  await validateCouponEligibility({
    coupon,
    customerId,
    session
  });

  return coupon;
}

async function evaluateCoupon({
  code,
  customerId = null,
  items,
  shippingChargeAUD = 0,
  shippingCharge,
  currency = "AUD",
  exchangeRate = 1,
  session = null
}) {
  const coupon = await getEligibleCoupon({
    code,
    customerId,
    session
  });

  const calculation =
    calculateCouponDiscount({
      coupon,
      items,
      shippingChargeAUD,
      shippingCharge,
      currency,
      exchangeRate
    });

  if (calculation.totalDiscount <= 0) {
    throw makeError(
      "This coupon does not provide a discount for your current order"
    );
  }

  return {
    coupon,
    calculation
  };
}

async function validateCoupon() {
  throw makeError(
    "Coupon validation requires verified cart information",
    400
  );
}

module.exports = {
  listCoupons,
  getCoupon,
  createCoupon,
  updateCoupon,
  deleteCoupon,
  getEligibleCoupon,
  evaluateCoupon,
  validateCoupon
};