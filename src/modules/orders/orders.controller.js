const service = require("./orders.service");

const {
  createOrderSchema,
  updateOrderSchema
} = require("./orders.validation");

function handleError(res, error) {
  console.error(
    "ORDERS API ERROR:",
    error.stack || error
  );

  const status =
    error.statusCode ||
    (
      error.name === "ZodError" ||
      error.name === "ValidationError"
        ? 400
        : error.name === "CastError"
          ? 400
          : error.code === 11000
            ? 409
            : 500
    );

  return res.status(status).json({
    success: false,

    message:
      status === 500
        ? "Unable to process the order. Please try again."
        : error.message
  });
}

async function list(req, res) {
  try {
    return res.json({
      success: true,
      data: await service.listOrders()
    });
  } catch (error) {
    return handleError(res, error);
  }
}

async function listMine(req, res) {
  try {
    const orders =
      await service.listCustomerOrders(
        req.user.id
      );

    return res.json({
      success: true,
      data: orders
    });
  } catch (error) {
    return handleError(res, error);
  }
}

async function getById(req, res) {
  try {
    const order = await service.getOrder(
      req.params.id
    );

    return res.json({
      success: true,
      data: order
    });
  } catch (error) {
    return handleError(res, error);
  }
}

async function create(req, res) {
  try {
    const data = createOrderSchema.parse(
      req.body
    );

    if (req.user?.id) {
      data.customerId = req.user.id;
    }

    const order =
      await service.createOrder(data);

    return res.status(201).json({
      success: true,
      data: order
    });
  } catch (error) {
    return handleError(res, error);
  }
}

async function update(req, res) {
  try {
    const data = updateOrderSchema.parse(
      req.body
    );

    const order = await service.updateOrder(
      req.params.id,
      data
    );

    return res.json({
      success: true,

      message:
        data.status === "cancelled"
          ? "Order cancelled successfully"
          : "Order updated successfully",

      data: order
    });
  } catch (error) {
    return handleError(res, error);
  }
}

async function cancel(req, res) {
  try {
    const order = await service.cancelOrder(
      req.params.id
    );

    return res.json({
      success: true,
      message: "Order cancelled successfully",
      data: order
    });
  } catch (error) {
    return handleError(res, error);
  }
}

async function getMyOrder(req, res) {
  try {
    const order =
      await service.getCustomerOrder(
        req.params.id,
        req.user.id
      );

    return res.json({
      success: true,
      data: order
    });
  } catch (error) {
    return handleError(res, error);
  }
}

module.exports = {
  list,
  listMine,
  getById,
  create,
  update,
  cancel,
  getMyOrder
};