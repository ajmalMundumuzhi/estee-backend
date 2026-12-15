const mongoose = require("mongoose");
const crypto = require("crypto");

const repository = require("./checkout.repository");

const {
  buildCartPricing
} = require("../coupons/coupons.cart.service");

const {
  resolveMarket,
  assertDeliveryMarket
} = require("../../utils/market");

const {
  BASE_CURRENCY,
  normalizeCurrency,
  roundMoney,
  convertMoney,
  sumMoney
} = require("../../utils/money");

const {
  isRazorpayAvailable
} = require("../payment-transaction/razorpay.client");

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

async function buildCheckout(
  userId,
  data,
  session = null
) {
  if (!userId) {
    throw createError(
      "Customer authentication is required",
      401
    );
  }

  const countryCode = String(
    data.countryCode || ""
  ).trim().toUpperCase();

  if (!/^[A-Z]{2}$/.test(countryCode)) {
    throw createError(
      "A valid shopping country is required"
    );
  }

  const market = await resolveMarket(
    countryCode,
    session
  );

  const currency = normalizeCurrency(
    data.currency
  );

  if (currency !== market.currency) {
    throw createError(
      "Selected currency does not match the shopping country"
    );
  }

  const user = await repository.findUser(
    userId,
    session
  );

  if (!user || !user.isActive || !user.email) {
    throw createError(
      "Customer account is unavailable",
      404
    );
  }

  const address = await repository.findAddress(
    data.addressId,
    userId,
    session
  );

  if (!address) {
    throw createError(
      "Delivery address was not found",
      404
    );
  }

  assertDeliveryMarket(
    market,
    address
  );

  const cart = await repository.findCart(
    userId,
    session
  );

  if (!cart || !cart.items?.length) {
    throw createError(
      "Your cart is empty"
    );
  }

  const items = cart.items.map(item => ({
    productId: item.productId,
    variantId: item.variantId,
    sizeOptionId: item.sizeOptionId,
    quantity: item.quantity
  }));

  const pricing = await buildCartPricing({
    items,
    country: address.country,
    countryCode,
    city: address.city,
    currency,
    session
  });

  if (
    pricing.countryCode !== countryCode ||
    pricing.currency !== currency
  ) {
    throw createError(
      "Checkout market does not match the selected country"
    );
  }

  for (const item of pricing.items) {
    if (
      item.countryCode !== countryCode ||
      item.currency !== currency
    ) {
      throw createError(
        "Cart contains an invalid inventory market"
      );
    }
  }

  const settings =
    await repository.findPaymentSettings();

  return {
    ...pricing,

    countryCode,

    user,
    address,

    rateData: {
      baseCurrency: pricing.baseCurrency,
      selectedCurrency: pricing.currency,
      exchangeRate: pricing.exchangeRate,
      rateDate: pricing.exchangeRateDate,
      fetchedAt: pricing.exchangeRateFetchedAt,
      isStale: pricing.isStale
    },

    paymentMethods: {
      stripe:
        process.env.STRIPE_ENABLED === "true",

      razorpay: isRazorpayAvailable(
        countryCode,
        currency
      ),

      cod:
        settings?.cod?.enabled === true
    }
  };
}

async function previewCheckout(userId, data) {
  const checkout = await buildCheckout(
    userId,
    data
  );

  const {
    user,
    ...preview
  } = checkout;

  return preview;
}

async function buildCheckoutForStripe(
  userId,
  data
) {
  const checkout = await buildCheckout(
    userId,
    data
  );

  if (process.env.STRIPE_ENABLED !== "true") {
    throw createError(
      "Stripe payments are currently unavailable",
      503
    );
  }

  if (
    !Number.isFinite(checkout.totalAmount) ||
    checkout.totalAmount <= 0
  ) {
    throw createError(
      "Invalid checkout amount"
    );
  }

  return checkout;
}

async function createCodOrder(userId, data) {
  if (data.paymentMethod !== "cod") {
    throw createError(
      "This endpoint only supports cash on delivery"
    );
  }

  const settings =
    await repository.findPaymentSettings();

  if (settings?.cod?.enabled !== true) {
    throw createError(
      "Cash on delivery is currently unavailable"
    );
  }

  const session = await mongoose.startSession();

  let createdOrder;

  try {
    await session.withTransaction(async () => {
      const checkout = await buildCheckout(
        userId,
        data,
        session
      );

      const minimumOrderAmount = Number(
        settings.cod.minimumOrderAmount ?? 0
      );

      const maximumOrderAmount = Number(
        settings.cod.maximumOrderAmount ?? 100000
      );

      if (
        checkout.totalAmountAUD <
        minimumOrderAmount
      ) {
        throw createError(
          "Order amount is below the minimum COD amount"
        );
      }

      if (
        checkout.totalAmountAUD >
        maximumOrderAmount
      ) {
        throw createError(
          "Order amount exceeds the maximum COD amount"
        );
      }

      const additionalChargeAUD = roundMoney(
        Number(
          settings.cod.additionalCharge ?? 0
        ),
        BASE_CURRENCY
      );

      const additionalCharge = convertMoney(
        additionalChargeAUD,
        checkout.exchangeRate,
        checkout.currency
      );

      const shippingChargeAUD = sumMoney(
        [
          checkout.shippingChargeAUD,
          additionalChargeAUD
        ],
        BASE_CURRENCY
      );

      const shippingCharge = sumMoney(
        [
          checkout.shippingCharge,
          additionalCharge
        ],
        checkout.currency
      );

      const totalAmountAUD = sumMoney(
        [
          checkout.subtotalAUD,
          shippingChargeAUD
        ],
        BASE_CURRENCY
      );

      const totalAmount = sumMoney(
        [
          checkout.subtotal,
          shippingCharge
        ],
        checkout.currency
      );

      if (
        !Number.isFinite(totalAmount) ||
        totalAmount <= 0
      ) {
        throw createError(
          "Invalid order amount"
        );
      }

      await repository.reserveStock(
        checkout.items,
        session
      );

      const orderData = {
        orderNumber: createOrderNumber(),

        items: checkout.items.map(item => ({
          productId: item.productId,
          variantId: item.variantId,
          sizeOptionId: item.sizeOptionId,

          productName: item.productName,
          image: item.image,
          variantColor: item.variantColor,
          selectedSize: item.selectedSize,
          sku: item.sku,

          countryCode: checkout.countryCode,
          currency: checkout.currency,

          quantity: item.quantity,
          weightGrams: item.weightGrams,
          totalWeightGrams: item.totalWeightGrams,

          unitPriceAUD: item.unitPriceAUD,
          unitPrice: item.unitPrice,

          subtotalAUD: item.subtotalAUD,
          subtotal: item.subtotal
        })),

        customerId: userId,

        customerName:
          checkout.address.fullName ||
          checkout.user.name,

        customerEmail:
          checkout.user.email,

        phone:
          checkout.address.phone ||
          checkout.user.phone ||
          "",

        addressId: checkout.address._id,

        shippingAddress: {
          fullName:
            checkout.address.fullName,

          phone:
            checkout.address.phone,

          addressLine1:
            checkout.address.addressLine1,

          addressLine2:
            checkout.address.addressLine2 || "",

          city:
            checkout.address.city,

          state:
            checkout.address.state,

          postalCode:
            checkout.address.postalCode,

          country:
            checkout.country,

          countryCode:
            checkout.countryCode
        },

        country: checkout.country,

        countryCode: checkout.countryCode,

        city: checkout.address.city,

        totalWeightGrams:
          checkout.totalWeightGrams,

        shippingSlab: {
          ...checkout.shippingSlab,
          additionalChargeAUD,
          additionalCharge
        },

        baseCurrency:
          checkout.baseCurrency,

        currency:
          checkout.currency,

        exchangeRate:
          checkout.exchangeRate,

        exchangeRateDate:
          checkout.exchangeRateDate,

        exchangeRateFetchedAt:
          checkout.exchangeRateFetchedAt,

        subtotalAUD:
          checkout.subtotalAUD,

        subtotal:
          checkout.subtotal,

        shippingChargeAUD,
        shippingCharge,

        coupon: null,
        couponRedemptionId: null,

        discountAmountAUD: 0,
        discountAmount: 0,

        shippingDiscountAUD: 0,
        shippingDiscount: 0,

        totalDiscountAUD: 0,
        totalDiscount: 0,

        discountedSubtotalAUD:
          checkout.subtotalAUD,

        discountedSubtotal:
          checkout.subtotal,

        finalShippingChargeAUD:
          shippingChargeAUD,

        finalShippingCharge:
          shippingCharge,

        originalTotalAmountAUD:
          totalAmountAUD,

        originalTotalAmount:
          totalAmount,

        totalAmountAUD,
        totalAmount,

        paymentMethod: "cod",
        paymentStatus: "pending",
        status: "confirmed",

        stockReserved: true,
        stockReservationExpiresAt: null
      };

      createdOrder = await repository.createOrder(
        orderData,
        session
      );

      await repository.clearCart(
        userId,
        session
      );
    });

    return createdOrder;
  } finally {
    await session.endSession();
  }
}

module.exports = {
  buildCheckout,
  previewCheckout,
  buildCheckoutForStripe,
  createCodOrder
};