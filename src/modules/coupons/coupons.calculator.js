const {
  BASE_CURRENCY,
  normalizeCurrency,
  validateAmount,
  roundMoney,
  convertMoney,
  calculateItemSubtotal,
  sumMoney,
  subtractMoney
} = require("../../utils/money");

function makeError(message, statusCode = 400) {
  return Object.assign(new Error(message), {
    statusCode
  });
}

function normalizeIds(values = []) {
  return values.map(value => {
    return String(value?._id || value);
  });
}

function isEligibleItem(coupon, item) {
  const products = normalizeIds(
    coupon.applicableProducts || []
  );

  const categories = normalizeIds(
    coupon.applicableCategories || []
  );

  if (
    products.length === 0 &&
    categories.length === 0
  ) {
    return true;
  }

  const productId = String(
    item.productId?._id || item.productId
  );

  const itemCategories = normalizeIds([
    item.categoryId,
    item.subCategoryId,
    item.childCategoryId,
    ...(item.categoryIds || [])
  ].filter(Boolean));

  const matchesProduct =
    products.includes(productId);

  const matchesCategory =
    categories.some(categoryId =>
      itemCategories.includes(categoryId)
    );

  return matchesProduct || matchesCategory;
}

function getItemAmounts(item, currency) {
  const quantity = Number(item.quantity);

  if (
    !Number.isSafeInteger(quantity) ||
    quantity < 1
  ) {
    throw makeError("Invalid item quantity");
  }

  const subtotalAUD = calculateItemSubtotal(
    item.unitPriceAUD,
    quantity,
    BASE_CURRENCY
  );

  const subtotal = calculateItemSubtotal(
    item.unitPrice,
    quantity,
    currency
  );

  return {
    subtotalAUD,
    subtotal
  };
}

function calculateCouponDiscount({
  coupon,
  items,
  shippingChargeAUD = 0,
  shippingCharge,
  currency = BASE_CURRENCY,
  exchangeRate = 1
}) {
  if (!coupon) {
    throw makeError("Coupon is required");
  }

  if (!Array.isArray(items) || !items.length) {
    throw makeError("Your cart is empty");
  }

  const selectedCurrency =
    normalizeCurrency(currency);

  const rate = Number(exchangeRate);

  if (!Number.isFinite(rate) || rate <= 0) {
    throw makeError("Invalid exchange rate");
  }

  if (
    selectedCurrency === BASE_CURRENCY &&
    rate !== 1
  ) {
    throw makeError(
      "AUD exchange rate must be 1"
    );
  }

  const baseShipping = roundMoney(
    shippingChargeAUD,
    BASE_CURRENCY
  );

  const convertedShipping =
    shippingCharge === undefined
      ? convertMoney(
          baseShipping,
          rate,
          selectedCurrency
        )
      : roundMoney(
          shippingCharge,
          selectedCurrency
        );

  const itemAmounts = items.map(item => ({
    ...getItemAmounts(
      item,
      selectedCurrency
    ),
    eligible: isEligibleItem(
      coupon,
      item
    )
  }));

  const subtotalAUD = sumMoney(
    itemAmounts.map(
      item => item.subtotalAUD
    ),
    BASE_CURRENCY
  );

  const subtotal = sumMoney(
    itemAmounts.map(
      item => item.subtotal
    ),
    selectedCurrency
  );

  const eligibleItems = itemAmounts.filter(
    item => item.eligible
  );

  if (!eligibleItems.length) {
    throw makeError(
      "This coupon is not applicable to the products in your cart"
    );
  }

  const eligibleSubtotalAUD = sumMoney(
    eligibleItems.map(
      item => item.subtotalAUD
    ),
    BASE_CURRENCY
  );

  const eligibleSubtotal = sumMoney(
    eligibleItems.map(
      item => item.subtotal
    ),
    selectedCurrency
  );

  const minimumOrderAmountAUD = roundMoney(
    coupon.minimumOrderAmount ?? 0,
    BASE_CURRENCY
  );

  const minimumOrderAmount = convertMoney(
    minimumOrderAmountAUD,
    rate,
    selectedCurrency
  );

  if (subtotalAUD < minimumOrderAmountAUD) {
    throw makeError(
      `Minimum order amount is ${minimumOrderAmount.toFixed(
        require("../../utils/money")
          .getCurrencyDecimals(selectedCurrency)
      )} ${selectedCurrency}`
    );
  }

  const maximumDiscountAmountAUD =
    coupon.maximumDiscountAmount == null
      ? null
      : roundMoney(
          coupon.maximumDiscountAmount,
          BASE_CURRENCY
        );

  const maximumDiscountAmount =
    maximumDiscountAmountAUD === null
      ? null
      : convertMoney(
          maximumDiscountAmountAUD,
          rate,
          selectedCurrency
        );

  const discountValue = validateAmount(
    coupon.discountAmount
  );

  let discountAmountAUD = 0;
  let discountAmount = 0;
  let shippingDiscountAUD = 0;
  let shippingDiscount = 0;

  switch (coupon.discountType) {
    case "percent": {
      if (
        discountValue <= 0 ||
        discountValue > 100
      ) {
        throw makeError(
          "Invalid percentage discount"
        );
      }

      discountAmountAUD = roundMoney(
        eligibleSubtotalAUD *
          discountValue / 100,
        BASE_CURRENCY
      );

      discountAmount = roundMoney(
        eligibleSubtotal *
          discountValue / 100,
        selectedCurrency
      );

      break;
    }

    case "fixed": {
      if (discountValue <= 0) {
        throw makeError(
          "Invalid fixed discount"
        );
      }

      discountAmountAUD = roundMoney(
        discountValue,
        BASE_CURRENCY
      );

      discountAmount = convertMoney(
        discountAmountAUD,
        rate,
        selectedCurrency
      );

      break;
    }

    case "free_shipping": {
      if (discountValue !== 0) {
        throw makeError(
          "Invalid free shipping coupon"
        );
      }

      shippingDiscountAUD = baseShipping;
      shippingDiscount = convertedShipping;

      break;
    }

    default:
      throw makeError(
        "Unsupported coupon discount type"
      );
  }

  if (maximumDiscountAmountAUD !== null) {
    discountAmountAUD = Math.min(
      discountAmountAUD,
      maximumDiscountAmountAUD
    );

    shippingDiscountAUD = Math.min(
      shippingDiscountAUD,
      maximumDiscountAmountAUD
    );
  }

  if (maximumDiscountAmount !== null) {
    discountAmount = Math.min(
      discountAmount,
      maximumDiscountAmount
    );

    shippingDiscount = Math.min(
      shippingDiscount,
      maximumDiscountAmount
    );
  }

  discountAmountAUD = roundMoney(
    Math.min(
      discountAmountAUD,
      eligibleSubtotalAUD
    ),
    BASE_CURRENCY
  );

  discountAmount = roundMoney(
    Math.min(
      discountAmount,
      eligibleSubtotal
    ),
    selectedCurrency
  );

  shippingDiscountAUD = roundMoney(
    Math.min(
      shippingDiscountAUD,
      baseShipping
    ),
    BASE_CURRENCY
  );

  shippingDiscount = roundMoney(
    Math.min(
      shippingDiscount,
      convertedShipping
    ),
    selectedCurrency
  );

  const discountedSubtotalAUD = subtractMoney(
    subtotalAUD,
    discountAmountAUD,
    BASE_CURRENCY
  );

  const discountedSubtotal = subtractMoney(
    subtotal,
    discountAmount,
    selectedCurrency
  );

  const finalShippingChargeAUD = subtractMoney(
    baseShipping,
    shippingDiscountAUD,
    BASE_CURRENCY
  );

  const finalShippingCharge = subtractMoney(
    convertedShipping,
    shippingDiscount,
    selectedCurrency
  );

  const totalDiscountAUD = sumMoney(
    [
      discountAmountAUD,
      shippingDiscountAUD
    ],
    BASE_CURRENCY
  );

  const totalDiscount = sumMoney(
    [
      discountAmount,
      shippingDiscount
    ],
    selectedCurrency
  );

  const totalAmountAUD = sumMoney(
    [
      discountedSubtotalAUD,
      finalShippingChargeAUD
    ],
    BASE_CURRENCY
  );

  const totalAmount = sumMoney(
    [
      discountedSubtotal,
      finalShippingCharge
    ],
    selectedCurrency
  );

  return {
    couponId: coupon._id || null,
    couponCode: coupon.code,
    discountType: coupon.discountType,
    discountValue,

    baseCurrency: BASE_CURRENCY,
    currency: selectedCurrency,
    exchangeRate: rate,

    minimumOrderAmountAUD,
    minimumOrderAmount,

    maximumDiscountAmountAUD,
    maximumDiscountAmount,

    subtotalAUD,
    subtotal,

    eligibleSubtotalAUD,
    eligibleSubtotal,

    shippingChargeAUD: baseShipping,
    shippingCharge: convertedShipping,

    discountAmountAUD,
    discountAmount,

    shippingDiscountAUD,
    shippingDiscount,

    totalDiscountAUD,
    totalDiscount,

    discountedSubtotalAUD,
    discountedSubtotal,

    finalShippingChargeAUD,
    finalShippingCharge,

    totalAmountAUD,
    totalAmount
  };
}

module.exports = {
  isEligibleItem,
  calculateCouponDiscount
};