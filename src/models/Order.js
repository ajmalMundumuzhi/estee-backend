const mongoose = require("mongoose");

const orderItemSchema = new mongoose.Schema({
  productId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Product",
    required: true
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
    required: true
  },
  image: {
    type: String,
    default: ""
  },
  variantColor: {
    type: String,
    required: true
  },
  selectedSize: {
    type: String,
    required: true
  },
  sku: {
    type: String,
    default: ""
  },
  countryCode: {
    type: String,
    uppercase: true,
    trim: true,
    match: /^[A-Z]{2}$/,
    default: null
  },
  currency: {
    type: String,
    uppercase: true,
    trim: true,
    match: /^[A-Z]{3}$/,
    default: null
  },
  quantity: {
    type: Number,
    required: true,
    min: 1
  },
  weightGrams: {
    type: Number,
    required: true,
    min: 1
  },
  totalWeightGrams: {
    type: Number,
    required: true,
    min: 1
  },
  unitPriceAUD: {
    type: Number,
    required: true,
    min: 0
  },
  unitPrice: {
    type: Number,
    required: true,
    min: 0
  },
  subtotalAUD: {
    type: Number,
    min: 0,
    default: null
  },
  subtotal: {
    type: Number,
    required: true,
    min: 0
  }
}, { _id: false });

const couponSnapshotSchema = new mongoose.Schema({
  couponId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Coupon",
    required: true
  },
  code: {
    type: String,
    uppercase: true,
    trim: true,
    required: true
  },
  name: {
    type: String,
    default: ""
  },
  discountType: {
    type: String,
    enum: ["percent", "fixed", "free_shipping"],
    required: true
  },
  discountValue: {
    type: Number,
    required: true,
    min: 0
  },
  minimumOrderAmountAUD: {
    type: Number,
    min: 0,
    default: 0
  },
  maximumDiscountAmountAUD: {
    type: Number,
    min: 0,
    default: null
  },
  eligibleSubtotalAUD: {
    type: Number,
    required: true,
    min: 0
  },
  eligibleSubtotal: {
    type: Number,
    required: true,
    min: 0
  },
  appliedAt: {
    type: Date,
    default: Date.now
  }
}, { _id: false });

const orderSchema = new mongoose.Schema({
  orderNumber: {
    type: String,
    unique: true,
    sparse: true
  },
  items: {
    type: [orderItemSchema],
    required: true,
    validate: {
      validator: items =>
        Array.isArray(items) && items.length > 0,
      message: "An order must contain at least one item"
    }
  },
  customerId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
    required: true,
    index: true
  },
  customerName: {
    type: String,
    required: true
  },
  customerEmail: {
    type: String,
    required: true
  },
  phone: {
    type: String,
    required: true
  },
  addressId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Address",
    default: null
  },
  shippingAddress: {
    type: mongoose.Schema.Types.Mixed,
    required: true
  },
  country: {
    type: String,
    required: true
  },
  countryCode: {
    type: String,
    uppercase: true,
    trim: true,
    match: /^[A-Z]{2}$/,
    immutable: true,
    required: function () {
      return this.isNew;
    },
    default: null
  },
  city: {
    type: String,
    required: true
  },
  totalWeightGrams: {
    type: Number,
    required: true,
    min: 1
  },
  shippingSlab: {
    type: mongoose.Schema.Types.Mixed,
    required: true
  },
  baseCurrency: {
    type: String,
    enum: ["AUD"],
    default: "AUD",
    immutable: true
  },
  subtotalAUD: {
    type: Number,
    required: true,
    min: 0
  },
  shippingChargeAUD: {
    type: Number,
    required: true,
    min: 0
  },
  coupon: {
    type: couponSnapshotSchema,
    default: null
  },
  couponRedemptionId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "CouponRedemption",
    default: null
  },
  discountAmountAUD: {
    type: Number,
    min: 0,
    default: 0
  },
  shippingDiscountAUD: {
    type: Number,
    min: 0,
    default: 0
  },
  totalDiscountAUD: {
    type: Number,
    min: 0,
    default: 0
  },
  discountedSubtotalAUD: {
    type: Number,
    min: 0,
    default: null
  },
  finalShippingChargeAUD: {
    type: Number,
    min: 0,
    default: null
  },
  originalTotalAmountAUD: {
    type: Number,
    min: 0,
    default: null
  },
  totalAmountAUD: {
    type: Number,
    required: true,
    min: 0
  },
  exchangeRate: {
    type: Number,
    required: true,
    min: 0
  },
  exchangeRateDate: {
    type: String,
    required: true
  },
  exchangeRateFetchedAt: {
    type: Date,
    required: true
  },
  subtotal: {
    type: Number,
    required: true,
    min: 0
  },
  shippingCharge: {
    type: Number,
    required: true,
    min: 0
  },
  discountAmount: {
    type: Number,
    min: 0,
    default: 0
  },
  shippingDiscount: {
    type: Number,
    min: 0,
    default: 0
  },
  totalDiscount: {
    type: Number,
    min: 0,
    default: 0
  },
  discountedSubtotal: {
    type: Number,
    min: 0,
    default: null
  },
  finalShippingCharge: {
    type: Number,
    min: 0,
    default: null
  },
  originalTotalAmount: {
    type: Number,
    min: 0,
    default: null
  },
  totalAmount: {
    type: Number,
    required: true,
    min: 0
  },
  currency: {
    type: String,
    required: true,
    uppercase: true,
    trim: true,
    match: /^[A-Z]{3}$/
  },
  paymentMethod: {
    type: String,
    enum: ["stripe", "razorpay", "cod"],
    required: true
  },
  paymentStatus: {
    type: String,
    enum: [
      "pending",
      "paid",
      "failed",
      "refunded",
      "partially_refunded"
    ],
    default: "pending"
  },
  paymentTransactionId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "PaymentTransaction",
    default: null
  },
  status: {
    type: String,
    enum: [
      "pending",
      "confirmed",
      "processing",
      "shipped",
      "delivered",
      "cancelled"
    ],
    default: "pending"
  },
  stockReserved: {
    type: Boolean,
    default: false
  },
  stockReservationExpiresAt: {
    type: Date,
    default: null
  },
  trackingProvider: {
    type: String,
    default: ""
  },
  trackingNumber: {
    type: String,
    default: ""
  },
  trackingUrl: {
    type: String,
    default: ""
  }
}, { timestamps: true });

orderSchema.pre("validate", function () {
  if (!this.isNew) return;

  if (!this.countryCode) {
    this.invalidate(
      "countryCode",
      "Inventory country is required"
    );

    return;
  }

  for (let index = 0; index < this.items.length; index++) {
    const item = this.items[index];

    if (item.countryCode !== this.countryCode) {
      this.invalidate(
        `items.${index}.countryCode`,
        "Item inventory country must match the order country"
      );
    }

    if (item.currency !== this.currency) {
      this.invalidate(
        `items.${index}.currency`,
        "Item currency must match the order currency"
      );
    }

    if (
      item.subtotalAUD === null ||
      item.subtotalAUD === undefined ||
      !Number.isFinite(item.subtotalAUD)
    ) {
      this.invalidate(
        `items.${index}.subtotalAUD`,
        "Item base currency subtotal is required"
      );
    }
  }
});

orderSchema.index({
  customerEmail: 1
});

orderSchema.index({
  customerId: 1,
  status: 1
});

orderSchema.index({
  stockReserved: 1,
  stockReservationExpiresAt: 1
});

orderSchema.index({
  "coupon.couponId": 1,
  paymentStatus: 1
});

orderSchema.index({
  couponRedemptionId: 1
});

orderSchema.index({
  countryCode: 1,
  createdAt: -1
});

module.exports =
  mongoose.models.Order ||
  mongoose.model("Order", orderSchema);