const ShippingRate = require("../models/ShippingRate");

function marketError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function normalizeCountryCode(value) {
  return String(value || "").trim().toUpperCase();
}

function normalizeCurrency(value) {
  return String(value || "").trim().toUpperCase();
}

async function getConfiguredMarkets(session = null) {
  const query = ShippingRate.find({
    isActive: true
  }).select(
    "country countryCode currency locale flag isPrimary"
  );

  if (session) {
    query.session(session);
  }

  return query.lean();
}

async function resolveMarket(
  countryCode,
  session = null
) {
  const code = normalizeCountryCode(countryCode);

  if (!/^[A-Z]{2}$/.test(code)) {
    throw marketError("A valid country code is required");
  }

  const query = ShippingRate.findOne({
    countryCode: code,
    isActive: true
  });

  if (session) {
    query.session(session);
  }

  const market = await query.lean();

  if (!market) {
    throw marketError(
      "The selected market is unavailable"
    );
  }

  return market;
}

async function validateMarketConfigurations(
  variants,
  session = null
) {
  const countries = await getConfiguredMarkets(session);

  const countryMap = new Map(
    countries.map(country => [
      normalizeCountryCode(country.countryCode),
      country
    ])
  );

  for (const variant of variants || []) {
    for (const size of variant.sizes || []) {
      const markets = size.markets || [];
      const seen = new Set();

      if (!markets.length) {
        throw marketError(
          `At least one market is required for ${variant.color} / ${size.size}`
        );
      }

      for (const market of markets) {
        const code = normalizeCountryCode(
          market.countryCode
        );

        const configuredCountry = countryMap.get(code);

        if (seen.has(code)) {
          throw marketError(
            `Duplicate market ${code} for ${size.size}`
          );
        }

        seen.add(code);

        if (!configuredCountry) {
          throw marketError(
            `Market ${code} is not configured or active`
          );
        }

        if (
          normalizeCurrency(market.currency) !==
          normalizeCurrency(configuredCountry.currency)
        ) {
          throw marketError(
            `Invalid currency for ${configuredCountry.country}`
          );
        }

        if (
          typeof market.price !== "number" ||
          !Number.isFinite(market.price) ||
          market.price < 0
        ) {
          throw marketError(
            `A valid manual price is required for ${code}`
          );
        }

        if (
          !Number.isSafeInteger(market.stock) ||
          market.stock < 0
        ) {
          throw marketError(
            `Invalid stock quantity for ${code}`
          );
        }

        if (
          market.compareAtPrice != null &&
          (
            !Number.isFinite(market.compareAtPrice) ||
            market.compareAtPrice < market.price
          )
        ) {
          throw marketError(
            `Invalid compare-at price for ${code}`
          );
        }
      }
    }
  }

  return true;
}

function getSizeMarket(size, countryCode) {
  const code = normalizeCountryCode(countryCode);

  return (size?.markets || []).find(
    market =>
      normalizeCountryCode(market.countryCode) === code
  ) || null;
}

function getMarketAvailability(size, countryCode) {
  const market = getSizeMarket(size, countryCode);

  if (
    !size ||
    size.isActive === false ||
    !market ||
    market.isActive === false
  ) {
    return {
      countryCode: normalizeCountryCode(countryCode),
      currency: market?.currency || null,
      price: null,
      compareAtPrice: null,
      stock: 0,
      isAvailable: false,
      isSoldOut: false
    };
  }

  return {
    countryCode: market.countryCode,
    currency: market.currency,
    price: market.price,
    compareAtPrice: market.compareAtPrice ?? null,
    stock: market.stock,
    isAvailable: true,
    isSoldOut: market.stock <= 0
  };
}

function getTotalStock(size) {
  return (size?.markets || []).reduce(
    (total, market) =>
      total + Number(market.stock || 0),
    0
  );
}

function assertDeliveryMarket(market, address) {
  const deliveryCountry = String(
    address?.country || ""
  ).trim().toLowerCase();

  const marketCountry = String(
    market?.country || ""
  ).trim().toLowerCase();

  const marketCode = String(
    market?.countryCode || ""
  ).trim().toLowerCase();

  if (
    !deliveryCountry ||
    (
      deliveryCountry !== marketCountry &&
      deliveryCountry !== marketCode
    )
  ) {
    throw marketError(
      "Delivery country must match the selected shopping country"
    );
  }

  return true;
}

module.exports = {
  normalizeCountryCode,
  normalizeCurrency,
  getConfiguredMarkets,
  resolveMarket,
  validateMarketConfigurations,
  getSizeMarket,
  getMarketAvailability,
  getTotalStock,
  assertDeliveryMarket
};