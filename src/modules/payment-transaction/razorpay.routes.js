const express = require("express");

const controller = require(
  "./razorpay.controller"
);

const {
  requireCustomer
} = require("../../middleware/auth");

const router = express.Router();

router.get(
  "/methods",
  controller.getPaymentMethods
);

router.post(
  "/razorpay/create-order",
  requireCustomer,
  controller.createOrder
);

router.post(
  "/razorpay/verify",
  requireCustomer,
  controller.verifyPayment
);

router.get(
  "/razorpay/status/:orderId",
  requireCustomer,
  controller.getPaymentStatus
);

module.exports = router;