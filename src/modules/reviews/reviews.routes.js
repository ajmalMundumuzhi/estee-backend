const express = require("express");
const multer = require("multer");

const controller = require("./reviews.controller");

const {
  requireAdmin,
  requireCustomer
} = require("../../middleware/auth");

const router = express.Router();

const MAX_IMAGE_SIZE = 5 * 1024 * 1024;
const MAX_VIDEO_SIZE = 50 * 1024 * 1024;

const allowedImageTypes = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif"
];

const allowedVideoTypes = [
  "video/mp4",
  "video/webm",
  "video/quicktime"
];

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    files: 6,
    fileSize: MAX_VIDEO_SIZE
  },
  fileFilter: (req, file, callback) => {
    if (file.fieldname === "images") {
      if (!allowedImageTypes.includes(file.mimetype)) {
        return callback(
          new Error("Only JPEG, PNG, WebP and GIF images are allowed")
        );
      }

      return callback(null, true);
    }

    if (file.fieldname === "video") {
      if (!allowedVideoTypes.includes(file.mimetype)) {
        return callback(
          new Error("Only MP4, WebM and MOV videos are allowed")
        );
      }

      return callback(null, true);
    }

    return callback(
      new Error("Only images and one video are allowed")
    );
  }
});

function uploadReviewMedia(req, res, next) {
  upload.fields([
    { name: "images", maxCount: 5 },
    { name: "video", maxCount: 1 }
  ])(req, res, error => {
    if (error) {
      if (error instanceof multer.MulterError) {
        const message =
          error.code === "LIMIT_FILE_SIZE"
            ? "The video must be 50 MB or smaller"
            : error.code === "LIMIT_FILE_COUNT"
              ? "You can upload a maximum of 5 images and 1 video"
              : error.code === "LIMIT_UNEXPECTED_FILE"
                ? "Use the images field for photos and video field for one video"
                : error.message;

        return res.status(400).json({
          success: false,
          message
        });
      }

      return res.status(400).json({
        success: false,
        message: error.message || "Review media upload failed"
      });
    }

    const images = req.files?.images || [];
    const video = req.files?.video?.[0];

    const oversizedImage = images.find(
      file => file.size > MAX_IMAGE_SIZE
    );

    if (oversizedImage) {
      return res.status(400).json({
        success: false,
        message: "Each review image must be 5 MB or smaller"
      });
    }

    if (video && video.size > MAX_VIDEO_SIZE) {
      return res.status(400).json({
        success: false,
        message: "The review video must be 50 MB or smaller"
      });
    }

    return next();
  });
}

router.get("/", controller.list);

router.get("/admin", requireAdmin, controller.adminList);

router.get(
  "/admin/:id",
  requireAdmin,
  controller.adminGetById
);

router.patch(
  "/admin/:id",
  requireAdmin,
  controller.update
);

router.delete(
  "/admin/:id",
  requireAdmin,
  controller.remove
);

router.get("/mine", requireCustomer, controller.getMyReviews);

router.get("/:id", controller.getById);

router.post(
  "/",
  requireCustomer,
  uploadReviewMedia,
  controller.create
);

module.exports = router;