export function needsReplenishment(product) {
  return product.quantity === 0 || product.quantity < product.minimum_quantity
}

// Products created before stock limits existed have no maximum yet
// ("limites pendentes") until someone sets both values.
export function hasPendingLimits(product) {
  return product.maximum_quantity == null
}

export function isAboveMaximum(product) {
  return product.maximum_quantity != null && product.quantity > product.maximum_quantity
}

// Suggested replenishment: fill up to the maximum. Without a maximum (pending
// limits), fall back to reaching the minimum.
export function getReplenishmentQuantity(product) {
  const target = hasPendingLimits(product)
    ? product.minimum_quantity
    : product.maximum_quantity

  return Math.max(target - product.quantity, 0)
}

export function getReplenishmentStatus(product) {
  if (product.quantity === 0) {
    return { label: 'Sem estoque', tone: 'danger' }
  }

  if (product.quantity < product.minimum_quantity) {
    return { label: 'Baixo estoque', tone: 'warning' }
  }

  if (isAboveMaximum(product)) {
    return { label: 'Acima do máximo', tone: 'info' }
  }

  return { label: 'Em estoque', tone: 'success' }
}
