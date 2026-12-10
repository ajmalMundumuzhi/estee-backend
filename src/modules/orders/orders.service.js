const mongoose = require("mongoose");
const crypto = require("crypto");

const Order = require("../../models/Order");
const ProductVariant = require("../../models/ProductVariant");
const Address = require("../../models/Address");
const User = require("../../models/User");

const {
  BASE_CURRENCY,
  normalizeCurrency,
  roundMoney,
  convertMoney,
  calculateItemSubtotal,
  sumMoney
} = require("../../utils/money");

const {
  buildCartPricing
} = require("../coupons/coupons.cart.service");

const {
  reserveCouponForOrder,
  releaseCouponReservation
} = require("../coupons/coupons.redemption.service");

const {
  toStripeMinorUnits
} = require("../../utils/stripe-money");

function createError(message, statusCode = 400) {
  return Object.assign(new Error(message), {
    statusCode
  });
}

function createOrderNumber() {
  return `ADY-${Date.now()}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
}

async function reserveVariantStock(item, session) {
  const result = await ProductVariant.updateOne(
    {
      _id: item.variantId,
      productId: item.productId,
      isActive: true,
      sizes: {
        $elemMatch: {
          _id: item.sizeOptionId,
          isActive: true,
          stock: {
            $gte: item.quantity
          }
        }
      }
    },
    {
      $inc: {
        "sizes.$.stock": -item.quantity
      }
    },
    { session }
  );

  if (result.modifiedCount !== 1) {
    throw createError(
      "A selected product has insufficient stock",
      409
    );
  }
}

async function releaseOrderStock(order, session) {
  if (!order.stockReserved) return;

  for (const item of order.items) {
    const result = await ProductVariant.updateOne(
      {
        _id: item.variantId,
        productId: item.productId,
        "sizes._id": item.sizeOptionId
      },
      {
        $inc: {
          "sizes.$.stock": item.quantity
        }
      },
      { session }
    );

    if (result.matchedCount !== 1) {
      throw createError(
        `Unable to restore stock for ${item.productName}`,
        409
      );
    }
  }

  order.stockReserved = false;
  order.stockReservationExpiresAt = null;
}

function calculateOrderTotals(
  orderItems,
  shippingRate,
  exchangeRate,
  currency
) {
  const subtotalAUD = sumMoney(
    orderItems.map(item =>
      calculateItemSubtotal(
        item.unitPriceAUD,
        item.quantity,
        BASE_CURRENCY
      )
    ),
    BASE_CURRENCY
  );

  const shippingChargeAUD = roundMoney(
    shippingRate,
    BASE_CURRENCY
  );

  const subtotal = sumMoney(
    orderItems.map(item => item.subtotal),
    currency
  );

  const shippingCharge = convertMoney(
    shippingChargeAUD,
    exchangeRate,
    currency
  );

  return {
    subtotalAUD,
    shippingChargeAUD,
    totalAmountAUD: sumMoney(
      [subtotalAUD, shippingChargeAUD],
      BASE_CURRENCY
    ),
    subtotal,
    shippingCharge,
    totalAmount: sumMoney(
      [subtotal, shippingCharge],
      currency
    )
  };
}

function buildDiscountFields(pricing, reservation) {
  const discount = reservation?.calculation;

  return {
    coupon: reservation?.couponSnapshot || null,

    couponRedemptionId:
      reservation?.redemption?._id || null,

    subtotalAUD: pricing.subtotalAUD,
    subtotal: pricing.subtotal,

    shippingChargeAUD: pricing.shippingChargeAUD,
    shippingCharge: pricing.shippingCharge,

    originalTotalAmountAUD: pricing.totalAmountAUD,
    originalTotalAmount: pricing.totalAmount,

    discountAmountAUD:
      discount?.discountAmountAUD ?? 0,

    discountAmount:
      discount?.discountAmount ?? 0,

    shippingDiscountAUD:
      discount?.shippingDiscountAUD ?? 0,

    shippingDiscount:
      discount?.shippingDiscount ?? 0,

    totalDiscountAUD:
      discount?.totalDiscountAUD ?? 0,

    totalDiscount:
      discount?.totalDiscount ?? 0,

    discountedSubtotalAUD:
      discount?.discountedSubtotalAUD ??
      pricing.subtotalAUD,

    discountedSubtotal:
      discount?.discountedSubtotal ??
      pricing.subtotal,

    finalShippingChargeAUD:
      discount?.finalShippingChargeAUD ??
      pricing.shippingChargeAUD,

    finalShippingCharge:
      discount?.finalShippingCharge ??
      pricing.shippingCharge,

    totalAmountAUD:
      discount?.totalAmountAUD ??
      pricing.totalAmountAUD,

    totalAmount:
      discount?.totalAmount ??
      pricing.totalAmount
  };
}

async function createOrder(data) {
  if (!data.customerId) {
    throw createError(
      "Customer authentication is required",
      401
    );
  }

  const session = await mongoose.startSession();

  let createdOrder;

  try {
    await session.withTransaction(async () => {
      const customerId = data.customerId;

      const currency = normalizeCurrency(
        data.currency
      );

      const user = await User.findOneAndUpdate(
        {
          _id: customerId,
          isActive: true
        },
        {
          $currentDate: {
            updatedAt: true
          }
        },
        {
          session,
          returnDocument: "after",
          timestamps: false
        }
      );

      if (!user || !user.email) {
        throw createError(
          "Customer account is unavailable",
          404
        );
      }

      const address = await Address.findOne({
        _id: data.addressId,
        userId: customerId
      }).session(session);

      if (!address) {
        throw createError(
          "Delivery address was not found",
          404
        );
      }

      const pricing = await buildCartPricing({
        items: data.items,
        country: address.country,
        city: address.city,
        currency,
        session
      });

      const orderId = new mongoose.Types.ObjectId();

      const reservationExpiresAt = new Date(
        Date.now() + 30 * 60 * 1000
      );

      let reservation = null;

      if (data.couponCode) {
        reservation = await reserveCouponForOrder({
          code: data.couponCode,
          customerId,
          orderId,
          items: pricing.items,
          shippingChargeAUD: pricing.shippingChargeAUD,
          shippingCharge: pricing.shippingCharge,
          currency,
          exchangeRate: pricing.exchangeRate,
          reservationExpiresAt,
          session
        });

        if (reservation.coupon.firstOrderOnly) {
          const existingOrder = await Order.exists({
            customerId,
            status: {
              $ne: "cancelled"
            },
            paymentStatus: "pending",
            "coupon.couponId": {
              $ne: null
            }
          }).session(session);

          if (existingOrder) {
            throw createError(
              "Complete or cancel your existing coupon order first",
              409
            );
          }
        }
      }

      const totals = buildDiscountFields(
        pricing,
        reservation
      );

      if (totals.totalAmount <= 0) {
        throw createError(
          "Zero-value checkout is not currently supported"
        );
      }

      toStripeMinorUnits(
        totals.totalAmount,
        currency
      );

      for (const item of pricing.items) {
        await reserveVariantStock(item, session);
      }

      const order = new Order({
        _id: orderId,
        orderNumber: createOrderNumber(),
        customerId,
        customerName: address.fullName,
        customerEmail: user.email,
        phone: address.phone,
        addressId: address._id,

        shippingAddress: {
          fullName: address.fullName,
          phone: address.phone,
          addressLine1: address.addressLine1,
          addressLine2: address.addressLine2 || "",
          city: address.city,
          state: address.state,
          postalCode: address.postalCode,
          country: pricing.country
        },

        items: pricing.items,
        country: pricing.country,
        city: address.city,
        totalWeightGrams: pricing.totalWeightGrams,
        shippingSlab: pricing.shippingSlab,
        baseCurrency: BASE_CURRENCY,
        currency,
        exchangeRate: pricing.exchangeRate,
        exchangeRateDate: pricing.exchangeRateDate,
        exchangeRateFetchedAt: pricing.exchangeRateFetchedAt,

        ...totals,

        paymentMethod: "stripe",
        paymentStatus: "pending",
        status: "pending",
        stockReserved: true,
        stockReservationExpiresAt: reservationExpiresAt
      });

      await order.save({ session });

      createdOrder = order;
    });

    return createdOrder;
  } finally {
    await session.endSession();
  }
}

async function updateOrder(id, data) {
  const session = await mongoose.startSession();

  let updatedOrder;

  try {
    await session.withTransaction(async () => {
      const order = await Order.findById(id)
        .session(session);

      if (!order) {
        throw createError("Order not found", 404);
      }

      if (
        ["delivered", "cancelled"].includes(order.status)
      ) {
        throw createError(
          "This order can no longer be updated",
          409
        );
      }

      if (data.status === "cancelled") {
        if (
          ["paid", "refunded", "partially_refunded"]
            .includes(order.paymentStatus)
        ) {
          throw createError(
            "Paid orders require separate refund handling",
            409
          );
        }

        if (order.paymentTransactionId) {
          throw createError(
            "Cancel the associated Stripe checkout before cancelling this order",
            409
          );
        }

        await releaseCouponReservation(
          order._id,
          "Order cancelled by admin",
          session
        );

        await releaseOrderStock(order, session);

        order.paymentStatus = "failed";
      }

      if (
        ["confirmed", "processing", "shipped", "delivered"]
          .includes(data.status) &&
        order.paymentMethod === "stripe" &&
        order.paymentStatus !== "paid"
      ) {
        throw createError(
          "Payment must be completed before processing the order",
          409
        );
      }

      if (
        data.status === "shipped" &&
        !data.trackingNumber &&
        !order.trackingNumber
      ) {
        throw createError(
          "A tracking number is required before shipping"
        );
      }

      for (const field of [
        "status",
        "trackingProvider",
        "trackingNumber",
        "trackingUrl"
      ]) {
        if (data[field] !== undefined) {
          order[field] = data[field];
        }
      }

      await order.save({ session });

      updatedOrder = order;
    });

    return updatedOrder;
  } finally {
    await session.endSession();
  }
}

async function listOrders() {
  return Order.find().sort({
    createdAt: -1
  });
}

async function getOrder(id) {
  const order = await Order.findById(id);

  if (!order) {
    throw createError("Order not found", 404);
  }

  return order;
}

async function listCustomerOrders(customerId) {
  return Order.find({
    customerId
  }).sort({
    createdAt: -1
  });
}

async function getCustomerOrder(id, customerId) {
  const order = await Order.findOne({
    _id: id,
    customerId
  });

  if (!order) {
    throw createError("Order not found", 404);
  }

  return order;
}

module.exports = {
  createOrder,
  updateOrder,
  listOrders,
  getOrder,
  listCustomerOrders,
  getCustomerOrder,
  calculateOrderTotals
};