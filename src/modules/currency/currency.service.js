const shippingService = require("../shipping/shipping.service");

const {
  normalizeCurrency,
  convertMoney
} = require("../../utils/money");

function createError(message, statusCode = 400) {
  return Object.assign(new Error(message), {
    statusCode
  });
}

async function getRates() {
  const countries = await shippingService.listAll();

  const primary = countries.find(
    country => country.isPrimary
  );

  if (!primary) {
    throw createError(
      "Primary currency has not been configured",
      503
    );
  }

  const baseCurrency = normalizeCurrency(
    primary.currency
  );

  const rates = {
    [baseCurrency]: 1
  };

  let latestUpdate = new Date(
    primary.rateUpdatedAt ||
    primary.updatedAt ||
    primary.createdAt ||
    Date.now()
  ).getTime();

  if (!Number.isFinite(latestUpdate)) {
    latestUpdate = Date.now();
  }

  for (const country of countries) {
    if (country.isActive === false) {
      continue;
    }

    const currency = normalizeCurrency(
      country.currency
    );

    if (currency === baseCurrency) {
      continue;
    }

    const rate = Number(country.exchangeRate);

    if (!Number.isFinite(rate) || rate <= 0) {
      continue;
    }

    if (
      rates[currency] !== undefined &&
      rates[currency] !== rate
    ) {
      throw createError(
        `Conflicting exchange rates configured for ${currency}`,
        503
      );
    }

    rates[currency] = rate;

    const updatedAt = new Date(
      country.rateUpdatedAt ||
      country.updatedAt ||
      country.createdAt ||
      Date.now()
    ).getTime();

    if (Number.isFinite(updatedAt)) {
      latestUpdate = Math.max(
        latestUpdate,
        updatedAt
      );
    }
  }

  const fetchedAt = new Date(
    latestUpdate
  ).toISOString();

  return {
    baseCurrency,
    rates,
    rateDate: fetchedAt.slice(0, 10),
    fetchedAt,
    isStale: false,
    source: "manual"
  };
}

function resolveCurrency(data, currency) {
  const selectedCurrency = normalizeCurrency(
    currency || data.baseCurrency
  );

  const exchangeRate = Number(
    data.rates[selectedCurrency]
  );

  if (
    !Number.isFinite(exchangeRate) ||
    exchangeRate <= 0
  ) {
    throw createError(
      `Exchange rate unavailable for ${selectedCurrency}`,
      503
    );
  }

  return {
    selectedCurrency,
    exchangeRate
  };
}

async function getSupportedCurrencies() {
  const data = await getRates();

  return Object.keys(data.rates);
}

async function validateCurrency(currency) {
  const data = await getRates();

  return resolveCurrency(
    data,
    currency
  ).selectedCurrency;
}

async function getCurrencyRates(currency) {
  const data = await getRates();

  return {
    ...data,
    ...resolveCurrency(data, currency)
  };
}

async function convertAmount(
  amount,
  currency,
  rateSnapshot = null
) {
  if (
    !Number.isFinite(amount) ||
    amount < 0
  ) {
    throw createError("Invalid amount");
  }

  const data = rateSnapshot || await getRates();

  const baseCurrency = normalizeCurrency(
    data.baseCurrency
  );

  const {
    selectedCurrency,
    exchangeRate
  } = resolveCurrency(data, currency);

  return {
    baseAmount: amount,
    baseCurrency,

    convertedAmount: convertMoney(
      amount,
      exchangeRate,
      selectedCurrency
    ),

    currency: selectedCurrency,
    exchangeRate,
    rateDate: data.rateDate,
    fetchedAt: data.fetchedAt,
    isStale: data.isStale ?? false
  };
}

async function refreshCurrencyRates() {
  return getRates();
}

async function getBaseCurrency() {
  const data = await getRates();

  return data.baseCurrency;
}

module.exports = {
  getBaseCurrency,
  getSupportedCurrencies,
  validateCurrency,
  getRates,
  getCurrencyRates,
  convertAmount,
  refreshCurrencyRates
};