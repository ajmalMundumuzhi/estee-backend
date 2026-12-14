const service = require("./cart.service");

function handleError(res, error) {
  console.error("CART API ERROR:", error);

  const statusCode =
    error.statusCode ||
    (
      error.name === "ValidationError" ||
      error.name === "CastError"
        ? 400
        : 500
    );

  return res.status(statusCode).json({
    success: false,
    message:
      error.message ||
      "Something went wrong"
  });
}

function getCountryCode(req) {
  const bodyCode = req.body?.countryCode;
  const queryCode = req.query?.countryCode;

  if (
    bodyCode &&
    queryCode &&
    String(bodyCode).trim().toUpperCase() !==
      String(queryCode).trim().toUpperCase()
  ) {
    throw Object.assign(
      new Error("Conflicting country codes"),
      { statusCode: 400 }
    );
  }

  const value = bodyCode || queryCode;

  if (!value) {
    return undefined;
  }

  const countryCode = String(value)
    .trim()
    .toUpperCase();

  if (!/^[A-Z]{2}$/.test(countryCode)) {
    throw Object.assign(
      new Error("Invalid country code"),
      { statusCode: 400 }
    );
  }

  return countryCode;
}

async function getCart(req, res) {
  try {
    const cart = await service.getCart(
      req.user.id,
      getCountryCode(req)
    );

    return res.status(200).json({
      success: true,
      data: cart
    });
  } catch (error) {
    return handleError(res, error);
  }
}

async function addItem(req, res) {
  try {
    const cart = await service.addItem(
      req.user.id,
      {
        ...req.body,
        countryCode: getCountryCode(req)
      }
    );

    return res.status(200).json({
      success: true,
      message: "Item added to cart",
      data: cart
    });
  } catch (error) {
    return handleError(res, error);
  }
}

async function updateItem(req, res) {
  try {
    const cart = await service.updateItem(
      req.user.id,
      req.params.itemId,
      req.body.quantity,
      getCountryCode(req)
    );

    return res.status(200).json({
      success: true,
      message: "Cart quantity updated",
      data: cart
    });
  } catch (error) {
    return handleError(res, error);
  }
}

async function removeItem(req, res) {
  try {
    const cart = await service.removeItem(
      req.user.id,
      req.params.itemId,
      getCountryCode(req)
    );

    return res.status(200).json({
      success: true,
      message: "Item removed from cart",
      data: cart
    });
  } catch (error) {
    return handleError(res, error);
  }
}

async function clearCart(req, res) {
  try {
    const cart = await service.clearCart(
      req.user.id,
      getCountryCode(req)
    );

    return res.status(200).json({
      success: true,
      message: "Cart cleared",
      data: cart
    });
  } catch (error) {
    return handleError(res, error);
  }
}

module.exports = {
  getCart,
  addItem,
  updateItem,
  removeItem,
  clearCart
};