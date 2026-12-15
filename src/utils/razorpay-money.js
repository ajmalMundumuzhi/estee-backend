function normalizeRazorpayCurrency(currency) {
  const normalized = String(
    currency || ""
  ).trim().toUpperCase();

  if (normalized !== "INR") {
    throw new Error(
      "Razorpay currently supports INR orders only"
    );
  }

  return normalized;
}

function toRazorpayMinorUnits(
  amount,
  currency = "INR"
) {
  normalizeRazorpayCurrency(currency);

  if (
    typeof amount !== "number" ||
    !Number.isFinite(amount) ||
    amount <= 0
  ) {
    throw new Error(
      "Invalid Razorpay payment amount"
    );
  }

  const scaled = amount * 100;
  const minorUnits = Math.round(scaled);

  if (
    Math.abs(scaled - minorUnits) > 0.000001
  ) {
    throw new Error(
      "INR amount cannot contain more than two decimal places"
    );
  }

  if (
    !Number.isSafeInteger(minorUnits) ||
    minorUnits <= 0
  ) {
    throw new Error(
      "Invalid Razorpay amount in paise"
    );
  }

  return minorUnits;
}

function fromRazorpayMinorUnits(
  amount,
  currency = "INR"
) {
  normalizeRazorpayCurrency(currency);

  if (
    !Number.isSafeInteger(amount) ||
    amount < 0
  ) {
    throw new Error(
      "Invalid Razorpay minor-unit amount"
    );
  }

  return amount / 100;
}

function validateRazorpayPayment(
  expectedAmount,
  expectedCurrency,
  receivedAmount,
  receivedCurrency
) {
  const currency =
    normalizeRazorpayCurrency(expectedCurrency);

  const actualCurrency =
    normalizeRazorpayCurrency(receivedCurrency);

  if (currency !== actualCurrency) {
    throw new Error(
      "Razorpay payment currency does not match the order"
    );
  }

  const expectedMinorUnits =
    toRazorpayMinorUnits(
      expectedAmount,
      currency
    );

  if (
    !Number.isSafeInteger(receivedAmount) ||
    receivedAmount !== expectedMinorUnits
  ) {
    throw new Error(
      "Razorpay payment amount does not match the order"
    );
  }

  return true;
}

module.exports = {
  normalizeRazorpayCurrency,
  toRazorpayMinorUnits,
  fromRazorpayMinorUnits,
  validateRazorpayPayment
};