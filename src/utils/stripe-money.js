const {
  normalizeCurrency,
  toMinorUnits,
  fromMinorUnits
} = require("./money");

const STRIPE_TWO_DECIMAL_EXCEPTIONS = new Set([
  "ISK",
  "UGX"
]);

const STRIPE_THREE_DECIMAL_CURRENCIES = new Set([
  "BHD",
  "JOD",
  "KWD",
  "OMR",
  "TND"
]);

function createError(message, statusCode = 400) {
  return Object.assign(new Error(message), {
    statusCode
  });
}

function toStripeMinorUnits(amount, currency) {
  const code = normalizeCurrency(currency);
  const value = Number(amount);

  if (!Number.isFinite(value) || value <= 0) {
    throw createError("Invalid payment amount");
  }

  let minorUnits;

  if (STRIPE_TWO_DECIMAL_EXCEPTIONS.has(code)) {
    if (!Number.isInteger(value)) {
      throw createError(
        `${code} payments must use whole currency amounts`
      );
    }

    minorUnits = value * 100;
  } else {
    minorUnits = toMinorUnits(value, code);
  }

  if (
    STRIPE_THREE_DECIMAL_CURRENCIES.has(code) &&
    minorUnits % 10 !== 0
  ) {
    throw createError(
      `Invalid payment precision for ${code}`
    );
  }

  if (
    !Number.isSafeInteger(minorUnits) ||
    minorUnits <= 0
  ) {
    throw createError("Invalid Stripe payment amount");
  }

  return minorUnits;
}

function fromStripeMinorUnits(amount, currency) {
  const code = normalizeCurrency(currency);
  const value = Number(amount);

  if (!Number.isSafeInteger(value) || value < 0) {
    throw createError("Invalid Stripe minor unit amount");
  }

  if (STRIPE_TWO_DECIMAL_EXCEPTIONS.has(code)) {
    return value / 100;
  }

  return fromMinorUnits(value, code);
}

function validateStripePayment(
  expectedAmount,
  expectedCurrency,
  stripeAmount,
  stripeCurrency
) {
  const expectedCode = normalizeCurrency(
    expectedCurrency
  );

  const receivedCode = normalizeCurrency(
    stripeCurrency
  );

  if (expectedCode !== receivedCode) {
    throw createError(
      "Stripe payment currency does not match order currency"
    );
  }

  const expectedMinorUnits = toStripeMinorUnits(
    expectedAmount,
    expectedCode
  );

  if (Number(stripeAmount) !== expectedMinorUnits) {
    throw createError(
      "Stripe payment amount does not match order amount"
    );
  }

  return true;
}

module.exports = {
  toStripeMinorUnits,
  fromStripeMinorUnits,
  validateStripePayment
};