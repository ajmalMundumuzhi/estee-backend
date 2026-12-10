const mongoose = require("mongoose");

const couponRedemptionSchema = new mongoose.Schema(
  {
    couponId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Coupon",
      required: true
    },

    customerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true
    },

    orderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Order",
      required: true
    },

    couponCode: {
      type: String,
      required: true,
      uppercase: true,
      trim: true
    },

    discountType: {
      type: String,
      enum: ["percent", "fixed", "free_shipping"],
      required: true
    },

    discountAmountAUD: {
      type: Number,
      required: true,
      min: 0
    },

    discountAmount: {
      type: Number,
      required: true,
      min: 0
    },

    shippingDiscountAUD: {
      type: Number,
      min: 0,
      default: 0
    },

    shippingDiscount: {
      type: Number,
      min: 0,
      default: 0
    },

    baseCurrency: {
      type: String,
      enum: ["AUD"],
      default: "AUD",
      immutable: true
    },

    currency: {
      type: String,
      required: true,
      uppercase: true,
      trim: true,
      match: /^[A-Z]{3}$/
    },

    exchangeRate: {
      type: Number,
      required: true,
      validate: {
        validator: value =>
          Number.isFinite(value) && value > 0,
        message: "Invalid exchange rate"
      }
    },

    status: {
      type: String,
      enum: ["reserved", "redeemed", "released"],
      default: "reserved"
    },

    reservedAt: {
      type: Date,
      default: Date.now
    },

    reservationExpiresAt: {
      type: Date,
      default: null
    },

    redeemedAt: {
      type: Date,
      default: null
    },

    releasedAt: {
      type: Date,
      default: null
    },

    releaseReason: {
      type: String,
      default: null
    }
  },
  {
    timestamps: true
  }
);

couponRedemptionSchema.index(
  {
    orderId: 1
  },
  {
    unique: true
  }
);

couponRedemptionSchema.index({
  couponId: 1,
  customerId: 1,
  status: 1
});

couponRedemptionSchema.index({
  couponId: 1,
  status: 1
});

couponRedemptionSchema.index({
  status: 1,
  reservationExpiresAt: 1
});

module.exports = mongoose.model(
  "CouponRedemption",
  couponRedemptionSchema
);