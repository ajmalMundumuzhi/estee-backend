const service = require("./coupons.service");

const {
  validateCartCoupon
} = require("./coupons.cart.service");

function handleError(res, error) {
  const status =
    error.statusCode ||
    (
      error.name === "ZodError" ||
      error.name === "ValidationError" ||
      error.name === "CastError"
        ? 400
        : error.code === 11000
          ? 409
          : 500
    );

  if (status >= 500) {
    console.error(
      "Coupon API error:",
      error
    );
  }

  const response = {
    success: false,

    message:
      status === 500
        ? "Internal server error"
        : error.message
  };

  if (error.name === "ZodError") {
    response.message =
      error.issues?.[0]?.message ||
      "Invalid coupon information";

    response.errors =
      error.issues?.map(issue => ({
        field: issue.path.join("."),
        message: issue.message
      })) || [];
  }

  return res.status(status).json(
    response
  );
}

async function list(req, res) {
  try {
    const data =
      await service.listCoupons(false);

    return res.json({
      success: true,
      data
    });
  } catch (error) {
    return handleError(res, error);
  }
}

async function listAdmin(req, res) {
  try {
    const data =
      await service.listCoupons(true);

    return res.json({
      success: true,
      data
    });
  } catch (error) {
    return handleError(res, error);
  }
}

async function getById(req, res) {
  try {
    const data = await service.getCoupon(
      req.params.id
    );

    return res.json({
      success: true,
      data
    });
  } catch (error) {
    return handleError(res, error);
  }
}

async function create(req, res) {
  try {
    const data =
      await service.createCoupon(
        req.body
      );

    return res.status(201).json({
      success: true,
      message: "Coupon created successfully",
      data
    });
  } catch (error) {
    return handleError(res, error);
  }
}

async function update(req, res) {
  try {
    const data =
      await service.updateCoupon(
        req.params.id,
        req.body
      );

    return res.json({
      success: true,
      message: "Coupon updated successfully",
      data
    });
  } catch (error) {
    return handleError(res, error);
  }
}

async function remove(req, res) {
  try {
    await service.deleteCoupon(
      req.params.id
    );

    return res.json({
      success: true,
      message: "Coupon deleted successfully"
    });
  } catch (error) {
    return handleError(res, error);
  }
}

async function validate(req, res) {
  try {
    const customerId =
      req.user?.id || null;

    const data =
      await validateCartCoupon(
        req.body,
        customerId
      );

    return res.json({
      success: true,
      message: "Coupon applied successfully",
      data
    });
  } catch (error) {
    return handleError(res, error);
  }
}

module.exports = {
  list,
  listAdmin,
  getById,
  create,
  update,
  remove,
  validate
};