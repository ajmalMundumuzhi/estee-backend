const express = require("express");

const controller = require(
  "./inventory.controller"
);

const {
  requireAdmin
} = require("../../middleware/auth");

const router = express.Router();

router.use(requireAdmin);

router.get(
  "/",
  controller.listInventory
);

router.get(
  "/summary",
  controller.getSummary
);

router.get(
  "/history",
  controller.getHistory
);

router.patch(
  "/:variantId/:sizeOptionId/adjust",
  controller.adjustStock
);

module.exports = router;