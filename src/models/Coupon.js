const mongoose = require("mongoose");

const couponSchema = new mongoose.Schema(
  {
    code: {
      type: String,
      required: true,
      unique: true,
      uppercase: true,
      trim: true,
      minlength: 1,
      maxlength: 50
    },

    name: {
      type: String,
      trim: true,
      maxlength: 150,
      default: ""
    },

    description: {
      type: String,
      trim: true,
      maxlength: 500,
      default: ""
    },

    discountType: {
      type: String,
      enum: ["percent", "fixed", "free_shipping"],
      required: true
    },

    discountAmount: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: function (value) {
          if (!Number.isFinite(value)) {
            return false;
          }

          if (this.discountType === "percent") {
            return value > 0 && value <= 100;
          }

          if (this.discountType === "fixed") {
            return value > 0;
          }

          if (this.discountType === "free_shipping") {
            return value === 0;
          }

          return false;
        },
        message: "Invalid discount amount"
      }
    },

    baseCurrency: {
      type: String,
      enum: ["AUD"],
      default: "AUD",
      immutable: true
    },

    minimumOrderAmount: {
      type: Number,
      min: 0,
      default: 0
    },

    maximumDiscountAmount: {
      type: Number,
      min: 0,
      default: null
    },

    firstOrderOnly: {
      type: Boolean,
      default: false
    },

    applicableProducts: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Product"
      }
    ],

    applicableCategories: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Category"
      }
    ],

    usageLimit: {
      type: Number,
      min: 1,
      default: null,
      validate: {
        validator: value =>
          value === null || Number.isSafeInteger(value),
        message: "Usage limit must be a whole number"
      }
    },

    perCustomerLimit: {
      type: Number,
      min: 1,
      default: null,
      validate: {
        validator: value =>
          value === null || Number.isSafeInteger(value),
        message: "Customer usage limit must be a whole number"
      }
    },

    usedCount: {
      type: Number,
      min: 0,
      default: 0,
      validate: {
        validator: Number.isSafeInteger,
        message: "Usage count must be a whole number"
      }
    },

    reservedCount: {
      type: Number,
      min: 0,
      default: 0,
      validate: {
        validator: Number.isSafeInteger,
        message: "Reserved count must be a whole number"
      }
    },

    visibility: {
      type: String,
      enum: ["public", "private"],
      default: "private"
    },

    startDate: {
      type: Date,
      default: null
    },

    expiryDate: {
      type: Date,
      default: null
    },

    isActive: {
      type: Boolean,
      default: true
    },

    isDeleted: {
      type: Boolean,
      default: false
    }
  },
  {
    timestamps: true
  }
);

couponSchema.pre("validate", function () {
  if (
    this.startDate &&
    this.expiryDate &&
    this.expiryDate <= this.startDate
  ) {
    this.invalidate(
      "expiryDate",
      "Expiry date must be after the start date"
    );
  }

  if (
    this.usageLimit !== null &&
    this.perCustomerLimit !== null &&
    this.perCustomerLimit > this.usageLimit
  ) {
    this.invalidate(
      "perCustomerLimit",
      "Customer usage limit cannot exceed total usage limit"
    );
  }
});

couponSchema.index({
  isActive: 1,
  isDeleted: 1,
  visibility: 1,
  startDate: 1,
  expiryDate: 1
});

module.exports = mongoose.model("Coupon", couponSchema);