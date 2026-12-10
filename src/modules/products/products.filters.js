const repository = require("./products.repository");

function normalize(value) {
  return String(value ?? "").trim().toLowerCase();
}

function parseValues(value) {
  if (!value) return [];

  const values = Array.isArray(value)
    ? value
    : String(value).split(",");

  return [...new Set(
    values.map(normalize).filter(Boolean)
  )];
}

function getActiveSizes(variants) {
  return variants
    .filter(variant => variant.isActive !== false)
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

  return [...options.values()].sort(
    (a, b) => a.localeCompare(b, undefined, {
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
    const productVariants =
      variantMap.get(String(product._id)) || [];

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
    )
  };

  const selectedSizes = parseValues(query.sizes);
  const selectedFabrics = parseValues(query.fabrics);

  const minPrice = parsePrice(query.minPrice, 0);
  const maxPrice = parsePrice(query.maxPrice, Infinity);

  const inStockOnly = String(query.inStock) === "true";
  const saleOnly = String(query.onSale) === "true";

  const filtered = entries.flatMap(entry => {
    if (
      selectedFabrics.length &&
      !selectedFabrics.includes(normalize(entry.fabric))
    ) {
      return [];
    }

    const matchingSizes = entry.sizes.filter(size => {
      const price = Number(size.price);

      if (!Number.isFinite(price)) {
        return false;
      }

      if (
        selectedSizes.length &&
        !selectedSizes.includes(normalize(size.size))
      ) {
        return false;
      }

      if (price < minPrice || price > maxPrice) {
        return false;
      }

      if (inStockOnly && Number(size.stock) <= 0) {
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

    if (!matchingSizes.length) {
      return [];
    }

    const lowestPrice = Math.min(
      ...matchingSizes.map(size => Number(size.price))
    );

    return [{
      ...entry,
      lowestPrice
    }];
  });

  if (query.sort === "price-low") {
    filtered.sort(
      (a, b) => a.lowestPrice - b.lowestPrice
    );
  } else if (query.sort === "price-high") {
    filtered.sort(
      (a, b) => b.lowestPrice - a.lowestPrice
    );
  } else {
    filtered.sort(
      (a, b) =>
        new Date(b.product.createdAt) -
        new Date(a.product.createdAt)
    );
  }

  const total = filtered.length;
  const skip = (page - 1) * limit;

  const result = filtered
    .slice(skip, skip + limit)
    .map(entry => ({
      ...entry.product,
      variants: entry.variants,
      filteredPrice: entry.lowestPrice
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