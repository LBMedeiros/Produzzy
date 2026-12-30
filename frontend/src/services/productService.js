import { request } from '../lib/api'
import { fetchAllPages } from '../lib/pagination'

function withQuery(path, params = {}) {
  const query = new URLSearchParams()

  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') {
      query.set(key, value)
    }
  })

  const queryString = query.toString()

  return queryString ? `${path}?${queryString}` : path
}

export function listProducts(workspaceId, options = {}) {
  const { category, limit = 100, page = 1, search, status = 'active' } = options

  return request(
    withQuery(`/workspaces/${workspaceId}/products`, {
      category,
      limit,
      page,
      search,
      status,
    }),
  )
}

// Every matching product, across all API pages (the API caps a page at 100).
export function listAllProducts(workspaceId, options = {}) {
  return fetchAllPages((pageOptions) =>
    listProducts(workspaceId, { ...options, ...pageOptions }),
  )
}

export function getProduct(workspaceId, productId, options = {}) {
  const { includeDeleted = false } = options

  return request(
    withQuery(`/workspaces/${workspaceId}/products/${productId}`, {
      include_deleted: includeDeleted,
    }),
  )
}

export function createProduct(workspaceId, data) {
  return request(`/workspaces/${workspaceId}/products`, {
    body: data,
    method: 'POST',
  })
}

export function updateProduct(workspaceId, productId, data) {
  return request(`/workspaces/${workspaceId}/products/${productId}`, {
    body: data,
    method: 'PATCH',
  })
}

export function uploadProductImage(workspaceId, productId, file) {
  const formData = new FormData()
  formData.set('file', file)

  return request(`/workspaces/${workspaceId}/products/${productId}/image`, {
    body: formData,
    method: 'POST',
  })
}

// Same minimum and maximum for many products: pass `product_ids` or
// `category`, plus `minimum_quantity` and `maximum_quantity`.
export function setProductLimits(workspaceId, data) {
  return request(`/workspaces/${workspaceId}/products/limits`, {
    body: data,
    method: 'POST',
  })
}

// Spreadsheet import (.xlsx or .csv). With dryRun nothing is saved: the
// response previews what would be created, what already exists and errors.
export function importProducts(workspaceId, file, { dryRun = true } = {}) {
  const formData = new FormData()
  formData.set('file', file)

  return request(
    withQuery(`/workspaces/${workspaceId}/products/import`, { dry_run: dryRun }),
    {
      body: formData,
      method: 'POST',
    },
  )
}

// Product photo from a public link; Cloudinary downloads it (used by import).
export function setProductImageFromUrl(workspaceId, productId, url) {
  return request(`/workspaces/${workspaceId}/products/${productId}/image-url`, {
    body: { url },
    method: 'POST',
  })
}

export function removeProductImage(workspaceId, productId) {
  return request(`/workspaces/${workspaceId}/products/${productId}/image`, {
    method: 'DELETE',
  })
}

export function deleteProduct(workspaceId, productId) {
  return request(`/workspaces/${workspaceId}/products/${productId}`, {
    method: 'DELETE',
  })
}

export function restoreProduct(workspaceId, productId) {
  return request(`/workspaces/${workspaceId}/products/${productId}/restore`, {
    method: 'POST',
  })
}

export function createStockMovement(workspaceId, productId, data) {
  return request(`/workspaces/${workspaceId}/products/${productId}/stock`, {
    body: data,
    method: 'POST',
  })
}

export function listProductStockMovements(workspaceId, productId, options = {}) {
  const { limit = 20, page = 1 } = options

  return request(
    withQuery(`/workspaces/${workspaceId}/products/${productId}/stock-movements`, {
      limit,
      page,
    }),
  )
}
