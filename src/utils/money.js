const BASE_CURRENCY = "AUD";

const ZERO_DECIMAL_CURRENCIES = new Set([
  "BIF",
  "CLP",
  "DJF",
  "GNF",
  "JPY",
  "KMF",
  "KRW",
  "MGA",
  "PYG",
  "RWF",
  "UGX",
  "VND",
  "VUV",
  "XAF",
  "XOF",
  "XPF"
]);

const THREE_DECIMAL_CURRENCIES = new Set([
  "BHD",
  "JOD",
  "KWD",
  "OMR",
  "TND"
]);

function normalizeCurrency(currency = BASE_CURRENCY) {
  const value = String(currency).trim().toUpperCase();

  if (!/^[A-Z]{3}$/.test(value)) {
    throw new Error("Invalid currency code");
  }

  return value;
}

function getCurrencyDecimals(currency = BASE_CURRENCY) {
  const code = normalizeCurrency(currency);

  if (ZERO_DECIMAL_CURRENCIES.has(code)) {
    return 0;
  }

  if (THREE_DECIMAL_CURRENCIES.has(code)) {
    return 3;
  }

  return 2;
}

function validateAmount(amount) {
  const value = Number(amount);

  if (!Number.isFinite(value) || value < 0) {
    throw new Error("Invalid monetary amount");
  }

  return value;
}

function toMinorUnits(amount, currency = BASE_CURRENCY) {
  const value = validateAmount(amount);
  const factor = 10 ** getCurrencyDecimals(currency);
  const result = Math.round(
    (value + Number.EPSILON) * factor
  );

  if (!Number.isSafeInteger(result)) {
    throw new Error("Monetary amount exceeds supported range");
  }

  return result;
}

function fromMinorUnits(amount, currency = BASE_CURRENCY) {
  const value = validateAmount(amount);

  if (!Number.isSafeInteger(value)) {
    throw new Error("Invalid minor unit amount");
  }

  return value / 10 ** getCurrencyDecimals(currency);
}

function roundMoney(amount, currency = BASE_CURRENCY) {
  return fromMinorUnits(
    toMinorUnits(amount, currency),
    currency
  );
}

function convertMoney(
  amount,
  exchangeRate,
  currency = BASE_CURRENCY
) {
  const value = validateAmount(amount);
  const rate = Number(exchangeRate);

  if (!Number.isFinite(rate) || rate <= 0) {
    throw new Error("Invalid exchange rate");
  }

  return roundMoney(value * rate, currency);
}

function calculateItemSubtotal(
  unitPrice,
  quantity,
  currency = BASE_CURRENCY
) {
  const count = Number(quantity);

  if (!Number.isSafeInteger(count) || count < 1) {
    throw new Error("Invalid quantity");
  }

  return fromMinorUnits(
    toMinorUnits(unitPrice, currency) * count,
    currency
  );
}

function sumMoney(amounts, currency = BASE_CURRENCY) {
  const total = amounts.reduce(
    (sum, amount) => sum + toMinorUnits(amount, currency),
    0
  );

  return fromMinorUnits(total, currency);
}

function subtractMoney(
  amount,
  deduction,
  currency = BASE_CURRENCY
) {
  const total = toMinorUnits(amount, currency);
  const discount = toMinorUnits(deduction, currency);

  return fromMinorUnits(
    Math.max(0, total - discount),
    currency
  );
}

module.exports = {
  BASE_CURRENCY,
  normalizeCurrency,
  getCurrencyDecimals,
  validateAmount,
  toMinorUnits,
  fromMinorUnits,
  roundMoney,
  convertMoney,
  calculateItemSubtotal,
  sumMoney,
  subtractMoney
};