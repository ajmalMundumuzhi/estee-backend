const shippingService = require("../shipping/shipping.service");
const CurrencyRate = require("../../models/CurrencyRate");

const TTL = 24 * 60 * 60 * 1000;
const MAX_AGE = 48 * 60 * 60 * 1000;
const inflight = new Map();

async function automaticRate(base, quote, force = false) {
  const key = `auto:${base}:${quote}`;

  if (inflight.has(key)) {
    return inflight.get(key);
  }

  const task = (async () => {
    const cached = await CurrencyRate.findOne({ key }).lean();

    const age =
      Date.now() -
      new Date(cached?.fetchedAt || 0).getTime();

    const valid = Number(cached?.rates?.[quote]) > 0;

    if (!force && valid && age < TTL) {
      return {
        ...cached,
        isStale: false
      };
    }

    try {
      const url = new URL(
        "https://open.er-api.com/v6/latest/" + base
      );

      const response = await fetch(url, {
        signal: AbortSignal.timeout(10000)
      });

      if (!response.ok) {
        throw new Error("Rate provider unavailable");
      }

      const data = await response.json();
      const rate = Number(data.rates?.[quote]);

      if (
        data.result !== "success" ||
        data.base_code !== base ||
        !Number.isFinite(rate) ||
        rate <= 0
      ) {
        throw new Error("Invalid rate");
      }

      const date = new Date(
        data.time_last_update_unix * 1000
      );

      if (!Number.isFinite(date.getTime())) {
        throw new Error("Invalid rate date");
      }

      const saved = await CurrencyRate.findOneAndUpdate(
        { key },
        {
          $set: {
            baseCurrency: base,
            rates: {
              [quote]: rate
            },
            rateDate: date.toISOString().slice(0, 10),
            fetchedAt: new Date(),
            provider: "ExchangeRate-API"
          }
        },
        {
          upsert: true,
          new: true,
          setDefaultsOnInsert: true
        }
      ).lean();

      return {
        ...saved,
        isStale: false
      };
    } catch (error) {
      if (valid && age <= MAX_AGE) {
        return {
          ...cached,
          isStale: true
        };
      }

      return null;
    }
  })();

  inflight.set(key, task);

  try {
    return await task;
  } finally {
    inflight.delete(key);
  }
}

function createError(message, statusCode = 400) {
  return Object.assign(new Error(message), {
    statusCode
  });
}

function normalizeCurrency(currency) {
  const normalized = String(currency || "")
    .trim()
    .toUpperCase();

  if (!/^[A-Z]{3}$/.test(normalized)) {
    throw createError("Invalid currency code");
  }

  return normalized;
}

async function getRates(force = false) {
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

  const automatic = new Set();

  let isStale = false;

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
      automatic.add(currency);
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

  const autoCurrencies = [...automatic].filter(
    currency => rates[currency] === undefined
  );

  await Promise.all(
    autoCurrencies.map(async currency => {
      const data = await automaticRate(
        baseCurrency,
        currency,
        force
      );

      if (!data) return;

      rates[currency] = Number(
        data.rates[currency]
      );

      isStale ||= data.isStale;

      latestUpdate = Math.max(
        latestUpdate,
        new Date(data.fetchedAt).getTime()
      );
    })
  );

  const fetchedAt = new Date(
    Number.isFinite(latestUpdate)
      ? latestUpdate
      : Date.now()
  ).toISOString();

  return {
    baseCurrency,
    rates,
    rateDate: fetchedAt.slice(0, 10),
    fetchedAt,
    isStale,
    source: autoCurrencies.length
      ? "mixed"
      : "manual"
  };
}

async function getSupportedCurrencies() {
  const data = await getRates();

  return Object.keys(data.rates);
}

async function validateCurrency(currency) {
  const data = await getRates();

  const selectedCurrency = normalizeCurrency(
    currency || data.baseCurrency
  );

  const rate = Number(
    data.rates[selectedCurrency]
  );

  if (!Number.isFinite(rate) || rate <= 0) {
    throw createError(
      `Exchange rate unavailable for ${selectedCurrency}`,
      503
    );
  }

  return selectedCurrency;
}

async function getCurrencyRates(currency) {
  const data = await getRates();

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
    ...data,
    selectedCurrency,
    exchangeRate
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

  const selectedCurrency = normalizeCurrency(
    currency || baseCurrency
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
    baseAmount: amount,
    baseCurrency,
    convertedAmount: Number(
      (amount * exchangeRate).toFixed(2)
    ),
    currency: selectedCurrency,
    exchangeRate,
    rateDate: data.rateDate,
    fetchedAt: data.fetchedAt,
    isStale: data.isStale
  };
}

async function refreshCurrencyRates() {
  return getRates(true);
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