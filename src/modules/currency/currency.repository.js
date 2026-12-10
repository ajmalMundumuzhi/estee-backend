const CurrencyRate = require("../../models/CurrencyRate");
const ShippingRate = require("../../models/ShippingRate");

async function findRates() {
  return CurrencyRate.findOne({ key: "AUD" }).lean();
}

async function findConfiguredCurrencies() {
  const currencies = await ShippingRate.distinct("currency", {
    isActive: true
  });

  return [
    ...new Set([
      "AUD",
      ...currencies
        .map(currency => String(currency).trim().toUpperCase())
        .filter(currency => /^[A-Z]{3}$/.test(currency))
    ])
  ];
}

async function saveRates(data) {
  return CurrencyRate.findOneAndUpdate(
    { key: "AUD" },
    {
      $set: {
        baseCurrency: "AUD",
        rates: data.rates,
        rateDate: data.rateDate,
        fetchedAt: new Date(),
        provider: "Frankfurter"
      },
      $setOnInsert: {
        key: "AUD"
      }
    },
    {
      new: true,
      upsert: true,
      setDefaultsOnInsert: true
    }
  ).lean();
}

module.exports = {
  findRates,
  findConfiguredCurrencies,
  saveRates
};