const express = require("express");

const controller = require("./coupons.controller");

const {
  requireAdmin,
  optionalCustomer
} = require("../../middleware/auth");

const router = express.Router();

router.get(
  "/",
  controller.list
);

router.get(
  "/admin",
  requireAdmin,
  controller.listAdmin
);

router.post(
  "/validate",
  optionalCustomer,
  controller.validate
);

router.get(
  "/:id",
  requireAdmin,
  controller.getById
);

router.post(
  "/",
  requireAdmin,
  controller.create
);

router.patch(
  "/:id",
  requireAdmin,
  controller.update
);

router.delete(
  "/:id",
  requireAdmin,
  controller.remove
);

module.exports = router;