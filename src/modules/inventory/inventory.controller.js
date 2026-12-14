const service = require("./inventory.service");

function handleError(res, error) {
  const status =
    error.statusCode ||
    (
      error.name === "ValidationError" ||
      error.name === "CastError"
        ? 400
        : 500
    );

  if (status === 500) {
    console.error("INVENTORY API ERROR:", error);
  }

  return res.status(status).json({
    success: false,
    message:
      status === 500
        ? "Internal server error"
        : error.message
  });
}

async function adjustStock(req, res) {
  try {
    const result = await service.adjustStock({
      variantId: req.params.variantId,
      sizeOptionId: req.params.sizeOptionId,
      countryCode: req.body.countryCode,
      action: req.body.action,
      quantity: req.body.quantity,
      reason: req.body.reason,
      performedBy:
        req.admin?.id ||
        req.admin?._id ||
        null
    });

    return res.json({
      success: true,
      message: "Market inventory updated successfully",
      data: result
    });
  } catch (error) {
    return handleError(res, error);
  }
}

async function listInventory(req, res) {
  try {
    const result = await service.listInventory(
      req.query
    );

    return res.json({
      success: true,
      data: result
    });
  } catch (error) {
    return handleError(res, error);
  }
}

async function getSummary(req, res) {
  try {
    const result = await service.getSummary(
      req.query
    );

    return res.json({
      success: true,
      data: result
    });
  } catch (error) {
    return handleError(res, error);
  }
}

async function getHistory(req, res) {
  try {
    const result = await service.getHistory(
      req.query
    );

    return res.json({
      success: true,
      data: result
    });
  } catch (error) {
    return handleError(res, error);
  }
}

module.exports = {
  adjustStock,
  listInventory,
  getSummary,
  getHistory
};