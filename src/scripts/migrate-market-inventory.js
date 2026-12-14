require("dotenv").config();

const mongoose = require("mongoose");
const connectDB = require("../config/db");
const ProductVariant = require("../models/ProductVariant");
const ShippingRate = require("../models/ShippingRate");
const Order = require("../models/Order");

const apply = process.argv.includes("--apply");

async function migrate() {
  await connectDB();

  const primary = await ShippingRate.findOne({
    isPrimary: true,
    isActive: true
  }).lean();

  if (!primary) {
    throw new Error("Active primary market not found");
  }

  if (
    primary.countryCode !== "AU" ||
    primary.currency !== "AUD"
  ) {
    throw new Error(
      "Migration expects Australia (AUD) as the primary market"
    );
  }

  const reservedOrders = await Order.countDocuments({
    stockReserved: true
  });

  if (reservedOrders > 0) {
    throw new Error(
      `Migration blocked: ${reservedOrders} orders have reserved stock`
    );
  }

  const variants = await ProductVariant.collection
    .find({})
    .toArray();

  const operations = [];

  let migratedSizes = 0;
  let skippedSizes = 0;
  let migratedStock = 0;

  for (const variant of variants) {
    let changed = false;

    const sizes = (variant.sizes || []).map(size => {
      if (
        Array.isArray(size.markets) &&
        size.markets.length > 0
      ) {
        skippedSizes++;
        return size;
      }

      const price = size.price;
      const stock = size.stock ?? 0;
      const compareAtPrice = size.compareAtPrice ?? null;

      if (
        typeof price !== "number" ||
        !Number.isFinite(price) ||
        price < 0
      ) {
        throw new Error(
          `Invalid legacy price: ${variant._id}/${size._id}`
        );
      }

      if (
        !Number.isSafeInteger(stock) ||
        stock < 0
      ) {
        throw new Error(
          `Invalid legacy stock: ${variant._id}/${size._id}`
        );
      }

      if (
        compareAtPrice !== null &&
        (
          !Number.isFinite(compareAtPrice) ||
          compareAtPrice < price
        )
      ) {
        throw new Error(
          `Invalid compare-at price: ${variant._id}/${size._id}`
        );
      }

      changed = true;
      migratedSizes++;
      migratedStock += stock;

      console.log(
        `${variant.color} / ${size.size}: ` +
        `AUD ${price}, stock ${stock}`
      );

      return {
        ...size,
        markets: [
          {
            countryCode: primary.countryCode,
            currency: primary.currency,
            price,
            compareAtPrice,
            stock,
            isActive: size.isActive !== false
          }
        ]
      };
    });

    if (changed) {
      operations.push({
        updateOne: {
          filter: {
            _id: variant._id,
            sizes: variant.sizes
          },
          update: {
            $set: {
              sizes,
              updatedAt: new Date()
            }
          }
        }
      });
    }
  }

  if (apply && operations.length) {
    const session = await mongoose.startSession();

    try {
      await session.withTransaction(async () => {
        const pending = await Order.countDocuments({
          stockReserved: true
        }).session(session);

        if (pending > 0) {
          throw new Error("Active stock reservations found");
        }

        const result =
          await ProductVariant.collection.bulkWrite(
            operations,
            {
              ordered: true,
              session
            }
          );

        if (result.matchedCount !== operations.length) {
          throw new Error(
            "Inventory changed during migration. No changes committed."
          );
        }
      });
    } finally {
      await session.endSession();
    }
  }

  console.log(
    JSON.stringify(
      {
        success: true,
        mode: apply ? "APPLIED" : "DRY_RUN",
        countryCode: primary.countryCode,
        currency: primary.currency,
        totalVariants: variants.length,
        affectedVariants: operations.length,
        migratedSizes,
        skippedSizes,
        migratedStock
      },
      null,
      2
    )
  );
}

migrate()
  .catch(error => {
    console.error("Migration failed:", error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await mongoose.disconnect();
  });