const mongoose = require("mongoose");
const repository = require("./shipping.repository");
const ProductVariant = require("../../models/ProductVariant");
const { BASE_CURRENCY } = require("../../utils/money");

function createError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function normalize(value) {
  return String(value || "").trim().toLowerCase();
}

function toRate(value) {
  const number = Number(value);

  return Number.isFinite(number) && number > 0 ? number : null;
}

function validateSlabs(slabs) {
  if (!Array.isArray(slabs) || slabs.length === 0) {
    throw createError("At least one weight slab is required");
  }

  const sorted = [...slabs].sort(
    (a, b) => Number(a.minWeightGrams) - Number(b.minWeightGrams)
  );

  for (let index = 0; index < sorted.length; index += 1) {
    const slab = sorted[index];
    const min = Number(slab.minWeightGrams);
    const max = Number(slab.maxWeightGrams);
    const rate = Number(slab.rate);

    if (
      !slab.label ||
      !Number.isFinite(min) ||
      !Number.isFinite(max) ||
      !Number.isFinite(rate) ||
      min < 0 ||
      max <= min ||
      rate < 0
    ) {
      throw createError("One or more weight slabs contain invalid values");
    }

    if (
      index > 0 &&
      min < Number(sorted[index - 1].maxWeightGrams)
    ) {
      throw createError("Weight slabs cannot overlap");
    }
  }

  return sorted;
}

/**
 * The primary country is the first one ever added.
 * Newly created primaries are flagged; for older data without the
 * flag, the oldest country is treated as primary.
 */
async function loadWithPrimary() {
  const countries = await repository.findAll();

  if (!countries.length) {
    return { countries, primary: null };
  }

  const flagged = countries.find(country => country.isPrimary);

  const primary =
    flagged ||
    [...countries].sort(
      (a, b) => new Date(a.createdAt) - new Date(b.createdAt)
    )[0];

  return { countries, primary };
}

function assertBaseCurrency(currency) {
  if (currency !== BASE_CURRENCY) {
    throw createError(
      `The primary currency must be ${BASE_CURRENCY}. ` +
      `The first country you add sets the store's primary currency, ` +
      `so add a country that uses ${BASE_CURRENCY} first.`
    );
  }
}

async function listAll() {
  const { countries, primary } = await loadWithPrimary();

  return countries.map(country => {
    const isPrimary =
      Boolean(primary) &&
      String(country._id) === String(primary._id);

    return {
      ...country.toObject(),
      isPrimary,
      exchangeRate: isPrimary ? 1 : toRate(country.exchangeRate),
      primaryCurrency: primary ? primary.currency : null
    };
  });
}

async function listActiveCountries() {
  return repository.findActiveCountries();
}

async function getById(id) {
  const country = await repository.findById(id);

  if (!country) {
    throw createError("Shipping country not found", 404);
  }

  return country;
}

async function createCountry(data) {
  const existing = await repository.findByCountryCode(data.countryCode);

  if (existing) {
    throw createError("A country with this country code already exists", 409);
  }

  const { countries, primary } = await loadWithPrimary();

  const currency = data.currency.toUpperCase();

  let isPrimary = false;
  let exchangeRate;

  if (!primary) {
    // First country: defines the primary currency
    assertBaseCurrency(currency);
    isPrimary = true;
    exchangeRate = 1;
  } else if (currency === primary.currency.toUpperCase()) {
    exchangeRate = 1;
  } else {
    exchangeRate = toRate(data.exchangeRate);

    if (exchangeRate === null) {
      // Reuse the rate of another country with the same currency
      const sameCurrency = countries.find(
        country =>
          country.currency === currency &&
          toRate(country.exchangeRate) !== null
      );

      if (sameCurrency) {
        exchangeRate = sameCurrency.exchangeRate;
      }
    }

    if (exchangeRate === null) {
      throw createError(
        `Enter the exchange rate: how many ${currency} equal 1 ${primary.currency}`
      );
    }
  }

  const weightSlabs = validateSlabs(data.weightSlabs);

  const cityNames = new Set();

  const cityOverrides = (data.cityOverrides || []).map(city => {
    const key = normalize(city.city);

    if (!key) {
      throw createError("City name is required");
    }

    if (cityNames.has(key)) {
      throw createError(`Duplicate city: ${city.city}`);
    }

    cityNames.add(key);

    return {
      city: city.city.trim(),
      weightSlabs: validateSlabs(city.weightSlabs),
      isActive: city.isActive !== false
    };
  });

  const created = await repository.create({
    ...data,
    country: data.country.trim(),
    countryCode: data.countryCode.toUpperCase(),
    currency,
    isPrimary,
    exchangeRate,
    rateUpdatedAt: new Date(),
    weightSlabs,
    cityOverrides
  });

  if (!isPrimary && currency !== primary.currency.toUpperCase()) {
    await repository.syncCurrencyRate(currency, exchangeRate, created._id);
  }

  return created;
}

async function updateCountry(id, data) {
  const country = await getById(id);
  const { countries, primary } = await loadWithPrimary();

  if (
    data.countryCode &&
    data.countryCode.toUpperCase() !== country.countryCode
  ) {
    const existing = await repository.findByCountryCode(data.countryCode);

    if (existing && String(existing._id) !== String(id)) {
      throw createError("Another country already uses this country code", 409);
    }
  }

  const updates = { ...data };
  const isPrimary = String(primary._id) === String(country._id);
  const nextCurrency = (updates.currency || country.currency).toUpperCase();

  if (updates.currency) {
    updates.currency = nextCurrency;
  }

  let syncRate = null;

  if (isPrimary) {
    if (nextCurrency !== country.currency.toUpperCase()) {
      if (countries.length > 1) {
        throw createError(
          "The primary currency cannot be changed while other countries exist"
        );
      }

      assertBaseCurrency(nextCurrency);
    }

    // Primary is always rate 1 and always flagged
    updates.isPrimary = true;
    updates.exchangeRate = 1;
  } else {
    delete updates.isPrimary;

    const needsRate =
      updates.exchangeRate !== undefined ||
      updates.currency !== undefined ||
      updates.isActive === true;

    if (needsRate) {
      let rate;

      if (nextCurrency === primary.currency.toUpperCase()) {
        rate = 1;
      } else {
        rate = toRate(updates.exchangeRate);

        if (rate === null && nextCurrency === country.currency.toUpperCase()) {
          rate = toRate(country.exchangeRate);
        }

        if (rate === null) {
          const sameCurrency = countries.find(
            item =>
              String(item._id) !== String(id) &&
              item.currency === nextCurrency &&
              toRate(item.exchangeRate) !== null
          );

          if (sameCurrency) {
            rate = sameCurrency.exchangeRate;
          }
        }

        if (rate === null) {
          throw createError(
            `Enter the exchange rate: how many ${nextCurrency} equal 1 ${primary.currency}`
          );
        }

        syncRate = rate;
      }

      const rateChanged =
        toRate(country.exchangeRate) !== rate ||
        nextCurrency !== country.currency.toUpperCase();

      updates.exchangeRate = rate;

      if (rateChanged) {
        updates.rateUpdatedAt = new Date();
      }
    }
  }

  if (updates.weightSlabs) {
    updates.weightSlabs = validateSlabs(updates.weightSlabs);
  }

  if (updates.cityOverrides) {
    const cityNames = new Set();

    updates.cityOverrides = updates.cityOverrides.map(city => {
      const key = normalize(city.city);

      if (!key || cityNames.has(key)) {
        throw createError("City names must be present and unique");
      }

      cityNames.add(key);

      return {
        ...(city._id ? { _id: city._id } : {}),
        city: city.city.trim(),
        weightSlabs: validateSlabs(city.weightSlabs),
        isActive: city.isActive !== false
      };
    });
  }

  const updated = await repository.update(id, updates);

  if (syncRate !== null) {
    await repository.syncCurrencyRate(nextCurrency, syncRate, id);
  }

  return updated;
}

async function deleteCountry(id) {
  const country = await getById(id);
  const { countries, primary } = await loadWithPrimary();

  if (
    countries.length > 1 &&
    String(primary._id) === String(country._id)
  ) {
    throw createError(
      "The primary country cannot be deleted while other countries exist. " +
      "Its currency is the base for every exchange rate."
    );
  }

  return repository.remove(country._id);
}

function findMatchingSlab(slabs, totalWeightGrams) {
  return slabs.find(slab => {
    const min = Number(slab.minWeightGrams);
    const max = Number(slab.maxWeightGrams);

    return totalWeightGrams > min && totalWeightGrams <= max;
  });
}

async function calculateCartWeight(items) {
  if (!Array.isArray(items) || items.length === 0) {
    throw createError("Cart items are required to calculate shipping");
  }

  const merged = new Map();

  for (const item of items) {
    const productId = String(item.productId || "");
    const variantId = String(item.variantId || "");
    const sizeOptionId = String(item.sizeOptionId || "");
    const quantity = Number(item.quantity);

    if (
      !mongoose.isValidObjectId(productId) ||
      !mongoose.isValidObjectId(variantId) ||
      !mongoose.isValidObjectId(sizeOptionId) ||
      !Number.isInteger(quantity) ||
      quantity < 1 ||
      quantity > 100
    ) {
      throw createError("Cart contains invalid product or quantity information");
    }

    const key = `${productId}:${variantId}:${sizeOptionId}`;
    const current = merged.get(key);

    if (current) {
      current.quantity += quantity;
    } else {
      merged.set(key, {
        productId,
        variantId,
        sizeOptionId,
        quantity
      });
    }
  }

  let totalWeightGrams = 0;

  for (const item of merged.values()) {
    if (item.quantity > 100) {
      throw createError("Maximum quantity per product size is 100");
    }

    const variant = await ProductVariant.findOne({
      _id: item.variantId,
      productId: item.productId,
      isActive: true
    }).select("sizes");

    if (!variant) {
      throw createError("A cart product variant is no longer available");
    }

    const size = variant.sizes.id(item.sizeOptionId);

    if (!size || !size.isActive) {
      throw createError("A selected product size is no longer available");
    }

    const weight = Number(size.weightGrams);

    if (!Number.isFinite(weight) || weight <= 0) {
      throw createError("A product is missing a valid weight");
    }

    totalWeightGrams += weight * item.quantity;
  }

  return {
    totalWeightGrams,
    items: [...merged.values()]
  };
}

async function getShippingQuote({ country, city, items }) {
  const countryConfig = await repository.findByCountry(country);

  if (!countryConfig) {
    throw createError("Shipping is not available for this country", 404);
  }

  const cart = await calculateCartWeight(items);

  const cityConfig = countryConfig.cityOverrides.find(
    entry =>
      entry.isActive &&
      normalize(entry.city) === normalize(city)
  );

  const selectedSlabs = cityConfig
    ? cityConfig.weightSlabs
    : countryConfig.weightSlabs;

  const matchedSlab = findMatchingSlab(
    selectedSlabs,
    cart.totalWeightGrams
  );

  if (!matchedSlab) {
    throw createError(
      `Shipping is not configured for a total weight of ${cart.totalWeightGrams}g`,
      422
    );
  }

  return {
    country: countryConfig.country,
    countryCode: countryConfig.countryCode,
    currency: countryConfig.currency,
    city: cityConfig?.city || null,
    rateType: cityConfig ? "city" : "country",
    totalWeightGrams: cart.totalWeightGrams,
    shippingSlab: {
      label: matchedSlab.label,
      minWeightGrams: matchedSlab.minWeightGrams,
      maxWeightGrams: matchedSlab.maxWeightGrams,
      rate: matchedSlab.rate
    },
    rate: Number(matchedSlab.rate)
  };
}

module.exports = {
  listAll,
  listActiveCountries,
  getById,
  createCountry,
  updateCountry,
  deleteCountry,
  calculateCartWeight,
  getShippingQuote
};