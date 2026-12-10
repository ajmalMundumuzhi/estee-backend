const mongoose = require("mongoose");
const Category = require("../../models/Category");
const repository = require("./banner.repository");

function createError(message, statusCode = 400) {
  return Object.assign(new Error(message), {
    statusCode
  });
}

async function validateMainCategory(categoryId) {
  if (categoryId === null || categoryId === undefined) {
    return null;
  }

  if (!mongoose.isValidObjectId(categoryId)) {
    throw createError("Invalid category ID");
  }

  const category = await Category.findOne({
    _id: categoryId,
    parentId: null,
    isActive: true
  }).lean();

  if (!category) {
    throw createError(
      "Please select an active main category",
      404
    );
  }

  return category;
}

async function listBanners(
  includeInactive = false,
  categoryId = undefined
) {
  if (includeInactive) {
    const filter = {};

    if (categoryId !== undefined) {
      filter.categoryId = categoryId;
    }

    return repository.findAll(filter);
  }

  if (categoryId) {
    await validateMainCategory(categoryId);
  }

  return repository.findAll({
    isActive: true,
    categoryId: categoryId || null
  });
}

async function listCategoryBanners(identifier) {
  const filter = {
    parentId: null,
    isActive: true
  };

  if (mongoose.isValidObjectId(identifier)) {
    filter._id = identifier;
  } else {
    filter.slug = identifier;
  }

  const category = await Category.findOne(
    filter
  ).lean();

  if (!category) {
    throw createError(
      "Main category not found",
      404
    );
  }

  return repository.findAll({
    categoryId: category._id,
    isActive: true
  });
}

async function getBanner(id) {
  if (!mongoose.isValidObjectId(id)) {
    throw createError("Invalid banner ID");
  }

  const banner = await repository.findById(id);

  if (!banner) {
    throw createError("Banner not found", 404);
  }

  return banner;
}

async function createBanner(data) {
  await validateMainCategory(data.categoryId);

  return repository.create(data);
}

async function updateBanner(id, data) {
  await getBanner(id);

  if (data.categoryId !== undefined) {
    await validateMainCategory(data.categoryId);
  }

  const banner = await repository.update(id, data);

  if (!banner) {
    throw createError("Banner not found", 404);
  }

  return banner;
}

async function deactivateBanner(id) {
  await getBanner(id);

  const banner = await repository.deactivate(id);

  if (!banner) {
    throw createError("Banner not found", 404);
  }

  return banner;
}

module.exports = {
  listBanners,
  listCategoryBanners,
  getBanner,
  createBanner,
  updateBanner,
  deactivateBanner
};