const repository = require("./currency.repository");

const BASE_CURRENCY = "AUD";
const API_URL = "https://api.frankfurter.dev/v2/rates";
const REFRESH_INTERVAL = 24 * 60 * 60 * 1000;
const MAX_CACHE_AGE = 48 * 60 * 60 * 1000;

const refreshPromises = new Map();

function createError(message, statusCode = 400) {
  return Object.assign(new Error(message), {
    statusCode
  });
}

function normalizeCurrency(currency) {
  const normalized = String(currency || BASE_CURRENCY)
    .trim()
    .toUpperCase();

  if (!/^[A-Z]{3}$/.test(normalized)) {
    throw createError("Invalid currency code");
  }

  return normalized;
}

async function getSupportedCurrencies() {
  return repository.findConfiguredCurrencies();
}

async function validateCurrency(currency) {
  const normalized = normalizeCurrency(currency);
  const currencies = await getSupportedCurrencies();

  if (!currencies.includes(normalized)) {
    throw createError("Unsupported currency");
  }

  return normalized;
}

function hasRate(data, currency) {
  const rate = Number(data?.rates?.[currency]);

  return Number.isFinite(rate) && rate > 0;
}

function hasRequiredRates(data, currencies) {
  return currencies.every(currency =>
    hasRate(data, currency)
  );
}

function isCacheFresh(data) {
  if (!data?.fetchedAt) return false;

  return (
    Date.now() - new Date(data.fetchedAt).getTime()
    < REFRESH_INTERVAL
  );
}

function isCacheUsable(data) {
  if (!data?.fetchedAt) return false;

  return (
    Date.now() - new Date(data.fetchedAt).getTime()
    <= MAX_CACHE_AGE
  );
}

function normalizeRates(response, currencies) {
  const rates = {
    [BASE_CURRENCY]: 1
  };

  if (Array.isArray(response)) {
    for (const item of response) {
      const rate = Number(item.rate);

      if (
        item.base === BASE_CURRENCY &&
        currencies.includes(item.quote) &&
        Number.isFinite(rate) &&
        rate > 0
      ) {
        rates[item.quote] = rate;
      }
    }
  } else if (response?.rates) {
    for (const currency of currencies) {
      const rate = Number(response.rates[currency]);

      if (Number.isFinite(rate) && rate > 0) {
        rates[currency] = rate;
      }
    }
  }

  const rateDate = Array.isArray(response)
    ? response[0]?.date
    : response?.date;

  if (!rateDate) {
    throw createError(
      "Invalid exchange rate date",
      502
    );
  }

  return {
    rates,
    rateDate
  };
}

async function fetchLatestRates(currencies) {
  const quoteCurrencies = currencies.filter(
    currency => currency !== BASE_CURRENCY
  );

  if (!quoteCurrencies.length) {
    return {
      rates: {
        [BASE_CURRENCY]: 1
      },
      rateDate: new Date().toISOString().slice(0, 10)
    };
  }

  const url = new URL(API_URL);

  url.searchParams.set("base", BASE_CURRENCY);
  url.searchParams.set(
    "quotes",
    quoteCurrencies.join(",")
  );

  const response = await fetch(url, {
    signal: AbortSignal.timeout(15000)
  });

  if (!response.ok) {
    throw createError(
      `Currency provider returned ${response.status}`,
      502
    );
  }

  const data = await response.json();

  return normalizeRates(data, currencies);
}

async function refreshRates(currencies = null) {
  const supportedCurrencies =
    currencies || await getSupportedCurrencies();

  const key = [...supportedCurrencies]
    .sort()
    .join(",");

  if (refreshPromises.has(key)) {
    return refreshPromises.get(key);
  }

  const promise = (async () => {
    const latest = await fetchLatestRates(
      supportedCurrencies
    );

    if (
      !hasRequiredRates(
        latest,
        supportedCurrencies
      )
    ) {
      const missing = supportedCurrencies.filter(
        currency => !hasRate(latest, currency)
      );

      throw createError(
        `Exchange rates unavailable for: ${missing.join(", ")}`,
        502
      );
    }

    return repository.saveRates(latest);
  })();

  refreshPromises.set(key, promise);

  try {
    return await promise;
  } finally {
    refreshPromises.delete(key);
  }
}

async function getRates(forceRefresh = false) {
  const currencies = await getSupportedCurrencies();
  const cached = await repository.findRates();

  if (
    !forceRefresh &&
    isCacheFresh(cached) &&
    hasRequiredRates(cached, currencies)
  ) {
    return {
      ...cached,
      isStale: false
    };
  }

  try {
    const updated = await refreshRates(currencies);

    return {
      ...updated,
      isStale: false
    };
  } catch (error) {
    if (
      isCacheUsable(cached) &&
      hasRequiredRates(cached, currencies)
    ) {
      return {
        ...cached,
        isStale: true
      };
    }

    throw createError(
      "Exchange rates are unavailable. Please try again later.",
      503
    );
  }
}

async function getCurrencyRates(currency) {
  const selectedCurrency =
    await validateCurrency(currency);

  const data = await getRates();

  const exchangeRate = Number(
    data.rates[selectedCurrency]
  );

  if (
    !Number.isFinite(exchangeRate) ||
    exchangeRate <= 0
  ) {
    throw createError(
      "Exchange rate unavailable",
      503
    );
  }

  return {
    baseCurrency: BASE_CURRENCY,
    selectedCurrency,
    exchangeRate,
    rates: data.rates,
    rateDate: data.rateDate,
    fetchedAt: data.fetchedAt,
    isStale: data.isStale || false
  };
}

async function convertAmount(
  amount,
  currency,
  rateSnapshot = null
) {
  const selectedCurrency =
    await validateCurrency(currency);

  if (!Number.isFinite(amount) || amount < 0) {
    throw createError("Invalid amount");
  }

  const rates = rateSnapshot || await getRates();

  const exchangeRate = Number(
    rates.rates[selectedCurrency]
  );

  if (
    !Number.isFinite(exchangeRate) ||
    exchangeRate <= 0
  ) {
    throw createError(
      "Exchange rate unavailable",
      503
    );
  }

  return {
    baseAmount: amount,
    baseCurrency: BASE_CURRENCY,
    convertedAmount: Number(
      (amount * exchangeRate).toFixed(2)
    ),
    currency: selectedCurrency,
    exchangeRate,
    rateDate: rates.rateDate,
    fetchedAt: rates.fetchedAt,
    isStale: rates.isStale || false
  };
}

async function refreshCurrencyRates() {
  return refreshRates();
}

module.exports = {
  BASE_CURRENCY,
  getSupportedCurrencies,
  validateCurrency,
  getRates,
  getCurrencyRates,
  convertAmount,
  refreshCurrencyRates
};