const mongoose = require("mongoose");
const Order = require("../../models/Order");
const repository = require("./coupons.repository");

function makeError(message, statusCode = 400) {
  return Object.assign(new Error(message), {
    statusCode
  });
}

function validateCouponAvailability(
  coupon,
  now = new Date()
) {
  if (
    !coupon ||
    !coupon.isActive ||
    coupon.isDeleted
  ) {
    throw makeError("Invalid or inactive coupon");
  }

  if (
    coupon.startDate &&
    new Date(coupon.startDate) > now
  ) {
    throw makeError("This coupon is not yet available");
  }

  if (
    coupon.expiryDate &&
    new Date(coupon.expiryDate) <= now
  ) {
    throw makeError("This coupon has expired");
  }

  const usedCount = Number(
    coupon.usedCount ?? 0
  );

  const reservedCount = Number(
    coupon.reservedCount ?? 0
  );

  if (
    !Number.isSafeInteger(usedCount) ||
    !Number.isSafeInteger(reservedCount) ||
    usedCount < 0 ||
    reservedCount < 0
  ) {
    throw makeError(
      "Invalid coupon usage configuration",
      503
    );
  }

  if (
    coupon.usageLimit != null &&
    usedCount + reservedCount >= coupon.usageLimit
  ) {
    throw makeError(
      "This coupon has reached its usage limit"
    );
  }

  return true;
}

async function validateFirstOrder(
  customerId,
  session = null
) {
  const query = Order.exists({
    customerId,
    $or: [
      {
        paymentStatus: {
          $in: [
            "paid",
            "refunded",
            "partially_refunded"
          ]
        }
      },
      {
        paymentMethod: "cod",
        status: {
          $in: [
            "confirmed",
            "processing",
            "shipped",
            "delivered"
          ]
        }
      }
    ]
  });

  if (session) {
    query.session(session);
  }

  const existingOrder = await query;

  if (existingOrder) {
    throw makeError(
      "This coupon is available for first orders only"
    );
  }

  return true;
}

async function validateCustomerUsage(
  coupon,
  customerId,
  session = null
) {
  if (coupon.perCustomerLimit == null) {
    return true;
  }

  const usageCount =
    await repository.countCustomerCouponUsage(
      coupon._id,
      customerId,
      session
    );

  if (usageCount >= coupon.perCustomerLimit) {
    throw makeError(
      "You have reached the usage limit for this coupon"
    );
  }

  return true;
}

async function validateCouponEligibility({
  coupon,
  customerId = null,
  session = null,
  now = new Date()
}) {
  validateCouponAvailability(
    coupon,
    now
  );

  const requiresCustomer =
    coupon.firstOrderOnly ||
    coupon.perCustomerLimit != null;

  if (
    requiresCustomer &&
    !customerId
  ) {
    throw makeError(
      "Please sign in to use this coupon",
      401
    );
  }

  if (
    customerId &&
    !mongoose.isValidObjectId(customerId)
  ) {
    throw makeError(
      "Invalid customer ID"
    );
  }

  if (coupon.firstOrderOnly) {
    await validateFirstOrder(
      customerId,
      session
    );
  }

  if (
    customerId &&
    coupon.perCustomerLimit != null
  ) {
    await validateCustomerUsage(
      coupon,
      customerId,
      session
    );
  }

  return true;
}

module.exports = {
  validateCouponAvailability,
  validateFirstOrder,
  validateCustomerUsage,
  validateCouponEligibility
};