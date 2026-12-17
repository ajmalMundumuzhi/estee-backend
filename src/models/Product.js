const mongoose = require("mongoose");

const productSchema = new mongoose.Schema({
  name: {
    type: String,
    required: true,
    trim: true
  },

  slug: {
    type: String,
    unique: true,
    sparse: true,
    trim: true
  },

  description: {
    type: String,
    default: ""
  },

  categoryId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Category",
    default: null
  },

  subcategoryIds: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: "Category"
  }],

  offerId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Offer",
    default: null
  },

  isActive: {
    type: Boolean,
    default: true
  },

  isArchived: {
    type: Boolean,
    default: false,
    index: true
  },

  archivedAt: {
    type: Date,
    default: null
  },

  isBestSeller: {
    type: Boolean,
    default: false,
    index: true
  },

  isNewArrival: {
    type: Boolean,
    default: true,
    index: true
  },

  isOnSale: {
    type: Boolean,
    default: false,
    index: true
  },

  isSoldOut: {
    type: Boolean,
    default: false
  },

  details: {
    type: mongoose.Schema.Types.Mixed,
    default: {}
  }
}, {
  timestamps: true
});

productSchema.index({
  categoryId: 1,
  isActive: 1
});

productSchema.index({
  name: "text",
  description: "text"
});

module.exports =
  mongoose.models.Product ||
  mongoose.model("Product", productSchema);