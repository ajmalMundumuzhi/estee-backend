function getProductStatus(product, variants = []) {
  const activeSizes = variants
    .filter(variant => variant.isActive !== false)
    .flatMap(variant => variant.sizes || [])
    .filter(size => size.isActive !== false);

  const totalStock = activeSizes.reduce(
    (total, size) =>
      total + Math.max(0, Number(size.stock) || 0),
    0
  );

  const isAutomaticallySoldOut = totalStock === 0;

  return {
    isBestSeller: product.isBestSeller === true,
    isNewArrival: product.isNewArrival === true,
    isOnSale: product.isOnSale === true,
    isSoldOut: product.isSoldOut === true,
    isAutomaticallySoldOut,
    effectiveSoldOut:
      product.isSoldOut === true || isAutomaticallySoldOut,
    totalStock
  };
}

function attachProductStatus(product, variants = []) {
  return {
    ...product,
    variants,
    ...getProductStatus(product, variants)
  };
}

module.exports = {
  getProductStatus,
  attachProductStatus
};