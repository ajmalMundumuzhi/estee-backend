const mongoose = require("mongoose");

const inventoryLogSchema = new mongoose.Schema(
  {
    productId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
      required: true,
      index: true
    },
    variantId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "ProductVariant",
      required: true
    },
    sizeOptionId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true
    },
    productName: {
      type: String,
      default: ""
    },
    color: {
      type: String,
      default: ""
    },
    size: {
      type: String,
      default: ""
    },
    sku: {
      type: String,
      default: ""
    },
    countryCode: {
      type: String,
      uppercase: true,
      trim: true,
      default: null,
      match: /^[A-Z]{2}$/
    },
    country: {
      type: String,
      trim: true,
      default: ""
    },
    currency: {
      type: String,
      uppercase: true,
      trim: true,
      default: null,
      match: /^[A-Z]{3}$/
    },
    action: {
      type: String,
      enum: ["increase", "decrease", "set"],
      required: true
    },
    quantityChange: {
      type: Number,
      required: true,
      validate: Number.isSafeInteger
    },
    previousStock: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isSafeInteger
    },
    newStock: {
      type: Number,
      required: true,
      min: 0,
      validate: Number.isSafeInteger
    },
    reason: {
      type: String,
      required: true,
      trim: true
    },
    performedBy: {
      type: mongoose.Schema.Types.ObjectId,
      default: null
    },
    orderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Order",
      default: null
    },
    source: {
      type: String,
      enum: [
        "manual",
        "order",
        "cancellation",
        "expiry",
        "migration"
      ],
      default: "manual"
    }
  },
  { timestamps: true }
);

inventoryLogSchema.index({
  productId: 1,
  createdAt: -1
});

inventoryLogSchema.index({
  variantId: 1,
  sizeOptionId: 1,
  createdAt: -1
});

inventoryLogSchema.index({
  countryCode: 1,
  createdAt: -1
});

inventoryLogSchema.index({
  countryCode: 1,
  productId: 1,
  createdAt: -1
});

inventoryLogSchema.index({
  orderId: 1
});

module.exports =
  mongoose.models.InventoryLog ||
  mongoose.model("InventoryLog", inventoryLogSchema);