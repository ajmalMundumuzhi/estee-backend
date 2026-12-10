const mongoose = require("mongoose");
const Coupon = require("../../models/Coupon");
const CouponRedemption = require("../../models/CouponRedemption");

const repository = require("./coupons.repository");

const {
  validateCouponEligibility
} = require("./coupons.eligibility");

const {
  calculateCouponDiscount
} = require("./coupons.calculator");

function makeError(message, statusCode = 400) {
  return Object.assign(new Error(message), {
    statusCode
  });
}

function requireTransaction(session) {
  if (
    !session ||
    typeof session.inTransaction !== "function" ||
    !session.inTransaction()
  ) {
    throw makeError(
      "An active database transaction is required",
      500
    );
  }
}

function validateId(value, name) {
  if (!mongoose.isValidObjectId(value)) {
    throw makeError(`Invalid ${name}`);
  }
}

function validateReservationExpiry(
  reservationExpiresAt,
  now = new Date()
) {
  const expiry = new Date(
    reservationExpiresAt
  );

  if (
    !reservationExpiresAt ||
    !Number.isFinite(expiry.getTime()) ||
    expiry <= now
  ) {
    throw makeError(
      "Invalid coupon reservation expiry"
    );
  }

  return expiry;
}

function buildReservationFilter(
  couponId,
  now = new Date()
) {
  return {
    _id: couponId,

    isActive: true,

    isDeleted: {
      $ne: true
    },

    $and: [
      {
        $or: [
          {
            startDate: null
          },
          {
            startDate: {
              $lte: now
            }
          }
        ]
      },
      {
        $or: [
          {
            expiryDate: null
          },
          {
            expiryDate: {
              $gt: now
            }
          }
        ]
      },
      {
        $or: [
          {
            usageLimit: null
          },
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

function buildCouponSnapshot(
  coupon,
  calculation
) {
  return {
    couponId: coupon._id,

    code: coupon.code,

    name: coupon.name || "",

    discountType:
      coupon.discountType,

    discountValue:
      calculation.discountValue,

    minimumOrderAmountAUD:
      calculation.minimumOrderAmountAUD,

    maximumDiscountAmountAUD:
      calculation.maximumDiscountAmountAUD,

    eligibleSubtotalAUD:
      calculation.eligibleSubtotalAUD,

    eligibleSubtotal:
      calculation.eligibleSubtotal,

    appliedAt: new Date()
  };
}

async function reserveCouponForOrder({
  code,
  customerId,
  orderId,
  items,
  shippingChargeAUD = 0,
  shippingCharge,
  currency = "AUD",
  exchangeRate = 1,
  reservationExpiresAt,
  session
}) {
  requireTransaction(session);

  validateId(customerId, "customer ID");
  validateId(orderId, "order ID");

  if (
    typeof code !== "string" ||
    !code.trim()
  ) {
    throw makeError(
      "Coupon code is required"
    );
  }

  const now = new Date();

  const expiry =
    validateReservationExpiry(
      reservationExpiresAt,
      now
    );

  const normalizedCode = code
    .trim()
    .toUpperCase();

  const existing =
    await repository.findRedemptionByOrderId(
      orderId,
      session
    );

  if (existing) {
    throw makeError(
      "A coupon reservation already exists for this order",
      409
    );
  }

  const coupon =
    await repository.findByCode(
      normalizedCode,
      session
    );

  await validateCouponEligibility({
    coupon,
    customerId,
    session,
    now
  });

  if (coupon.firstOrderOnly) {
    const existingUsage =
      await repository.countCustomerCouponUsage(
        coupon._id,
        customerId,
        session
      );

    if (existingUsage > 0) {
      throw makeError(
        "A first-order coupon is already reserved or redeemed",
        409
      );
    }
  }

  const calculation =
    calculateCouponDiscount({
      coupon,
      items,
      shippingChargeAUD,
      shippingCharge,
      currency,
      exchangeRate
    });

  if (
    calculation.totalDiscount <= 0
  ) {
    throw makeError(
      "This coupon does not provide a discount"
    );
  }

  const filter =
    buildReservationFilter(
      coupon._id,
      now
    );

  const updatedCoupon =
    await Coupon.findOneAndUpdate(
      filter,
      {
        $inc: {
          reservedCount: 1
        }
      },
      {
        session,
        returnDocument: "after"
      }
    );

  if (!updatedCoupon) {
    throw makeError(
      "Coupon is no longer available",
      409
    );
  }

  const redemption =
    await repository.createRedemption(
      {
        couponId: coupon._id,
        customerId,
        orderId,

        couponCode: coupon.code,

        discountType:
          coupon.discountType,

        discountAmountAUD:
          calculation.discountAmountAUD,

        discountAmount:
          calculation.discountAmount,

        shippingDiscountAUD:
          calculation.shippingDiscountAUD,

        shippingDiscount:
          calculation.shippingDiscount,

        baseCurrency:
          calculation.baseCurrency,

        currency:
          calculation.currency,

        exchangeRate:
          calculation.exchangeRate,

        status: "reserved",

        reservedAt: now,

        reservationExpiresAt:
          expiry
      },
      session
    );

  return {
    coupon: updatedCoupon,

    redemption,

    couponSnapshot:
      buildCouponSnapshot(
        coupon,
        calculation
      ),

    calculation
  };
}

async function confirmCouponRedemption(
  orderId,
  session
) {
  requireTransaction(session);

  validateId(orderId, "order ID");

  const redemption =
    await repository.findRedemptionByOrderId(
      orderId,
      session
    );

  if (!redemption) {
    return null;
  }

  if (
    redemption.status === "redeemed"
  ) {
    return redemption;
  }

  if (
    redemption.status !== "reserved"
  ) {
    throw makeError(
      "Coupon reservation is no longer active",
      409
    );
  }

  const now = new Date();

  const updatedRedemption =
    await CouponRedemption.findOneAndUpdate(
      {
        _id: redemption._id,
        status: "reserved"
      },
      {
        $set: {
          status: "redeemed",
          redeemedAt: now,
          reservationExpiresAt: null
        }
      },
      {
        session,
        returnDocument: "after"
      }
    );

  if (!updatedRedemption) {
    throw makeError(
      "Coupon redemption changed during confirmation",
      409
    );
  }

  const updatedCoupon =
    await Coupon.findOneAndUpdate(
      {
        _id: redemption.couponId,

        reservedCount: {
          $gte: 1
        }
      },
      {
        $inc: {
          reservedCount: -1,
          usedCount: 1
        }
      },
      {
        session,
        returnDocument: "after"
      }
    );

  if (!updatedCoupon) {
    throw makeError(
      "Coupon usage counters are inconsistent",
      500
    );
  }

  return updatedRedemption;
}

async function releaseCouponReservation(
  orderId,
  reason = "Order cancelled",
  session
) {
  requireTransaction(session);

  validateId(orderId, "order ID");

  const redemption =
    await repository.findRedemptionByOrderId(
      orderId,
      session
    );

  if (!redemption) {
    return null;
  }

  if (
    redemption.status === "released"
  ) {
    return redemption;
  }

  if (
    redemption.status === "redeemed"
  ) {
    throw makeError(
      "A redeemed coupon cannot be released",
      409
    );
  }

  const updatedRedemption =
    await CouponRedemption.findOneAndUpdate(
      {
        _id: redemption._id,
        status: "reserved"
      },
      {
        $set: {
          status: "released",
          releasedAt: new Date(),

          releaseReason: String(
            reason || "Order cancelled"
          ).slice(0, 500),

          reservationExpiresAt: null
        }
      },
      {
        session,
        returnDocument: "after"
      }
    );

  if (!updatedRedemption) {
    throw makeError(
      "Coupon reservation changed during release",
      409
    );
  }

  const updatedCoupon =
    await Coupon.findOneAndUpdate(
      {
        _id: redemption.couponId,

        reservedCount: {
          $gte: 1
        }
      },
      {
        $inc: {
          reservedCount: -1
        }
      },
      {
        session,
        returnDocument: "after"
      }
    );

  if (!updatedCoupon) {
    throw makeError(
      "Coupon reservation counters are inconsistent",
      500
    );
  }

  return updatedRedemption;
}

async function extendCouponReservation(
  orderId,
  reservationExpiresAt,
  session
) {
  requireTransaction(session);

  validateId(orderId, "order ID");

  const expiry =
    validateReservationExpiry(
      reservationExpiresAt
    );

  const redemption =
    await repository.findRedemptionByOrderId(
      orderId,
      session
    );

  if (!redemption) {
    return null;
  }

  if (
    redemption.status !== "reserved"
  ) {
    throw makeError(
      "Only active coupon reservations can be extended",
      409
    );
  }

  const updatedRedemption =
    await CouponRedemption.findOneAndUpdate(
      {
        _id: redemption._id,
        status: "reserved"
      },
      {
        $max: {
          reservationExpiresAt: expiry
        }
      },
      {
        session,
        returnDocument: "after"
      }
    );

  if (!updatedRedemption) {
    throw makeError(
      "Coupon reservation could not be extended",
      409
    );
  }

  return updatedRedemption;
}

async function getCouponRedemption(
  orderId,
  session = null
) {
  validateId(orderId, "order ID");

  return repository.findRedemptionByOrderId(
    orderId,
    session
  );
}

module.exports = {
  requireTransaction,
  validateReservationExpiry,
  buildReservationFilter,
  buildCouponSnapshot,
  reserveCouponForOrder,
  confirmCouponRedemption,
  releaseCouponReservation,
  extendCouponReservation,
  getCouponRedemption
};