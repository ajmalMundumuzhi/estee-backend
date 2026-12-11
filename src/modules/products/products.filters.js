const repository = require("./products.repository");

function normalize(value) {
  return String(value ?? "").trim().toLowerCase();
}

function parseValues(value) {
  if (!value) return [];

  const values = (Array.isArray(value) ? value : [value])
    .flatMap(item => String(item).split(","));

  return [...new Set(values.map(normalize).filter(Boolean))];
}

function getActiveVariants(variants) {
  return variants.filter(variant => variant.isActive !== false);
}

function getActiveSizes(variants) {
  return getActiveVariants(variants)
    .flatMap(variant => variant.sizes || [])
    .filter(size => size.isActive !== false);
}

function getFabric(product) {
  return String(product.details?.fabric ?? "").trim();
}

function uniqueOptions(values) {
  const options = new Map();

  for (const value of values) {
    const label = String(value ?? "").trim();
    const key = normalize(label);

    if (key && !options.has(key)) {
      options.set(key, label);
    }
  }

  return [...options.values()].sort((a, b) =>
    a.localeCompare(b, undefined, {
      numeric: true,
      sensitivity: "base"
    })
  );
}

function parsePrice(value, fallback) {
  if (value === undefined || value === "") {
    return fallback;
  }

  const number = Number(value);

  return Number.isFinite(number) && number >= 0
    ? number
    : fallback;
}

function getDate(product) {
  return new Date(product.createdAt).getTime() || 0;
}

function getRelevance(product, search) {
  const term = normalize(search);

  if (!term) return 0;

  const name = normalize(product.name);
  const slug = normalize(product.slug);
  const sku = normalize(product.sku);

  if (name === term) return 5;
  if (name.startsWith(term)) return 4;
  if (name.includes(term)) return 3;
  if (slug.includes(term)) return 2;
  if (sku.includes(term)) return 1;

  return 0;
}

async function listFilteredProducts(filter, query, page, limit) {
  const products = await repository.findAll(filter);
  const productIds = products.map(product => product._id);

  const variants = productIds.length
    ? await repository.findVariants(productIds)
    : [];

  const variantMap = new Map();

  for (const variant of variants) {
    const key = String(variant.productId);

    if (!variantMap.has(key)) {
      variantMap.set(key, []);
    }

    variantMap.get(key).push(variant);
  }

  const entries = products.map(product => {
    const productVariants = getActiveVariants(
      variantMap.get(String(product._id)) || []
    );

    return {
      product,
      variants: productVariants,
      sizes: getActiveSizes(productVariants),
      fabric: getFabric(product)
    };
  });

  const filterOptions = {
    sizes: uniqueOptions(
      entries.flatMap(entry =>
        entry.sizes.map(size => size.size)
      )
    ),
    fabrics: uniqueOptions(
      entries.map(entry => entry.fabric)
    ),
    colors: uniqueOptions(
      entries.flatMap(entry =>
        entry.variants.map(variant => variant.color)
      )
    )
  };

  const selectedSizes = parseValues(query.sizes);
  const selectedFabrics = parseValues(query.fabrics);
  const selectedColors = parseValues(query.colors);

  const minPrice = parsePrice(query.minPrice, 0);
  const maxPrice = parsePrice(query.maxPrice, Infinity);

  const inStockOnly = String(query.inStock) === "true";
  const outOfStockOnly = String(query.outOfStock) === "true";
  const saleOnly = String(query.onSale) === "true";

  const filtered = entries.flatMap(entry => {
    if (
      selectedFabrics.length &&
      !selectedFabrics.includes(normalize(entry.fabric))
    ) {
      return [];
    }

    const matchingVariants = entry.variants.filter(variant =>
      !selectedColors.length ||
      selectedColors.includes(normalize(variant.color))
    );

    const matchingSizes = getActiveSizes(matchingVariants)
      .filter(size => {
        if (
          size.price === null ||
          size.price === undefined ||
          size.price === ""
        ) {
          return false;
        }

        const price = Number(size.price);

        if (!Number.isFinite(price)) return false;

        if (
          selectedSizes.length &&
          !selectedSizes.includes(normalize(size.size))
        ) {
          return false;
        }

        if (price < minPrice || price > maxPrice) {
          return false;
        }

        if (
          inStockOnly &&
          !outOfStockOnly &&
          Number(size.stock) <= 0
        ) {
          return false;
        }

        if (
          outOfStockOnly &&
          !inStockOnly &&
          Number(size.stock) > 0
        ) {
          return false;
        }

        if (
          saleOnly &&
          !(Number(size.compareAtPrice) > price)
        ) {
          return false;
        }

        return true;
      });

    if (!matchingSizes.length) return [];

    const lowestSize = matchingSizes.reduce((lowest, size) =>
      Number(size.price) < Number(lowest.price)
        ? size
        : lowest
    );

    return [{
      ...entry,
      lowestPrice: Number(lowestSize.price),
      filteredCompareAtPrice: lowestSize.compareAtPrice ?? null
    }];
  });

  const newestFirst = (a, b) =>
    getDate(b.product) - getDate(a.product);

  const compareNames = (a, b) =>
    String(a.product.name || "").localeCompare(
      String(b.product.name || ""),
      undefined,
      { sensitivity: "base", numeric: true }
    );

  switch (query.sort) {
    case "price-low":
      filtered.sort((a, b) =>
        a.lowestPrice - b.lowestPrice || newestFirst(a, b)
      );
      break;

    case "price-high":
      filtered.sort((a, b) =>
        b.lowestPrice - a.lowestPrice || newestFirst(a, b)
      );
      break;

    case "name-asc":
      filtered.sort(compareNames);
      break;

    case "name-desc":
      filtered.sort((a, b) => compareNames(b, a));
      break;

    case "oldest":
      filtered.sort((a, b) =>
        getDate(a.product) - getDate(b.product)
      );
      break;

    case "best-selling":
      filtered.sort((a, b) =>
        Number(Boolean(b.product.isBestSeller)) -
        Number(Boolean(a.product.isBestSeller)) ||
        newestFirst(a, b)
      );
      break;

    case "relevance":
      filtered.sort((a, b) =>
        getRelevance(b.product, query.search) -
        getRelevance(a.product, query.search) ||
        newestFirst(a, b)
      );
      break;

    case "newest":
    case "featured":
    default:
      filtered.sort(newestFirst);
      break;
  }

  const total = filtered.length;
  const skip = (page - 1) * limit;

  const result = filtered
    .slice(skip, skip + limit)
    .map(entry => ({
      ...entry.product,
      variants: entry.variants,
      filteredPrice: entry.lowestPrice,
      filteredCompareAtPrice: entry.filteredCompareAtPrice
    }));

  return {
    products: result,
    filterOptions,
    pagination: {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit)
    }
  };
}

module.exports = {
  listFilteredProducts
};