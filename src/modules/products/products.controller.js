const service = require("./products.service");

const {
  createProductSchema,
  updateProductSchema
} = require("./products.validation");

const cloudinaryService = require(
  "../../services/cloudinary.service"
);

const {
  attachProductStatus
} = require("./products.status");

function formatProduct(product) {
  const formatted = attachProductStatus(
    product,
    product.variants || []
  );

  if (product.countryCode) {
    return {
      ...formatted,
      countryCode: product.countryCode,
      currency: product.currency,
      isAvailable: product.isAvailable,
      isSoldOut: product.isSoldOut,
      marketPrice: product.marketPrice,
      marketStock: product.marketStock
    };
  }

  return formatted;
}

function sendError(res, error) {
  console.error("PRODUCT API ERROR:", error);

  if (error.name === "ZodError") {
    return res.status(400).json({
      success: false,
      message: "Product validation failed",
      errors: error.issues
    });
  }

  if (
    error.name === "ValidationError" ||
    error.name === "CastError"
  ) {
    return res.status(400).json({
      success: false,
      message: error.message
    });
  }

  if (error.code === 11000) {
    return res.status(409).json({
      success: false,
      message: "Duplicate product or SKU value"
    });
  }

  return res.status(error.statusCode || 500).json({
    success: false,
    message: error.statusCode
      ? error.message
      : "Internal server error"
  });
}

async function list(req, res) {
  try {
    const result = await service.list(req.query);

    return res.json({
      success: true,
      ...result,
      products: result.products.map(formatProduct)
    });
  } catch (error) {
    return sendError(res, error);
  }
}

async function getById(req, res) {
  try {
    const product = await service.getById(
      req.params.id,
      req.query
    );

    if (!product) {
      return res.status(404).json({
        success: false,
        message: "Product not found"
      });
    }

    return res.json({
      success: true,
      product: formatProduct(product)
    });
  } catch (error) {
    return sendError(res, error);
  }
}

async function create(req, res) {
  try {
    const data = createProductSchema.parse(req.body);

    const product = await service.create(data);

    return res.status(201).json({
      success: true,
      message: "Product created successfully",
      product: formatProduct(product)
    });
  } catch (error) {
    return sendError(res, error);
  }
}

async function update(req, res) {
  try {
    const data = updateProductSchema.parse(req.body);

    const product = await service.update(
      req.params.id,
      data
    );

    if (!product) {
      return res.status(404).json({
        success: false,
        message: "Product not found"
      });
    }

    return res.json({
      success: true,
      message: "Product updated successfully",
      product: formatProduct(product)
    });
  } catch (error) {
    return sendError(res, error);
  }
}

async function deactivate(req, res) {
  try {
    const product = await service.deletePermanently(
      req.params.id
    );

    if (!product) {
      return res.status(404).json({
        success: false,
        message: "Product not found"
      });
    }

    const archived = product.isArchived === true;

    return res.json({
      success: true,

      message: archived
        ? "Product removed successfully. Order history preserved."
        : "Product permanently deleted successfully",

      deletedProductId: String(product._id),

      archived,

      permanentlyDeleted: !archived
    });
  } catch (error) {
    return sendError(res, error);
  }
}

async function uploadProductImage(req, res) {
  try {
    if (!req.files || req.files.length === 0) {
      return res.status(400).json({
        success: false,
        message: "Please select at least one image"
      });
    }

    const results = await Promise.all(
      req.files.map(file =>
        cloudinaryService.uploadImage(file.buffer)
      )
    );

    return res.status(200).json({
      success: true,
      message: "Product images uploaded successfully",
      images: results.map(result => ({
        imageUrl: result.secure_url,
        publicId: result.public_id
      }))
    });
  } catch (error) {
    return sendError(res, error);
  }
}

module.exports = {
  list,
  getById,
  create,
  update,
  deactivate,
  uploadProductImage
};