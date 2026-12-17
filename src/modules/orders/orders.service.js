const mongoose = require("mongoose");
const crypto = require("crypto");

const Order = require("../../models/Order");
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
  reserveMarketStock,
  restoreMarketStock
} = require("../../utils/market-stock");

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

const {
  assertRazorpayAvailable
} = require("../payment-transaction/razorpay.client");

const {
  toRazorpayMinorUnits
} = require("../../utils/razorpay-money");

function createError(message, statusCode = 400) {
  return Object.assign(new Error(message), {
    statusCode
  });
}

function createOrderNumber() {
  return `EST-${Date.now()}-${crypto
    .randomBytes(4)
    .toString("hex")
    .toUpperCase()}`;
}

async function releaseOrderStock(order, session) {
  if (!order.stockReserved) {
    return;
  }

  const countryCode = String(
    order.countryCode || ""
  ).trim().toUpperCase();

  const currency = normalizeCurrency(
    order.currency
  );

  if (!/^[A-Z]{2}$/.test(countryCode)) {
    throw createError(
      "Original inventory country is missing. Manual stock review is required.",
      409
    );
  }

  await restoreMarketStock(
    order.items,
    countryCode,
    currency,
    session
  );

  order.stockReserved = false;
  order.stockReservationExpiresAt = null;
}

function calculateOrderTotals(
  orderItems,
  shippingRate,
  exchangeRate,
  currency
) {
  const selectedCurrency =
    normalizeCurrency(currency);

  const rate = Number(exchangeRate);

  if (
    !Number.isFinite(rate) ||
    rate <= 0
  ) {
    throw createError(
      "Invalid exchange rate",
      503
    );
  }

  const subtotalAUD = sumMoney(
    orderItems.map(item => {
      if (
        item.subtotalAUD !== undefined &&
        item.subtotalAUD !== null
      ) {
        return roundMoney(
          item.subtotalAUD,
          BASE_CURRENCY
        );
      }

      return roundMoney(
        Number(item.subtotal) / rate,
        BASE_CURRENCY
      );
    }),
    BASE_CURRENCY
  );

  const shippingChargeAUD = roundMoney(
    shippingRate,
    BASE_CURRENCY
  );

  const subtotal = sumMoney(
    orderItems.map(item => item.subtotal),
    selectedCurrency
  );

  const shippingCharge = convertMoney(
    shippingChargeAUD,
    rate,
    selectedCurrency
  );

  return {
    subtotalAUD,
    shippingChargeAUD,

    totalAmountAUD: sumMoney(
      [
        subtotalAUD,
        shippingChargeAUD
      ],
      BASE_CURRENCY
    ),

    subtotal,
    shippingCharge,

    totalAmount: sumMoney(
      [
        subtotal,
        shippingCharge
      ],
      selectedCurrency
    )
  };
}

function buildDiscountFields(
  pricing,
  reservation
) {
  const discount =
    reservation?.calculation;

  return {
    coupon:
      reservation?.couponSnapshot || null,

    couponRedemptionId:
      reservation?.redemption?._id || null,

    subtotalAUD:
      pricing.subtotalAUD,

    subtotal:
      pricing.subtotal,

    shippingChargeAUD:
      pricing.shippingChargeAUD,

    shippingCharge:
      pricing.shippingCharge,

    originalTotalAmountAUD:
      pricing.totalAmountAUD,

    originalTotalAmount:
      pricing.totalAmount,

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

  const paymentMethod =
    data.paymentMethod || "stripe";

  if (
    !["stripe", "razorpay"].includes(paymentMethod)
  ) {
    throw createError(
      "Unsupported payment method"
    );
  }

  const requestedCountryCode = String(
    data.countryCode || ""
  ).trim().toUpperCase();

  if (!/^[A-Z]{2}$/.test(requestedCountryCode)) {
    throw createError(
      "A valid selected country code is required"
    );
  }

  const session =
    await mongoose.startSession();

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

        countryCode:
          requestedCountryCode,

        city: address.city,

        currency,

        session
      });

      const countryCode = String(
        pricing.countryCode || ""
      ).trim().toUpperCase();

      if (
        countryCode !== requestedCountryCode ||
        pricing.currency !== currency
      ) {
        throw createError(
          "Selected market does not match the delivery country",
          409
        );
      }

      if (
        pricing.items.some(item =>
          item.countryCode !== countryCode ||
          item.currency !== currency
        )
      ) {
        throw createError(
          "Mixed inventory markets are not allowed",
          409
        );
      }

      if (paymentMethod === "razorpay") {
        assertRazorpayAvailable(
          countryCode,
          currency
        );
      }

      const orderId =
        new mongoose.Types.ObjectId();

      const reservationExpiresAt = new Date(
        Date.now() + 30 * 60 * 1000
      );

      let reservation = null;

      if (data.couponCode) {
        reservation =
          await reserveCouponForOrder({
            code: data.couponCode,

            customerId,
            orderId,

            items: pricing.items,

            shippingChargeAUD:
              pricing.shippingChargeAUD,

            shippingCharge:
              pricing.shippingCharge,

            currency,

            exchangeRate:
              pricing.exchangeRate,

            reservationExpiresAt,

            session
          });

        if (reservation.coupon.firstOrderOnly) {
          const existingOrder =
            await Order.exists({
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

      if (
        !Number.isFinite(totals.totalAmount) ||
        totals.totalAmount <= 0
      ) {
        throw createError(
          "Zero-value or invalid checkout is not currently supported"
        );
      }

      if (paymentMethod === "razorpay") {
        toRazorpayMinorUnits(
          totals.totalAmount,
          currency
        );
      } else {
        toStripeMinorUnits(
          totals.totalAmount,
          currency
        );
      }

      await reserveMarketStock(
        pricing.items,
        countryCode,
        currency,
        session
      );

      const order = new Order({
        _id: orderId,

        orderNumber:
          createOrderNumber(),

        customerId,

        customerName:
          address.fullName,

        customerEmail:
          user.email,

        phone:
          address.phone,

        addressId:
          address._id,

        shippingAddress: {
          fullName:
            address.fullName,

          phone:
            address.phone,

          addressLine1:
            address.addressLine1,

          addressLine2:
            address.addressLine2 || "",

          city:
            address.city,

          state:
            address.state,

          postalCode:
            address.postalCode,

          country:
            pricing.country,

          countryCode
        },

        items: pricing.items.map(item => ({
          productId: item.productId,
          variantId: item.variantId,
          sizeOptionId: item.sizeOptionId,

          productName:
            item.productName,

          image:
            item.image || "",

          variantColor:
            item.variantColor,

          selectedSize:
            item.selectedSize,

          sku:
            item.sku || "",

          countryCode,

          currency,

          quantity:
            item.quantity,

          weightGrams:
            item.weightGrams,

          totalWeightGrams:
            item.totalWeightGrams,

          unitPriceAUD:
            item.unitPriceAUD,

          unitPrice:
            item.unitPrice,

          subtotalAUD:
            item.subtotalAUD,

          subtotal:
            item.subtotal
        })),

        country:
          pricing.country,

        countryCode,

        city:
          address.city,

        totalWeightGrams:
          pricing.totalWeightGrams,

        shippingSlab:
          pricing.shippingSlab,

        baseCurrency:
          BASE_CURRENCY,

        currency,

        exchangeRate:
          pricing.exchangeRate,

        exchangeRateDate:
          pricing.exchangeRateDate,

        exchangeRateFetchedAt:
          pricing.exchangeRateFetchedAt,

        ...totals,

        paymentMethod,

        paymentStatus:
          "pending",

        status:
          "pending",

        stockReserved:
          true,

        stockReservationExpiresAt:
          reservationExpiresAt
      });

      await order.save({
        session
      });

      createdOrder = order;
    });

    return createdOrder;
  } finally {
    await session.endSession();
  }
}

async function cancelOrder(id) {
  if (!mongoose.isValidObjectId(id)) {
    throw createError("Invalid order ID", 400);
  }

  const PaymentTransaction = require(
    "../../models/PaymentTransaction"
  );

  const session = await mongoose.startSession();

  try {
    await session.withTransaction(async () => {
      const order = await Order.findById(id)
        .session(session);

      if (!order) {
        throw createError("Order not found", 404);
      }

      if (order.status === "cancelled") {
        return;
      }

      const previousStatus = order.status;

      const transactions = await PaymentTransaction.find({
        orderId: order._id,
        transactionType: "payment"
      }).session(session);

      const now = new Date();

      for (const transaction of transactions) {
        const requiresRefund =
          transaction.status === "succeeded" ||
          transaction.status === "partially_refunded";

        transaction.cancellationRequestedAt = now;

        transaction.refundRequired = requiresRefund;

        transaction.reconciliationRequired =
          transaction.status !== "refunded";

        transaction.reconciliationReason =
          requiresRefund
            ? "cancelled_order_requires_refund"
            : "admin_cancelled_order_payment_review";

        transaction.metadata = {
          ...transaction.metadata,
          cancellationRequestedAt: now,
          previousOrderStatus: previousStatus,
          cancelledByAdmin: true
        };

        await transaction.save({ session });
      }

      const hasPaymentEvidence =
        transactions.length > 0 ||
        Boolean(order.paymentTransactionId) ||
        ["paid", "refunded", "partially_refunded"]
          .includes(order.paymentStatus);

      if (
        !hasPaymentEvidence &&
        order.paymentMethod === "cod" &&
        previousStatus === "pending"
      ) {
        await releaseCouponReservation(
          order._id,
          "Order cancelled by admin",
          session
        );

        await releaseOrderStock(order, session);

        order.paymentStatus = "failed";
      }

      order.status = "cancelled";

      await order.save({ session });
    });

    return getOrder(id);
  } finally {
    await session.endSession();
  }
}
async function updateOrder(id, data) {
  if (data.status === "cancelled") {
    return cancelOrder(id);
  }

  const session =
    await mongoose.startSession();

  let updatedOrder;

  try {
    await session.withTransaction(async () => {
      const order = await Order.findById(id)
        .session(session);

      if (!order) {
        throw createError(
          "Order not found",
          404
        );
      }

      if (
        ["delivered", "cancelled"]
          .includes(order.status)
      ) {
        throw createError(
          "This order can no longer be updated",
          409
        );
      }

      if (data.status === "cancelled") {
        if (
          [
            "paid",
            "refunded",
            "partially_refunded"
          ].includes(order.paymentStatus)
        ) {
          throw createError(
            "Paid orders require separate refund handling",
            409
          );
        }

        if (order.paymentTransactionId) {
          throw createError(
            "Resolve the associated payment checkout before cancelling this order",
            409
          );
        }

        await releaseCouponReservation(
          order._id,
          "Order cancelled by admin",
          session
        );

        await releaseOrderStock(
          order,
          session
        );

        order.paymentStatus = "failed";
      }

      if (
        [
          "confirmed",
          "processing",
          "shipped",
          "delivered"
        ].includes(data.status) &&
        ["stripe", "razorpay"].includes(
          order.paymentMethod
        ) &&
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

      await order.save({
        session
      });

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
  const order =
    await Order.findById(id);

  if (!order) {
    throw createError(
      "Order not found",
      404
    );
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

async function getCustomerOrder(
  id,
  customerId
) {
  const order = await Order.findOne({
    _id: id,
    customerId
  });

  if (!order) {
    throw createError(
      "Order not found",
      404
    );
  }

  return order;
}

module.exports = {
  cancelOrder,
  createOrder,
  updateOrder,
  listOrders,
  getOrder,
  listCustomerOrders,
  getCustomerOrder,
  calculateOrderTotals
};