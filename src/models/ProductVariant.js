const mongoose = require("mongoose");

const marketSchema = new mongoose.Schema({
  countryCode: {
    type: String,
    required: true,
    uppercase: true,
    trim: true,
    match: /^[A-Z]{2}$/
  },
  currency: {
    type: String,
    required: true,
    uppercase: true,
    trim: true,
    match: /^[A-Z]{3}$/
  },
  price: {
    type: Number,
    required: true,
    min: 0,
    validate: Number.isFinite
  },
  compareAtPrice: {
    type: Number,
    min: 0,
    default: null,
    validate: {
      validator: value =>
        value === null || Number.isFinite(value)
    }
  },
  stock: {
    type: Number,
    required: true,
    min: 0,
    default: 0,
    validate: {
      validator: Number.isSafeInteger,
      message: "Stock must be a whole number"
    }
  },
  isActive: {
    type: Boolean,
    default: true
  }
}, { _id: false });

marketSchema.pre("validate", function () {
  if (
    this.compareAtPrice !== null &&
    this.compareAtPrice !== undefined &&
    this.compareAtPrice < this.price
  ) {
    this.invalidate(
      "compareAtPrice",
      "Compare-at price cannot be lower than selling price"
    );
  }
});

const sizeOptionSchema = new mongoose.Schema({
  size: {
    type: String,
    required: true,
    trim: true
  },
  sku: {
    type: String,
    trim: true
  },
  price: {
    type: Number,
    min: 0,
    default: 0
  },
  compareAtPrice: {
    type: Number,
    min: 0,
    default: null
  },
  weightGrams: {
    type: Number,
    required: true,
    min: 1
  },
  stock: {
    type: Number,
    min: 0,
    default: 0
  },
  markets: {
    type: [marketSchema],
    default: [],
    validate: {
      validator: markets => {
        const codes = markets.map(
          market => market.countryCode
        );

        return new Set(codes).size === codes.length;
      },
      message: "Duplicate country configurations are not allowed"
    }
  },
  isActive: {
    type: Boolean,
    default: true
  }
}, { _id: true });

const productVariantSchema = new mongoose.Schema({
  productId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Product",
    required: true
  },
  color: {
    type: String,
    required: true,
    trim: true
  },
  images: [{
    type: String
  }],
  sizes: {
    type: [sizeOptionSchema],
    validate: {
      validator: sizes => sizes.length > 0,
      message: "At least one size option is required"
    }
  },
  isActive: {
    type: Boolean,
    default: true
  }
}, { timestamps: true });

productVariantSchema.index({
  productId: 1,
  isActive: 1
});

productVariantSchema.index({
  "sizes.markets.countryCode": 1
});

module.exports =
  mongoose.models.ProductVariant ||
  mongoose.model("ProductVariant", productVariantSchema);