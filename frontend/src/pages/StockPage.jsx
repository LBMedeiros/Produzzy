import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useQueryClient } from '@tanstack/react-query'
import ActionMenu from '../components/ui/ActionMenu'
import Badge from '../components/ui/Badge'
import Button from '../components/ui/Button'
import Card from '../components/ui/Card'
import DataTable from '../components/ui/DataTable'
import PageHeader from '../components/ui/PageHeader'
import ProductThumb from '../components/ui/ProductThumb'
import { productImageSrc } from '../lib/productImage'
import ModalPortal from '../components/ui/ModalPortal'
import Pagination from '../components/ui/Pagination'
import SelectMenu from '../components/ui/SelectMenu'
import StockLevel from '../components/ui/StockLevel'
import ReplenishmentCreationModal from '../components/replenishment/ReplenishmentCreationModal'
import ProductImportModal from '../components/stock/ProductImportModal'
import ProductLimitsModal from '../components/stock/ProductLimitsModal'
import StockRequestsPanel, {
  StockRequestCreateModal,
} from '../components/stock/StockRequests'
import { useAuth } from '../contexts/AuthContext'
import { useWorkspace } from '../contexts/WorkspaceContext'
import { formatRelativeTime } from '../lib/activity'
import { hasPendingLimits, isAboveMaximum } from '../lib/replenishment'
import {
  getFirstName,
  getWorkspaceRoleValue,
  replenishmentCreateRoles,
  stockRequestCreateRoles,
} from '../lib/formatters'
import { usePagination } from '../lib/pagination'
import {
  createCategory,
  deleteCategory,
  listCategories,
  restoreCategory,
  updateCategory,
} from '../services/categoryService'
import {
  createProduct,
  createStockMovement,
  deleteProduct,
  getProduct,
  listAllProducts,
  listProductStockMovements,
  removeProductImage,
  restoreProduct,
  updateProduct,
  uploadProductImage,
} from '../services/productService'
import { listWorkspaceStockMovements } from '../services/stockMovementService'
import {
  createReplenishment,
  listAllReplenishments,
} from '../services/replenishmentService'

// Chips with counts (docs/redesign Fase 3). "Abaixo do mínimo" excludes
// zeroed products, which have their own chip.
const STOCK_FILTERS = [
  { id: 'active', label: 'Todos', countKey: 'active' },
  { id: 'low-stock', label: 'Abaixo do mínimo', countKey: 'low' },
  { id: 'empty', label: 'Zerados', countKey: 'empty' },
  { id: 'above-max', label: 'Acima do máximo', countKey: 'above' },
  // Only shown while some product still lacks limits (created before them).
  { id: 'pending-limits', label: 'Limites pendentes', countKey: 'pending', hideWhenEmpty: true },
  { id: 'history', label: 'Histórico' },
  { id: 'deleted', label: 'Lixeira' },
]

function isLowStock(product) {
  return product.quantity > 0 && product.quantity < product.minimum_quantity
}

const emptyProductForm = {
  category: '',
  maximumQuantity: '',
  minimumQuantity: '',
  name: '',
  quantity: '0',
}

const emptyMovementForm = {
  movementType: 'entrada',
  quantity: '1',
  reason: '',
}

const emptyCategoryForm = {
  description: '',
  name: '',
}

const MOVEMENT_LABELS = {
  ajuste: 'Ajuste',
  entrada: 'Entrada',
  saida: 'Saída',
}

const MOVEMENT_TONES = {
  ajuste: 'neutral',
  entrada: 'success',
  saida: 'danger',
}

const MOVEMENTS_PAGE_LIMIT = 20
const WORKSPACE_MOVEMENTS_PAGE_LIMIT = 20
const PRODUCTS_PAGE_SIZE = 20
const PRODUCT_WRITE_ROLES = new Set(['owner', 'admin', 'manager'])
const STOCK_WRITE_ROLES = new Set(['owner', 'admin', 'manager', 'employee'])

function getFriendlyError(error) {
  if (error?.status === 403) {
    return 'Você não tem permissão para realizar esta ação.'
  }

  if (error?.status === 0) {
    return 'Não foi possível conectar ao servidor.'
  }

  return error?.message ?? 'Não foi possível concluir a ação.'
}

function getProductStatus(product) {
  if (!product.is_active) {
    return { label: 'Na lixeira', tone: 'muted' }
  }

  if (product.quantity === 0) {
    return { label: 'Zerado', tone: 'bad' }
  }

  if (product.quantity < product.minimum_quantity) {
    return { label: 'Abaixo do mínimo', tone: 'warn' }
  }

  if (isAboveMaximum(product)) {
    return { label: 'Acima do máximo', tone: 'info' }
  }

  if (hasPendingLimits(product)) {
    return { label: 'Limites pendentes', tone: 'muted' }
  }

  return { label: 'Em estoque', tone: 'ok' }
}

function formatDate(value) {
  if (!value) {
    return 'Sem data'
  }

  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    month: '2-digit',
  }).format(new Date(value))
}

function formatCompactDateTime(value) {
  if (!value) {
    return 'Sem data'
  }

  const date = new Date(value)
  const today = new Date()
  const isToday = date.toDateString() === today.toDateString()
  const time = new Intl.DateTimeFormat('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
  }).format(date)

  if (isToday) {
    return `Hoje, ${time}`
  }

  const day = new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
  }).format(date)

  return `${day}, ${time}`
}

function getMovementActorName(movement) {
  return (
    movement?.user_name ??
    movement?.user_email ??
    (movement?.source === 'system' ? 'Sistema' : 'Usuário não registrado')
  )
}

function formatMovementQuantity(movement) {
  if (!movement) {
    return '0'
  }

  if (movement.movement_type === 'entrada') {
    return `+${movement.quantity}`
  }

  if (movement.movement_type === 'saida') {
    return `-${movement.quantity}`
  }

  const difference = movement.quantity_after - movement.quantity_before

  if (difference > 0) {
    return `+${difference}`
  }

  return String(difference)
}

// "saída de 6 · há 1 h" (the actor is rendered before it).
function formatMovementSummary(movement) {
  const action =
    movement.movement_type === 'entrada'
      ? `entrada de ${movement.quantity}`
      : movement.movement_type === 'saida'
        ? `saída de ${movement.quantity}`
        : `ajuste para ${movement.quantity_after ?? movement.quantity}`

  return `${action} · ${formatRelativeTime(movement.created_at)}`
}

function formatLinkedProducts(count) {
  if (count === 0) {
    return 'Nenhum produto vinculado'
  }

  return count === 1 ? '1 produto vinculado' : `${count} produtos vinculados`
}

function formatProductsToUpdate(count) {
  if (count === 0) {
    return 'Nenhum produto ativo será atualizado.'
  }

  return count === 1
    ? '1 produto ativo será atualizado.'
    : `${count} produtos ativos serão atualizados.`
}

function formatProductsRemovedWithCategory(count) {
  if (count === 0) {
    return 'Nenhum produto aguardando restauração'
  }

  return count === 1
    ? '1 produto removido junto com a categoria'
    : `${count} produtos removidos junto com a categoria`
}

function uniqueReplenishmentsByProduct(items) {
  const seenProductIds = new Set()

  return items.filter((item) => {
    if (seenProductIds.has(item.product_id)) {
      return false
    }

    seenProductIds.add(item.product_id)
    return true
  })
}

function normalizeProductForm(product, categories) {
  const firstCategory = categories[0]?.name ?? ''

  if (!product) {
    return {
      ...emptyProductForm,
      category: firstCategory,
    }
  }

  return {
    category: product.category ?? firstCategory,
    maximumQuantity: product.maximum_quantity == null ? '' : String(product.maximum_quantity),
    // A product with pending limits starts blank, so both values get chosen.
    minimumQuantity:
      product.maximum_quantity == null || !product.minimum_quantity
        ? ''
        : String(product.minimum_quantity),
    name: product.name ?? '',
    quantity: String(product.quantity ?? 0),
  }
}

function StockPage({ navigationIntent, onNavigationIntentHandled }) {
  const { user } = useAuth()
  const { activeWorkspace } = useWorkspace()
  const workspaceId = activeWorkspace?.id
  const currentRole = getWorkspaceRoleValue(user, activeWorkspace)
  const canWriteProduct = PRODUCT_WRITE_ROLES.has(currentRole)
  const canMoveStock = STOCK_WRITE_ROLES.has(currentRole)
  const canCreateReplenishment = replenishmentCreateRoles.has(currentRole)
  // The Solicitante asks Operação to move stock instead of moving it.
  const canRequestMovement = stockRequestCreateRoles.has(currentRole)
  const queryClient = useQueryClient()
  const [requestProduct, setRequestProduct] = useState(null)

  const [products, setProducts] = useState([])
  // Every active product, kept for the chip counts whatever the filter.
  const [activeProducts, setActiveProducts] = useState([])
  const [categories, setCategories] = useState([])
  const [deletedCategories, setDeletedCategories] = useState([])
  const [activeFilter, setActiveFilter] = useState('active')
  const [categoryFilter, setCategoryFilter] = useState('all')
  const [searchTerm, setSearchTerm] = useState('')
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState('')
  const [successMessage, setSuccessMessage] = useState('')
  const [actionProductId, setActionProductId] = useState(null)
  const [readyReplenishments, setReadyReplenishments] = useState([])
  const [replenishmentProduct, setReplenishmentProduct] = useState(null)
  const [replenishmentError, setReplenishmentError] = useState('')
  const [isSavingReplenishment, setIsSavingReplenishment] = useState(false)

  const [productModal, setProductModal] = useState(null)
  const [productForm, setProductForm] = useState(emptyProductForm)
  const [productFormError, setProductFormError] = useState('')
  const [isSavingProduct, setIsSavingProduct] = useState(false)

  const [movementProduct, setMovementProduct] = useState(null)
  const [movementForm, setMovementForm] = useState(emptyMovementForm)
  const [movementError, setMovementError] = useState('')
  const [isMovingStock, setIsMovingStock] = useState(false)

  const [isCategoryModalOpen, setIsCategoryModalOpen] = useState(false)
  const [categoryAction, setCategoryAction] = useState('')
  const [isEditCategoriesOpen, setIsEditCategoriesOpen] = useState(false)
  const [isImportOpen, setIsImportOpen] = useState(false)
  const [isLimitsOpen, setIsLimitsOpen] = useState(false)
  const [categoryForm, setCategoryForm] = useState(emptyCategoryForm)
  const [categoryError, setCategoryError] = useState('')
  const [isSavingCategory, setIsSavingCategory] = useState(false)
  const [editingCategoryId, setEditingCategoryId] = useState(null)
  const [categoryEditForm, setCategoryEditForm] = useState(emptyCategoryForm)
  const [categoryEditError, setCategoryEditError] = useState('')
  const [isSavingCategoryEdit, setIsSavingCategoryEdit] = useState(false)
  const [categorySearchTerm, setCategorySearchTerm] = useState('')
  const [categoryProducts, setCategoryProducts] = useState([])
  const [deletedCategoryProducts, setDeletedCategoryProducts] = useState([])
  const [isLoadingCategoryProducts, setIsLoadingCategoryProducts] =
    useState(false)
  const [categoryManagerError, setCategoryManagerError] = useState('')
  const [categoryManagerSuccess, setCategoryManagerSuccess] = useState('')
  const [updateLinkedProducts, setUpdateLinkedProducts] = useState(false)
  const [deletingCategoryId, setDeletingCategoryId] = useState(null)
  const [restoringCategoryId, setRestoringCategoryId] = useState(null)
  const [categoryManagerView, setCategoryManagerView] = useState('active')

  const [workspaceMovements, setWorkspaceMovements] = useState([])
  const [historyPage, setHistoryPage] = useState(1)
  const [hasMoreHistory, setHasMoreHistory] = useState(false)
  const [isLoadingHistory, setIsLoadingHistory] = useState(false)
  const [isLoadingMoreHistory, setIsLoadingMoreHistory] = useState(false)
  const [historyError, setHistoryError] = useState('')

  const [isDetailOpen, setIsDetailOpen] = useState(false)
  const [detailProduct, setDetailProduct] = useState(null)
  const [isSavingImage, setIsSavingImage] = useState(false)
  const [imageError, setImageError] = useState('')
  const imageInputRef = useRef(null)
  const [isLoadingDetail, setIsLoadingDetail] = useState(false)
  const [detailError, setDetailError] = useState('')
  const [stockMovements, setStockMovements] = useState([])
  const [isLoadingMovements, setIsLoadingMovements] = useState(false)
  const [isLoadingMoreMovements, setIsLoadingMoreMovements] = useState(false)
  const [movementsPage, setMovementsPage] = useState(1)
  const [hasMoreMovements, setHasMoreMovements] = useState(false)
  const [movementsError, setMovementsError] = useState('')

  const loadWorkspaceHistory = useCallback(
    async (options = {}) => {
      if (!workspaceId) {
        return []
      }

      const page = options.page ?? 1
      const shouldAppend = options.append ?? false

      if (shouldAppend) {
        setIsLoadingMoreHistory(true)
      } else {
        setIsLoadingHistory(true)
      }
      setHistoryError('')

      try {
        const items = await listWorkspaceStockMovements(workspaceId, {
          limit: WORKSPACE_MOVEMENTS_PAGE_LIMIT,
          page,
        })

        setWorkspaceMovements((currentMovements) =>
          shouldAppend ? [...currentMovements, ...items] : items,
        )
        setHistoryPage(page)
        setHasMoreHistory(items.length === WORKSPACE_MOVEMENTS_PAGE_LIMIT)

        return items
      } catch (loadError) {
        setHistoryError(getFriendlyError(loadError))
        if (!shouldAppend) {
          setWorkspaceMovements([])
          setHasMoreHistory(false)
        }

        return []
      } finally {
        if (shouldAppend) {
          setIsLoadingMoreHistory(false)
        } else {
          setIsLoadingHistory(false)
        }
      }
    },
    [workspaceId],
  )

  const loadStockData = useCallback(async () => {
    if (!workspaceId) {
      return
    }

    setIsLoading(true)
    setError('')

    try {
      // Fetched in parallel. Each product already carries its latest movement
      // (`last_movement`), so no separate movements request is needed.
      const [categoryItems, readyItems, activeItems, deletedItems] =
        await Promise.all([
          listCategories(workspaceId),
          listAllReplenishments(workspaceId, {
            status: 'completed',
          }),
          listAllProducts(workspaceId, { status: 'active' }),
          activeFilter === 'deleted'
            ? listAllProducts(workspaceId, { status: 'deleted' })
            : Promise.resolve([]),
        ])
      setCategories(categoryItems)
      setReadyReplenishments(uniqueReplenishmentsByProduct(readyItems))
      setActiveProducts(activeItems)

      if (activeFilter === 'history') {
        setProducts([])
        await loadWorkspaceHistory({ page: 1 })
        return
      }

      const nextProducts =
        activeFilter === 'deleted'
          ? deletedItems
          : activeFilter === 'low-stock'
            ? activeItems.filter(isLowStock)
            : activeFilter === 'empty'
              ? activeItems.filter((product) => product.quantity === 0)
              : activeFilter === 'above-max'
                ? activeItems.filter(isAboveMaximum)
                : activeFilter === 'pending-limits'
                  ? activeItems.filter(hasPendingLimits)
                  : activeItems

      setProducts(nextProducts)
    } catch (loadError) {
      setError(getFriendlyError(loadError))
      setReadyReplenishments([])
    } finally {
      setIsLoading(false)
    }
  }, [activeFilter, loadWorkspaceHistory, workspaceId])

  const refreshCategories = useCallback(async () => {
    if (!workspaceId) {
      return []
    }

    const categoryItems = await listCategories(workspaceId)
    setCategories(categoryItems)

    return categoryItems
  }, [workspaceId])

  const loadDeletedCategories = useCallback(async () => {
    if (!workspaceId) {
      return []
    }

    try {
      const categoryItems = await listCategories(workspaceId, {
        status: 'deleted',
      })
      setDeletedCategories(categoryItems)

      return categoryItems
    } catch (loadError) {
      setCategoryManagerError(getFriendlyError(loadError))
      setDeletedCategories([])

      return []
    }
  }, [workspaceId])

  const loadCategoryProducts = useCallback(async () => {
    if (!workspaceId) {
      return []
    }

    setIsLoadingCategoryProducts(true)
    setCategoryManagerError('')

    try {
      const [activeProducts, deletedProducts] = await Promise.all([
        listAllProducts(workspaceId, {
          status: 'active',
        }),
        listAllProducts(workspaceId, {
          status: 'deleted',
        }),
      ])
      setCategoryProducts(activeProducts)
      setDeletedCategoryProducts(deletedProducts)

      return activeProducts
    } catch (loadError) {
      setCategoryManagerError(getFriendlyError(loadError))
      setCategoryProducts([])
      setDeletedCategoryProducts([])

      return []
    } finally {
      setIsLoadingCategoryProducts(false)
    }
  }, [workspaceId])

  const loadProductMovements = useCallback(
    async (productId, options = {}) => {
      if (!workspaceId || !productId) {
        return []
      }

      const page = options.page ?? 1
      const shouldAppend = options.append ?? false

      if (shouldAppend) {
        setIsLoadingMoreMovements(true)
      } else {
        setIsLoadingMovements(true)
      }
      setMovementsError('')

      try {
        const items = await listProductStockMovements(workspaceId, productId, {
          limit: MOVEMENTS_PAGE_LIMIT,
          page,
        })

        setStockMovements((currentMovements) =>
          shouldAppend ? [...currentMovements, ...items] : items,
        )
        setMovementsPage(page)
        setHasMoreMovements(items.length === MOVEMENTS_PAGE_LIMIT)

        return items
      } catch (loadError) {
        setMovementsError(getFriendlyError(loadError))
        if (!shouldAppend) {
          setStockMovements([])
          setHasMoreMovements(false)
        }

        return []
      } finally {
        if (shouldAppend) {
          setIsLoadingMoreMovements(false)
        } else {
          setIsLoadingMovements(false)
        }
      }
    },
    [workspaceId],
  )

  const loadProductDetail = useCallback(
    async (product, options = {}) => {
      if (!workspaceId) {
        return null
      }

      const productId = typeof product === 'object' ? product.id : product
      const includeDeleted =
        options.includeDeleted ??
        (activeFilter === 'deleted' ||
          (typeof product === 'object' && product.is_active === false))

      setIsDetailOpen(true)
      setDetailError('')
      setMovementsError('')
      setStockMovements([])
      setMovementsPage(1)
      setHasMoreMovements(false)

      if (typeof product === 'object') {
        setDetailProduct(product)
      }

      setIsLoadingDetail(true)

      try {
        const nextProduct = await getProduct(workspaceId, productId, {
          includeDeleted,
        })
        setDetailProduct(nextProduct)
        await loadProductMovements(productId, { page: 1 })

        return nextProduct
      } catch (loadError) {
        setDetailError(getFriendlyError(loadError))

        return null
      } finally {
        setIsLoadingDetail(false)
      }
    },
    [activeFilter, loadProductMovements, workspaceId],
  )

  // Stable opener for the stock-movement modal (used by the scanner intent).
  const openProductMovement = useCallback((product) => {
    setMovementProduct(product)
    setMovementForm(emptyMovementForm)
    setMovementError('')
  }, [])

  useEffect(() => {
    const timeoutId = window.setTimeout(() => {
      loadStockData()
    }, 0)

    return () => window.clearTimeout(timeoutId)
  }, [loadStockData])

  useEffect(() => {
    if (
      navigationIntent?.type !== 'replenishment-entry' ||
      navigationIntent.workspaceId !== workspaceId ||
      !navigationIntent.request
    ) {
      return
    }

    const replenishment = navigationIntent.request
    const timeoutId = window.setTimeout(() => {
      setMovementProduct({
        category: replenishment.product_category,
        id: replenishment.product_id,
        name: replenishment.product_name,
        replenishmentRequestId: replenishment.id,
      })
      setMovementForm({
        movementType: 'entrada',
        quantity: String(replenishment.quantity_needed),
        reason: `Entrada da reposição · ${
          replenishment.type === 'purchase' ? 'Compra' : 'Produção'
        }`,
      })
      setMovementError('')
      onNavigationIntentHandled?.()
    }, 0)

    return () => window.clearTimeout(timeoutId)
  }, [navigationIntent, onNavigationIntentHandled, workspaceId])

  useEffect(() => {
    if (
      navigationIntent?.type !== 'product-detail' ||
      navigationIntent.workspaceId !== workspaceId ||
      !navigationIntent.productId
    ) {
      return undefined
    }

    const timeoutId = window.setTimeout(async () => {
      setActiveFilter('active')
      setCategoryFilter('all')
      setSearchTerm('')
      await loadProductDetail(navigationIntent.productId, {
        includeDeleted: false,
      })
      onNavigationIntentHandled?.()
    }, 0)

    return () => window.clearTimeout(timeoutId)
  }, [
    loadProductDetail,
    navigationIntent,
    onNavigationIntentHandled,
    workspaceId,
  ])

  useEffect(() => {
    if (
      navigationIntent?.type !== 'product-movement' ||
      navigationIntent.workspaceId !== workspaceId ||
      !navigationIntent.productId
    ) {
      return undefined
    }

    const timeoutId = window.setTimeout(async () => {
      setActiveFilter('active')
      setCategoryFilter('all')
      setSearchTerm('')
      setError('')
      setSuccessMessage('')

      try {
        const product = await getProduct(workspaceId, navigationIntent.productId, {
          includeDeleted: false,
        })

        // Members who can't move stock only get the product detail.
        if (canMoveStock) {
          openProductMovement(product)
        } else {
          await loadProductDetail(product)
        }
      } catch (loadError) {
        setError(getFriendlyError(loadError))
      }

      onNavigationIntentHandled?.()
    }, 0)

    return () => window.clearTimeout(timeoutId)
  }, [
    canMoveStock,
    loadProductDetail,
    navigationIntent,
    onNavigationIntentHandled,
    openProductMovement,
    workspaceId,
  ])

  useEffect(() => {
    if (
      navigationIntent?.type !== 'stock-history' ||
      navigationIntent.workspaceId !== workspaceId
    ) {
      return undefined
    }

    const timeoutId = window.setTimeout(() => {
      setActiveFilter('history')
      setCategoryFilter('all')
      setSearchTerm('')
      onNavigationIntentHandled?.()
    }, 0)

    return () => window.clearTimeout(timeoutId)
  }, [navigationIntent, onNavigationIntentHandled, workspaceId])

  const filteredProducts = useMemo(() => {
    const normalizedSearch = searchTerm.trim().toLowerCase()

    return products.filter((product) => {
      const matchesSearch =
        !normalizedSearch ||
        product.name.toLowerCase().includes(normalizedSearch) ||
        product.category.toLowerCase().includes(normalizedSearch) ||
        String(product.id).includes(normalizedSearch)
      const matchesCategory =
        categoryFilter === 'all' || product.category === categoryFilter

      return matchesSearch && matchesCategory
    })
  }, [categoryFilter, products, searchTerm])

  const filterCounts = useMemo(
    () => ({
      active: activeProducts.length,
      empty: activeProducts.filter((product) => product.quantity === 0).length,
      low: activeProducts.filter(isLowStock).length,
      above: activeProducts.filter(isAboveMaximum).length,
      pending: activeProducts.filter(hasPendingLimits).length,
    }),
    [activeProducts],
  )

  const productListRef = useRef(null)
  const productPagination = usePagination(
    filteredProducts,
    PRODUCTS_PAGE_SIZE,
    `${workspaceId}-${activeFilter}-${categoryFilter}-${searchTerm.trim()}`,
    productListRef,
  )
  const pageProducts = productPagination.pageItems

  const filteredWorkspaceMovements = useMemo(() => {
    const normalizedSearch = searchTerm.trim().toLowerCase()

    if (!normalizedSearch) {
      return workspaceMovements
    }

    return workspaceMovements.filter((movement) => {
      const searchableText = [
        movement.product_name,
        movement.movement_type,
        movement.reason,
        movement.user_name,
        movement.user_email,
        String(movement.product_id),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()

      return searchableText.includes(normalizedSearch)
    })
  }, [searchTerm, workspaceMovements])

  const categoryProductCounts = useMemo(() => {
    return categoryProducts.reduce((counts, product) => {
      counts[product.category] = (counts[product.category] ?? 0) + 1
      return counts
    }, {})
  }, [categoryProducts])

  const deletedCategoryProductCounts = useMemo(() => {
    return deletedCategoryProducts.reduce((counts, product) => {
      if (product.deleted_by_category_id) {
        counts[product.deleted_by_category_id] =
          (counts[product.deleted_by_category_id] ?? 0) + 1
      }

      return counts
    }, {})
  }, [deletedCategoryProducts])

  const filteredManagedCategories = useMemo(() => {
    const normalizedSearch = categorySearchTerm.trim().toLowerCase()
    const managedCategories =
      categoryManagerView === 'deleted' ? deletedCategories : categories

    if (!normalizedSearch) {
      return managedCategories
    }

    return managedCategories.filter((category) =>
      [category.name, category.description]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(normalizedSearch),
    )
  }, [
    categories,
    categoryManagerView,
    categorySearchTerm,
    deletedCategories,
  ])

  const editingCategory =
    categories.find((category) => category.id === editingCategoryId) ?? null
  const isRenamingCategory =
    Boolean(editingCategory) &&
    categoryEditForm.name.trim() !== editingCategory.name

  function updateProductField(field, value) {
    setProductForm((currentForm) => ({
      ...currentForm,
      [field]: value,
    }))
  }

  function updateMovementField(field, value) {
    setMovementForm((currentForm) => ({
      ...currentForm,
      [field]: value,
    }))
  }

  function openCreateProduct() {
    setProductForm(normalizeProductForm(null, categories))
    setProductFormError('')
    setProductModal({ mode: 'create', product: null })
  }

  function openEditProduct(product) {
    setProductForm(normalizeProductForm(product, categories))
    setProductFormError('')
    setProductModal({ mode: 'edit', product })
  }

  function openMovementModal(product, options = {}) {
    const replenishment = options.replenishment

    setMovementProduct(product)
    setMovementForm(
      replenishment
        ? {
            movementType: 'entrada',
            quantity: String(replenishment.quantity_needed),
            reason: `Entrada da reposição · ${
              replenishment.type === 'purchase' ? 'Compra' : 'Produção'
            }`,
          }
        : emptyMovementForm,
    )
    setMovementError('')
  }

  function openReplenishmentModal(product) {
    setReplenishmentProduct(product)
    setReplenishmentError('')
    setSuccessMessage('')
  }

  function closeReplenishmentModal() {
    if (!isSavingReplenishment) {
      setReplenishmentProduct(null)
      setReplenishmentError('')
    }
  }

  async function handleCreateReplenishment(requestData) {
    if (!workspaceId || !replenishmentProduct) {
      return
    }

    setIsSavingReplenishment(true)
    setReplenishmentError('')
    setSuccessMessage('')

    try {
      // "Quem confirma inicia": already starts the need and assigns the
      // creator as responsible (see ProductionPage). A Solicitante cannot be
      // responsible, so their need stays open for the team to pick up.
      const startsAsResponsible = STOCK_WRITE_ROLES.has(currentRole)
      await createReplenishment(workspaceId, {
        product_id: replenishmentProduct.id,
        ...(startsAsResponsible ? { assigned_to_user_id: user?.id } : {}),
        ...requestData,
      })
      setReplenishmentProduct(null)
      setSuccessMessage(
        startsAsResponsible
          ? 'Reposição iniciada. Você é o responsável.'
          : 'Necessidade aberta. A equipe de estoque vai assumir.',
      )
      await loadStockData()
    } catch (createError) {
      setReplenishmentError(getFriendlyError(createError))
    } finally {
      setIsSavingReplenishment(false)
    }
  }

  function openReplenishmentEntry(replenishment) {
    openMovementModal(
      {
        category: replenishment.product_category,
        id: replenishment.product_id,
        name: replenishment.product_name,
        replenishmentRequestId: replenishment.id,
      },
      { replenishment },
    )
  }

  // Esc closes the detail panel (it no longer blocks the page on desktop).
  useEffect(() => {
    if (!isDetailOpen) {
      return undefined
    }

    function handleKeyDown(event) {
      if (event.key === 'Escape' && !movementProduct && !productModal) {
        closeDetail()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  })

  function closeDetail() {
    setIsDetailOpen(false)
    setDetailProduct(null)
    setDetailError('')
    setImageError('')
    setStockMovements([])
    setMovementsPage(1)
    setHasMoreMovements(false)
    setMovementsError('')
  }

  async function loadMoreMovements() {
    if (!detailProduct) {
      return
    }

    await loadProductMovements(detailProduct.id, {
      append: true,
      page: movementsPage + 1,
    })
  }

  async function loadMoreWorkspaceHistory() {
    await loadWorkspaceHistory({
      append: true,
      page: historyPage + 1,
    })
  }

  function openCreateCategoryModal() {
    setCategoryError('')
    setIsCategoryModalOpen(true)
  }

  function openEditCategoriesModal() {
    setEditingCategoryId(null)
    setCategoryEditForm(emptyCategoryForm)
    setCategoryEditError('')
    setCategorySearchTerm('')
    setCategoryManagerError('')
    setCategoryManagerSuccess('')
    setUpdateLinkedProducts(false)
    setCategoryManagerView('active')
    setIsEditCategoriesOpen(true)
    loadCategoryProducts()
    loadDeletedCategories()
  }

  function handleCategoryAction(action) {
    setCategoryAction('')

    if (action === 'create') {
      openCreateCategoryModal()
    }

    if (action === 'edit') {
      openEditCategoriesModal()
    }
  }

  function openEditCategory(category) {
    setEditingCategoryId(category.id)
    setCategoryEditForm({
      description: category.description ?? '',
      name: category.name ?? '',
    })
    setCategoryEditError('')
    setCategoryManagerSuccess('')
    setUpdateLinkedProducts(false)
  }

  async function handleSaveCategoryEdit(event) {
    event.preventDefault()

    if (!workspaceId || !editingCategoryId) {
      return
    }

    const nextName = categoryEditForm.name.trim()

    if (!nextName) {
      setCategoryEditError('Informe um nome válido para a categoria.')
      return
    }

    setIsSavingCategoryEdit(true)
    setCategoryEditError('')
    setCategoryManagerError('')
    setCategoryManagerSuccess('')

    const originalName = editingCategory?.name ?? ''
    const shouldRenameProducts =
      updateLinkedProducts && Boolean(originalName) && nextName !== originalName
    const linkedProducts = shouldRenameProducts
      ? categoryProducts.filter((product) => product.category === originalName)
      : []
    let categoryWasUpdated = false

    try {
      await updateCategory(workspaceId, editingCategoryId, {
        description: categoryEditForm.description.trim() || null,
        name: nextName,
      })
      categoryWasUpdated = true

      if (linkedProducts.length) {
        await Promise.all(
          linkedProducts.map((product) =>
            updateProduct(workspaceId, product.id, {
              category: nextName,
            }),
          ),
        )
      }

      await refreshCategories()
      await loadCategoryProducts()
      setProducts((currentProducts) =>
        currentProducts.map((product) =>
          shouldRenameProducts && product.category === originalName
            ? { ...product, category: nextName }
            : product,
        ),
      )
      setCategoryFilter((currentFilter) => {
        if (currentFilter !== originalName) {
          return currentFilter
        }

        return shouldRenameProducts ? nextName : 'all'
      })
      setEditingCategoryId(null)
      setCategoryEditForm(emptyCategoryForm)
      setUpdateLinkedProducts(false)
      setCategoryManagerSuccess(
        linkedProducts.length
          ? `Categoria atualizada e ${linkedProducts.length} ${
              linkedProducts.length === 1 ? 'produto vinculado' : 'produtos vinculados'
            } também ${
              linkedProducts.length === 1 ? 'foi atualizado' : 'foram atualizados'
            }.`
          : 'Categoria atualizada com sucesso.',
      )
    } catch (saveError) {
      if (categoryWasUpdated) {
        setCategoryEditError(
          'A categoria foi salva, mas não foi possível atualizar todos os produtos vinculados.',
        )
        await refreshCategories()
        await loadCategoryProducts()
        await loadStockData()
      } else {
        setCategoryEditError(getFriendlyError(saveError))
      }
    } finally {
      setIsSavingCategoryEdit(false)
    }
  }

  async function handleDeleteCategory(category) {
    if (!workspaceId) {
      return
    }

    const linkedProductsCount = categoryProductCounts[category.name] ?? 0

    setCategoryManagerError('')
    setCategoryManagerSuccess('')

    const shouldDelete = window.confirm(
      linkedProductsCount > 0
        ? `Esta categoria possui ${formatLinkedProducts(
            linkedProductsCount,
          ).toLowerCase()}. Ao continuar, a categoria e os produtos ativos vinculados a ela serão enviados para a lixeira. Você poderá restaurá-los depois. Deseja continuar?`
        : 'Tem certeza que deseja enviar esta categoria para a lixeira?',
    )

    if (!shouldDelete) {
      return
    }

    setDeletingCategoryId(category.id)

    try {
      await deleteCategory(workspaceId, category.id)
      const [remainingCategories] = await Promise.all([
        refreshCategories(),
        loadDeletedCategories(),
        loadCategoryProducts(),
        loadStockData(),
      ])

      setCategoryFilter((currentFilter) =>
        currentFilter === category.name ? 'all' : currentFilter,
      )
      setProductForm((currentForm) =>
        currentForm.category === category.name
          ? {
              ...currentForm,
              category: remainingCategories[0]?.name ?? '',
            }
          : currentForm,
      )
      setCategoryManagerSuccess(
        'Categoria enviada para a lixeira com sucesso.',
      )
    } catch (deleteError) {
      setCategoryManagerError(getFriendlyError(deleteError))
    } finally {
      setDeletingCategoryId(null)
    }
  }

  async function handleRestoreCategory(category) {
    if (!workspaceId) {
      return
    }

    setRestoringCategoryId(category.id)
    setCategoryManagerError('')
    setCategoryManagerSuccess('')

    try {
      const restoreResult = await restoreCategory(workspaceId, category.id)
      const [activeCategories] = await Promise.all([
        refreshCategories(),
        loadDeletedCategories(),
        loadCategoryProducts(),
        loadStockData(),
      ])

      setProductForm((currentForm) =>
        currentForm.category
          ? currentForm
          : {
              ...currentForm,
              category: activeCategories[0]?.name ?? '',
            },
      )
      setCategoryManagerSuccess(
        restoreResult.skipped_products_count > 0
          ? `Categoria restaurada. ${restoreResult.skipped_products_count} ${
              restoreResult.skipped_products_count === 1
                ? 'produto não foi restaurado'
                : 'produtos não foram restaurados'
            } por conflito de nome.`
          : 'Categoria restaurada com sucesso.',
      )
    } catch (restoreError) {
      setCategoryManagerError(
        restoreError?.message ===
          'Another active category with this name already exists in this workspace.'
          ? 'Já existe uma categoria ativa com esse nome neste workspace.'
          : getFriendlyError(restoreError),
      )
    } finally {
      setRestoringCategoryId(null)
    }
  }

  async function handleSaveProduct(event) {
    event.preventDefault()

    if (!workspaceId || !productModal) {
      return
    }

    if (!productForm.name.trim()) {
      setProductFormError('Informe o nome do produto.')
      return
    }

    if (!productForm.category) {
      setProductFormError('Crie ou selecione uma categoria antes de salvar.')
      return
    }

    if (productModal.mode === 'create') {
      const initialQuantity = Number(productForm.quantity)
      if (
        productForm.quantity === '' ||
        Number.isNaN(initialQuantity) ||
        initialQuantity < 0
      ) {
        setProductFormError('Informe uma quantidade inicial válida (0 ou mais).')
        return
      }
    }

    const minimumQuantity = Number(productForm.minimumQuantity)
    if (
      productForm.minimumQuantity === '' ||
      !Number.isInteger(minimumQuantity) ||
      minimumQuantity < 1
    ) {
      setProductFormError('Informe o estoque mínimo (1 ou mais).')
      return
    }

    const maximumQuantity = Number(productForm.maximumQuantity)
    if (productForm.maximumQuantity === '' || !Number.isInteger(maximumQuantity)) {
      setProductFormError('Informe o estoque máximo.')
      return
    }

    if (maximumQuantity <= minimumQuantity) {
      setProductFormError('O estoque máximo deve ser maior que o estoque mínimo.')
      return
    }

    setIsSavingProduct(true)
    setProductFormError('')
    setSuccessMessage('')

    try {
      const payload = {
        category: productForm.category,
        maximum_quantity: maximumQuantity,
        minimum_quantity: minimumQuantity,
        name: productForm.name.trim(),
      }
      const editedProductId = productModal.product?.id

      if (productModal.mode === 'create') {
        await createProduct(workspaceId, {
          ...payload,
          quantity: Number(productForm.quantity),
        })
        setSuccessMessage('Produto criado com sucesso.')
      } else {
        await updateProduct(workspaceId, productModal.product.id, payload)
        setSuccessMessage('Produto atualizado com sucesso.')
      }

      setProductModal(null)
      setProductForm(emptyProductForm)
      await loadStockData()

      if (
        productModal.mode === 'edit' &&
        isDetailOpen &&
        detailProduct?.id === editedProductId
      ) {
        await loadProductDetail(editedProductId, {
          includeDeleted: detailProduct.is_active === false,
        })
      }
    } catch (saveError) {
      setProductFormError(getFriendlyError(saveError))
    } finally {
      setIsSavingProduct(false)
    }
  }

  async function handleCreateCategory(event) {
    event.preventDefault()

    if (!workspaceId) {
      return
    }

    if (!categoryForm.name.trim()) {
      setCategoryError('Informe o nome da categoria.')
      return
    }

    setIsSavingCategory(true)
    setCategoryError('')
    setSuccessMessage('')

    try {
      const createdCategory = await createCategory(workspaceId, {
        description: categoryForm.description.trim() || null,
        name: categoryForm.name.trim(),
      })

      await refreshCategories()
      setProductForm((currentForm) => ({
        ...currentForm,
        category: createdCategory.name,
      }))
      setCategoryForm(emptyCategoryForm)
      setIsCategoryModalOpen(false)
      setSuccessMessage('Categoria criada com sucesso.')
    } catch (saveError) {
      setCategoryError(getFriendlyError(saveError))
    } finally {
      setIsSavingCategory(false)
    }
  }

  async function handleMoveStock(event) {
    event.preventDefault()

    if (!workspaceId || !movementProduct) {
      return
    }

    const movementQuantity = Number(movementForm.quantity)
    if (!Number.isInteger(movementQuantity) || movementQuantity < 1) {
      setMovementError('Informe uma quantidade inteira maior que zero.')
      return
    }

    setIsMovingStock(true)
    setMovementError('')
    setSuccessMessage('')

    try {
      const movedProductId = movementProduct.id
      const replenishmentRequestId =
        movementProduct.replenishmentRequestId ?? null

      await createStockMovement(workspaceId, movedProductId, {
        movement_type: movementForm.movementType,
        quantity: Number(movementForm.quantity),
        reason: movementForm.reason.trim() || null,
        replenishment_request_id: replenishmentRequestId,
      })

      setMovementProduct(null)
      setMovementForm(emptyMovementForm)
      setSuccessMessage(
        replenishmentRequestId
          ? 'Entrada registrada e reposição marcada como estocada.'
          : 'Movimentação registrada com sucesso.',
      )
      await loadStockData()

      if (isDetailOpen && detailProduct?.id === movedProductId) {
        await loadProductDetail(movedProductId, {
          includeDeleted: detailProduct.is_active === false,
        })
      }
    } catch (moveError) {
      setMovementError(getFriendlyError(moveError))
    } finally {
      setIsMovingStock(false)
    }
  }

  async function handleDeleteProduct(product) {
    if (!workspaceId) {
      return
    }

    const shouldDelete = window.confirm(
      `Enviar "${product.name}" para a lixeira?`,
    )

    if (!shouldDelete) {
      return
    }

    setActionProductId(product.id)
    setError('')
    setSuccessMessage('')

    try {
      await deleteProduct(workspaceId, product.id)
      setSuccessMessage('Produto enviado para a lixeira.')
      await loadStockData()

      if (isDetailOpen && detailProduct?.id === product.id) {
        await loadProductDetail(product.id, {
          includeDeleted: true,
        })
      }
    } catch (deleteError) {
      setError(getFriendlyError(deleteError))
    } finally {
      setActionProductId(null)
    }
  }

  async function handleRestoreProduct(product) {
    if (!workspaceId) {
      return
    }

    setActionProductId(product.id)
    setError('')
    setSuccessMessage('')

    try {
      await restoreProduct(workspaceId, product.id)
      setSuccessMessage('Produto restaurado com sucesso.')
      await loadStockData()

      if (isDetailOpen && detailProduct?.id === product.id) {
        await loadProductDetail(product.id)
      }
    } catch (restoreError) {
      setError(getFriendlyError(restoreError))
    } finally {
      setActionProductId(null)
    }
  }

  function shouldShowReplenishmentAction(product) {
    return Boolean(
      canCreateReplenishment &&
        product.is_active &&
        product.quantity < product.minimum_quantity,
    )
  }

  function handleSecondaryProductAction(product, action) {
    if (action === 'movement') {
      openMovementModal(product)
    }

    if (action === 'request') {
      setSuccessMessage('')
      setRequestProduct(product)
    }

    if (action === 'replenish') {
      openReplenishmentModal(product)
    }

    if (action === 'edit') {
      openEditProduct(product)
    }

    if (action === 'history') {
      loadProductDetail(product)
    }

    if (action === 'delete') {
      handleDeleteProduct(product)
    }

    if (action === 'restore') {
      handleRestoreProduct(product)
    }
  }

  // Product photo (detail drawer): upload, replace or remove, then reflect
  // the new URL in the open drawer and in the list without a full reload.
  async function handleProductImageChange(file) {
    if (!file || !detailProduct) {
      return
    }

    setIsSavingImage(true)
    setImageError('')

    try {
      const updated = await uploadProductImage(workspaceId, detailProduct.id, file)
      applyProductImage(updated)
      setSuccessMessage('Foto do produto atualizada.')
    } catch (uploadError) {
      setImageError(getFriendlyError(uploadError))
    } finally {
      setIsSavingImage(false)

      if (imageInputRef.current) {
        imageInputRef.current.value = ''
      }
    }
  }

  async function handleRemoveProductImage() {
    if (!detailProduct) {
      return
    }

    setIsSavingImage(true)
    setImageError('')

    try {
      const updated = await removeProductImage(workspaceId, detailProduct.id)
      applyProductImage(updated)
      setSuccessMessage('Foto do produto removida.')
    } catch (removeError) {
      setImageError(getFriendlyError(removeError))
    } finally {
      setIsSavingImage(false)
    }
  }

  function applyProductImage(updated) {
    setDetailProduct((current) =>
      current?.id === updated.id ? { ...current, image_url: updated.image_url } : current,
    )
    setProducts((currentProducts) =>
      currentProducts.map((product) =>
        product.id === updated.id ? { ...product, image_url: updated.image_url } : product,
      ),
    )
  }

  function renderCompactProductName(product, options = {}) {
    return (
      <button
        className={`product-cell product-cell--button product-cell--compact product-cell--with-thumb${
          isDetailOpen && detailProduct?.id === product.id ? ' is-selected' : ''
        }`}
        type="button"
        onClick={() => loadProductDetail(product, options)}
      >
        <ProductThumb name={product.name} src={product.image_url} />
        <strong>{product.name}</strong>
        <span>{product.category} · ID {product.id}</span>
      </button>
    )
  }

  function renderLatestMovement(product) {
    const movement = product.last_movement

    if (!movement) {
      return <span className="last-movement-cell__empty">Sem movimentação</span>
    }

    return (
      <p className="last-movement-cell">
        <b>{getFirstName(getMovementActorName(movement))}</b> ·{' '}
        {formatMovementSummary(movement)}
      </p>
    )
  }

  function getActiveProductActionItems(product, options = {}) {
    return [
      canMoveStock && options.includeMovement
        ? {
            id: 'movement',
            label: 'Movimentar estoque',
            onClick: () => handleSecondaryProductAction(product, 'movement'),
          }
        : null,
      canRequestMovement && options.includeRequest
        ? {
            id: 'request',
            label: 'Solicitar movimentação',
            onClick: () => handleSecondaryProductAction(product, 'request'),
          }
        : null,
      shouldShowReplenishmentAction(product)
        ? {
            id: 'replenish',
            label: 'Repor estoque',
            onClick: () => handleSecondaryProductAction(product, 'replenish'),
          }
        : null,
      canWriteProduct
        ? {
            id: 'edit',
            label: 'Editar produto',
            onClick: () => handleSecondaryProductAction(product, 'edit'),
          }
        : null,
      {
        id: 'history',
        label: 'Ver histórico',
        onClick: () => handleSecondaryProductAction(product, 'history'),
      },
      canWriteProduct
        ? {
            destructive: true,
            disabled: actionProductId === product.id,
            id: 'delete',
            label: 'Remover produto',
            onClick: () => handleSecondaryProductAction(product, 'delete'),
            separatorBefore: true,
          }
        : null,
    ]
  }

  function renderActiveProductActions(product, options = {}) {
    const showMoveButton = canMoveStock && !options.compact
    const showRequestButton = canRequestMovement && !options.compact

    return (
      <div className="stock-product-actions">
        {showMoveButton ? (
          <Button
            onClick={() => handleSecondaryProductAction(product, 'movement')}
            size="sm"
            variant="secondary"
          >
            Movimentar
          </Button>
        ) : null}
        {showRequestButton ? (
          <Button
            onClick={() => handleSecondaryProductAction(product, 'request')}
            size="sm"
            variant="secondary"
          >
            Solicitar
          </Button>
        ) : null}
        <ActionMenu
          items={getActiveProductActionItems(product, {
            includeMovement: !showMoveButton,
            includeRequest: !showRequestButton,
          })}
          label={`Ações de ${product.name}`}
        />
      </div>
    )
  }

  function renderDeletedProductActions(product) {
    return (
      <div className="stock-product-actions">
        <ActionMenu
          items={[
            {
              id: 'history',
              label: 'Ver histórico',
              onClick: () => handleSecondaryProductAction(product, 'history'),
            },
            canWriteProduct
              ? {
                  disabled: actionProductId === product.id,
                  id: 'restore',
                  label: 'Restaurar produto',
                  onClick: () => handleSecondaryProductAction(product, 'restore'),
                }
              : null,
          ]}
          label={`Ações de ${product.name}`}
        />
      </div>
    )
  }

  // Phone list (< 640px): name, status pill and level with "repor N".
  function renderProductRow(product) {
    const status = getProductStatus(product)
    const isDeleted = activeFilter === 'deleted'

    return (
      <li className="stock-row" key={product.id}>
        <div className="stock-row__top">
          {renderCompactProductName(product, { includeDeleted: isDeleted })}
          <Badge tone={status.tone}>{status.label}</Badge>
          {isDeleted
            ? renderDeletedProductActions(product)
            : renderActiveProductActions(product, { compact: true })}
        </div>
        <StockLevel
          maximum={product.maximum_quantity}
          minimum={product.minimum_quantity}
          quantity={product.quantity}
          showReplenish={!isDeleted}
        />
      </li>
    )
  }

  const historyColumns = [
    {
      key: 'product_name',
      label: 'Produto',
      render: (movement) => (
        <div className="product-cell">
          <strong>{movement.product_name ?? `Produto #${movement.product_id}`}</strong>
          <span>{formatCompactDateTime(movement.created_at)}</span>
        </div>
      ),
    },
    {
      key: 'movement_type',
      label: 'Movimento',
      render: (movement) => (
        <div className="movement-summary-cell">
          <Badge tone={MOVEMENT_TONES[movement.movement_type] ?? 'neutral'}>
            {MOVEMENT_LABELS[movement.movement_type] ?? movement.movement_type}
          </Badge>
          <strong>{formatMovementQuantity(movement)} unidades</strong>
          <span>
            {movement.quantity_before} → {movement.quantity_after}
          </span>
        </div>
      ),
    },
    {
      key: 'user',
      label: 'Realizado por',
      render: (movement) => (
        <div className="movement-user-cell">
          <strong>{getMovementActorName(movement)}</strong>
          {movement.user_email && movement.user_name ? (
            <span>{movement.user_email}</span>
          ) : null}
        </div>
      ),
    },
    {
      key: 'reason',
      label: 'Motivo',
      render: (movement) => movement.reason || 'Sem observação',
    },
  ]

  const columns = [
    {
      key: 'name',
      label: 'Produto',
      render: (product) =>
        renderCompactProductName(product, {
          includeDeleted: activeFilter === 'deleted',
        }),
    },
    {
      className: 'cell-level',
      key: 'level',
      label: 'Nível',
      render: (product) => (
        <StockLevel
          maximum={product.maximum_quantity}
          minimum={product.minimum_quantity}
          quantity={product.quantity}
        />
      ),
    },
    {
      key: 'status',
      label: 'Status',
      render: (product) => {
        const status = getProductStatus(product)

        return <Badge tone={status.tone}>{status.label}</Badge>
      },
    },
    {
      className: 'cell-last',
      key: 'updated_at',
      label: 'Último movimento',
      render: renderLatestMovement,
    },
    {
      className: 'cell-actions',
      key: 'actions',
      label: 'Ações',
      render: (product) =>
        activeFilter === 'deleted' ? (
          renderDeletedProductActions(product)
        ) : (
          renderActiveProductActions(product)
        ),
    },
  ]

  return (
    <div className={`page-stack${isDetailOpen ? ' page-stack--with-detail' : ''}`}>
      <PageHeader
        actions={
          canWriteProduct ? (
          <>
            <SelectMenu
              ariaLabel="Ações de categorias"
              className="category-action-select"
              onChange={handleCategoryAction}
              placeholder="Categorias"
              options={[
                { label: 'Nova categoria', value: 'create' },
                { label: 'Editar categorias', value: 'edit' },
              ]}
              value={categoryAction}
            />
            <Button onClick={() => setIsLimitsOpen(true)} variant="secondary">
              Definir limites
            </Button>
            <Button onClick={() => setIsImportOpen(true)} variant="secondary">
              Importar planilha
            </Button>
            <Button icon="+" onClick={openCreateProduct}>
              Novo produto
            </Button>
          </>
          ) : null
        }
        subtitle="Gerencie produtos, categorias e quantidades do workspace"
        title="Estoque"
      />

      {readyReplenishments.length ? (
        <section aria-labelledby="ready-title" className="stock-ready">
          <p className="stock-ready__title" id="ready-title">
            <i aria-hidden="true" className="status-dot status-dot--ok" />
            {readyReplenishments.length === 1
              ? '1 reposição pronta para estocar'
              : `${readyReplenishments.length} reposições prontas para estocar`}
          </p>
          <ul className="stock-ready__list">
            {readyReplenishments.map((replenishment) => (
              <li className="stock-ready__item" key={replenishment.id}>
                <div>
                  <strong>{replenishment.product_name}</strong>
                  <span>
                    {replenishment.type === 'purchase' ? 'Compra' : 'Produção'} ·{' '}
                    {replenishment.quantity_needed} un. previstas
                  </span>
                </div>
                {canMoveStock ? (
                  <Button
                    onClick={() => openReplenishmentEntry(replenishment)}
                    size="sm"
                  >
                    Estocar
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <StockRequestsPanel
        currentUserId={user?.id}
        onStockChanged={loadStockData}
        role={currentRole}
        workspaceId={workspaceId}
      />

      <Card className="stock-panel">
        <div className="stock-toolbar">
          <label className="stock-search">
            <input
              type="search"
              onChange={(event) => setSearchTerm(event.target.value)}
              placeholder={
                activeFilter === 'history'
                  ? 'Buscar por produto, usuário, tipo ou motivo'
                  : 'Buscar por nome, categoria ou ID'
              }
              value={searchTerm}
            />
          </label>
          <SelectMenu
            ariaLabel="Filtrar por categoria"
            disabled={activeFilter === 'history'}
            onChange={setCategoryFilter}
            options={[
              { label: 'Todas as categorias', value: 'all' },
              ...categories.map((category) => ({
                label: category.name,
                value: category.name,
              })),
            ]}
            value={categoryFilter}
          />
        </div>

        <div className="filters-row" aria-label="Filtros de estoque">
          {STOCK_FILTERS.filter(
            (filter) => !filter.hideWhenEmpty || filterCounts[filter.countKey] > 0,
          ).map((filter) => (
            <button
              className={`filter-pill ${
                activeFilter === filter.id ? 'is-active' : ''
              }`}
              key={filter.id}
              type="button"
              aria-pressed={activeFilter === filter.id}
              onClick={() => setActiveFilter(filter.id)}
            >
              {filter.label}
              {filter.countKey ? (
                <span className="filter-pill__count">
                  {filterCounts[filter.countKey]}
                </span>
              ) : null}
            </button>
          ))}
        </div>

        {successMessage ? (
          <p className="stock-feedback stock-feedback--success">{successMessage}</p>
        ) : null}
        {error ? <p className="stock-feedback stock-feedback--error">{error}</p> : null}

        {isLoading ? (
          <div className="stock-loading">
            {activeFilter === 'history'
              ? 'Carregando histórico...'
              : 'Carregando estoque...'}
          </div>
        ) : activeFilter === 'history' ? (
          <>
            {historyError ? (
              <p className="stock-feedback stock-feedback--error">{historyError}</p>
            ) : null}
            {filteredWorkspaceMovements.length ? (
              <>
                <DataTable
                  columns={historyColumns}
                  rows={filteredWorkspaceMovements}
                />
                {hasMoreHistory ? (
                  <button
                    className="load-more-button"
                    disabled={isLoadingMoreHistory || isLoadingHistory}
                    type="button"
                    onClick={loadMoreWorkspaceHistory}
                  >
                    {isLoadingMoreHistory
                      ? 'Carregando histórico...'
                      : 'Carregar mais'}
                  </button>
                ) : null}
              </>
            ) : (
              <div className="stock-empty">
                <h2>Nenhuma movimentação encontrada</h2>
                <p>
                  As entradas, saídas e ajustes do workspace aparecerão aqui.
                </p>
              </div>
            )}
          </>
        ) : filteredProducts.length ? (
          <div className="stock-product-list" ref={productListRef}>
            <div className="stock-product-table">
              <DataTable columns={columns} rows={pageProducts} />
            </div>
            <ul className="stock-rows">
              {pageProducts.map((product) => renderProductRow(product))}
            </ul>
            <Pagination
              itemLabel="produtos"
              onPageChange={productPagination.setPage}
              page={productPagination.page}
              pageSize={productPagination.pageSize}
              totalItems={productPagination.totalItems}
            />
          </div>
        ) : (
          <div className="stock-empty">
            <h2>Nenhum produto encontrado</h2>
            <p>
              {activeFilter === 'deleted'
                ? 'A lixeira está vazia para este workspace.'
                : 'Crie um produto ou ajuste os filtros para visualizar o estoque.'}
            </p>
            {activeFilter !== 'deleted' ? (
              <Button onClick={openCreateProduct} variant="secondary">
                Criar produto
              </Button>
            ) : null}
          </div>
        )}
      </Card>

      {/* Portal'd to <body>: an animated ancestor would otherwise trap the
          fixed panel and make it scroll with the page. No scroll lock, so the
          list stays usable while it is open. */}
      {isDetailOpen ? createPortal(
        <div className="drawer-backdrop" role="presentation">
          <aside
            className="product-detail-drawer"
            role="dialog"
            aria-modal="true"
            aria-label="Detalhe do produto"
          >
            <div className="product-detail-drawer__header">
              <div>
                <span>Detalhe do produto</span>
                <h2>{detailProduct?.name ?? 'Carregando produto...'}</h2>
              </div>
              <button
                aria-label="Fechar detalhe"
                className="icon-button"
                type="button"
                onClick={closeDetail}
              >
                x
              </button>
            </div>

            {isLoadingDetail && !detailProduct ? (
              <div className="stock-loading">Carregando detalhe...</div>
            ) : detailError ? (
              <p className="stock-feedback stock-feedback--error">{detailError}</p>
            ) : detailProduct ? (
              <>
                <section className="product-photo" aria-label="Foto do produto">
                  {detailProduct.image_url ? (
                    <img
                      alt={`Foto de ${detailProduct.name}`}
                      className="product-photo__image"
                      src={productImageSrc(detailProduct.image_url, 360, { fit: 'contain' })}
                    />
                  ) : (
                    <div className="product-photo__empty">
                      <ProductThumb name={detailProduct.name} size={56} />
                      <span>
                        {canWriteProduct && detailProduct.is_active
                          ? 'Adicione uma foto para a equipe reconhecer o produto.'
                          : 'Este produto ainda não tem foto.'}
                      </span>
                    </div>
                  )}
                  {canWriteProduct && detailProduct.is_active ? (
                    <div className="product-photo__actions">
                      <input
                        accept="image/jpeg,image/png,image/webp"
                        className="visually-hidden"
                        onChange={(event) => handleProductImageChange(event.target.files?.[0])}
                        ref={imageInputRef}
                        tabIndex={-1}
                        type="file"
                      />
                      <Button
                        disabled={isSavingImage}
                        onClick={() => imageInputRef.current?.click()}
                        size="sm"
                        variant="secondary"
                      >
                        {isSavingImage
                          ? 'Enviando...'
                          : detailProduct.image_url
                            ? 'Trocar foto'
                            : 'Adicionar foto'}
                      </Button>
                      {detailProduct.image_url ? (
                        <Button
                          className="product-photo__remove"
                          disabled={isSavingImage}
                          onClick={handleRemoveProductImage}
                          size="sm"
                          variant="secondary"
                        >
                          Remover foto
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                  {imageError ? <p className="form-error">{imageError}</p> : null}
                </section>

                <div className="product-detail-drawer__title">
                  <Badge tone={getProductStatus(detailProduct).tone}>
                    {getProductStatus(detailProduct).label}
                  </Badge>
                  <span>ID {detailProduct.id}</span>
                </div>

                <div className="product-detail-metrics">
                  <div>
                    <span>Quantidade atual</span>
                    <strong>{detailProduct.quantity}</strong>
                  </div>
                  <div>
                    <span>Mínimo / máximo</span>
                    <strong>
                      {detailProduct.maximum_quantity == null
                        ? 'Limites pendentes'
                        : `${detailProduct.minimum_quantity} / ${detailProduct.maximum_quantity}`}
                    </strong>
                  </div>
                  <div>
                    <span>Categoria</span>
                    <strong>{detailProduct.category}</strong>
                  </div>
                </div>

                <div className="product-detail-meta">
                  <div>
                    <span>Criado em</span>
                    <strong>{formatDate(detailProduct.created_at)}</strong>
                  </div>
                  <div>
                    <span>Atualizado em</span>
                    <strong>{formatDate(detailProduct.updated_at)}</strong>
                  </div>
                  {!detailProduct.is_active ? (
                    <>
                      <div>
                        <span>Removido em</span>
                        <strong>{formatDate(detailProduct.deleted_at)}</strong>
                      </div>
                      <div>
                        <span>Removido por</span>
                        <strong>
                          {detailProduct.deleted_by_user_id
                            ? `Usuário #${detailProduct.deleted_by_user_id}`
                            : 'Não informado'}
                        </strong>
                      </div>
                    </>
                  ) : null}
                </div>

                <section className="product-detail-actions">
                  <h3>Ações rápidas</h3>
                  <div className="workspace-form__actions">
                    {detailProduct.is_active ? (
                      <>
                        {canMoveStock ? (
                          <Button
                            onClick={() => openMovementModal(detailProduct)}
                            variant="secondary"
                          >
                            Movimentar estoque
                          </Button>
                        ) : null}
                        {canRequestMovement ? (
                          <Button
                            onClick={() => handleSecondaryProductAction(detailProduct, 'request')}
                            variant="secondary"
                          >
                            Solicitar movimentação
                          </Button>
                        ) : null}
                        {canWriteProduct ? (
                          <>
                            <Button
                              onClick={() => openEditProduct(detailProduct)}
                              variant="secondary"
                            >
                              Editar produto
                            </Button>
                            <Button
                              disabled={actionProductId === detailProduct.id}
                              onClick={() => handleDeleteProduct(detailProduct)}
                              variant="secondary"
                            >
                              Enviar para lixeira
                            </Button>
                          </>
                        ) : null}
                        {!canMoveStock && !canWriteProduct && !canRequestMovement ? (
                          <p className="product-detail-actions__hint">
                            Você pode consultar o histórico deste produto.
                          </p>
                        ) : null}
                      </>
                    ) : (
                      <>
                        {canWriteProduct ? (
                          <Button
                            disabled={actionProductId === detailProduct.id}
                            onClick={() => handleRestoreProduct(detailProduct)}
                          >
                            Restaurar produto
                          </Button>
                        ) : (
                          <p className="product-detail-actions__hint">
                            Produto na lixeira. Você pode consultar o histórico.
                          </p>
                        )}
                      </>
                    )}
                  </div>
                </section>

                <section className="product-movements">
                  <div className="product-movements__header">
                    <div>
                      <h3>Histórico de movimentações</h3>
                      <p>
                        {stockMovements.length
                          ? `Mostrando ${stockMovements.length} movimentações`
                          : 'Entradas, saídas e ajustes registrados no workspace.'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => loadProductMovements(detailProduct.id, { page: 1 })}
                    >
                      Atualizar
                    </button>
                  </div>

                  {isLoadingMovements ? (
                    <div className="stock-loading">Carregando movimentações...</div>
                  ) : movementsError ? (
                    <p className="stock-feedback stock-feedback--error">
                      {movementsError}
                    </p>
                  ) : stockMovements.length ? (
                    <div className="movement-list">
                      {stockMovements.map((movement) => (
                        <article className="movement-item" key={movement.id}>
                          <div className="movement-item__top">
                            <Badge
                              tone={
                                MOVEMENT_TONES[movement.movement_type] ?? 'neutral'
                              }
                            >
                              {MOVEMENT_LABELS[movement.movement_type] ??
                                movement.movement_type}
                            </Badge>
                            <strong>{formatMovementQuantity(movement)} unidades</strong>
                          </div>
                          <div className="movement-item__numbers">
                            <div>
                              <span>Antes</span>
                              <strong>{movement.quantity_before}</strong>
                            </div>
                            <div>
                              <span>Depois</span>
                              <strong>{movement.quantity_after}</strong>
                            </div>
                            <div>
                              <span>Data</span>
                              <strong>{formatCompactDateTime(movement.created_at)}</strong>
                            </div>
                          </div>
                          <div className="movement-item__meta">
                            <div>
                              <span>Realizado por</span>
                              <p>{getMovementActorName(movement)}</p>
                            </div>
                            <div>
                              <span>Motivo</span>
                              <p>{movement.reason || 'Sem observação.'}</p>
                            </div>
                          </div>
                        </article>
                      ))}
                    </div>
                  ) : (
                    <div className="stock-empty">
                      <h2>Nenhuma movimentação registrada ainda.</h2>
                      <p>
                        Movimente o estoque deste produto para começar o histórico.
                      </p>
                    </div>
                  )}

                  {hasMoreMovements && !isLoadingMovements ? (
                    <button
                      className="load-more-button"
                      disabled={isLoadingMoreMovements}
                      type="button"
                      onClick={loadMoreMovements}
                    >
                      {isLoadingMoreMovements ? 'Carregando histórico...' : 'Carregar mais'}
                    </button>
                  ) : null}
                </section>
              </>
            ) : null}
          </aside>
        </div>,
        document.body,
      ) : null}

      {productModal ? (
        <ModalPortal>
        <div className="modal-backdrop" role="presentation">
          <section className="workspace-modal stock-modal" role="dialog" aria-modal="true">
            <div className="workspace-modal__header">
              <div>
                <span>Produto</span>
                <h2>
                  {productModal.mode === 'create' ? 'Novo produto' : 'Editar produto'}
                </h2>
              </div>
              <button
                aria-label="Fechar modal"
                className="icon-button"
                type="button"
                onClick={() => setProductModal(null)}
              >
                x
              </button>
            </div>

            <form className="stock-form" noValidate onSubmit={handleSaveProduct}>
              <label>
                Nome
                <input
                  maxLength="100"
                  onChange={(event) => updateProductField('name', event.target.value)}
                  placeholder="Camiseta algodão premium"
                  required
                  value={productForm.name}
                />
              </label>

              <label>
                Categoria
                <SelectMenu
                  ariaLabel="Categoria"
                  disabled={!categories.length}
                  onChange={(value) => updateProductField('category', value)}
                  options={
                    categories.length
                      ? categories.map((category) => ({
                          label: category.name,
                          value: category.name,
                        }))
                      : [
                          {
                            disabled: true,
                            label: 'Crie uma categoria primeiro',
                            value: '',
                          },
                        ]
                  }
                  portal
                  value={productForm.category}
                />
              </label>

              {productModal.mode === 'create' ? (
                <label>
                  Quantidade inicial
                  <input
                    min="0"
                    onChange={(event) =>
                      updateProductField('quantity', event.target.value)
                    }
                    required
                    type="number"
                    value={productForm.quantity}
                  />
                </label>
              ) : null}

              <div className="stock-form__pair">
                <label>
                  Estoque mínimo
                  <input
                    min="1"
                    onChange={(event) =>
                      updateProductField('minimumQuantity', event.target.value)
                    }
                    placeholder="Ex.: 10"
                    required
                    type="number"
                    value={productForm.minimumQuantity}
                  />
                </label>

                <label>
                  Estoque máximo
                  <input
                    min="2"
                    onChange={(event) =>
                      updateProductField('maximumQuantity', event.target.value)
                    }
                    placeholder="Ex.: 50"
                    required
                    type="number"
                    value={productForm.maximumQuantity}
                  />
                </label>
              </div>
              <p className="stock-form__hint">
                Abaixo do mínimo, o item pede reposição; a reposição sugerida completa até o
                máximo.
              </p>

              {categories.length ? null : (
                <p className="stock-form__hint">
                  Crie uma categoria antes de salvar produtos.
                </p>
              )}
              {productFormError ? <p className="form-error">{productFormError}</p> : null}

              <div className="workspace-form__actions">
                <Button disabled={isSavingProduct || !categories.length} type="submit">
                  {isSavingProduct ? 'Salvando...' : 'Salvar'}
                </Button>
                <Button
                  disabled={isSavingProduct}
                  onClick={() => setIsCategoryModalOpen(true)}
                  variant="secondary"
                >
                  Nova categoria
                </Button>
              </div>
            </form>
          </section>
        </div>
        </ModalPortal>
      ) : null}

      {isLimitsOpen ? (
        <ProductLimitsModal
          onClose={() => setIsLimitsOpen(false)}
          onSaved={async (result) => {
            setIsLimitsOpen(false)
            setSuccessMessage(
              result.updated_count === 1
                ? 'Limites definidos para 1 produto.'
                : `Limites definidos para ${result.updated_count} produtos.`,
            )
            await loadStockData()
          }}
          products={activeProducts}
          workspaceId={workspaceId}
        />
      ) : null}

      {isImportOpen ? (
        <ProductImportModal
          onClose={() => setIsImportOpen(false)}
          onImported={async () => {
            setSuccessMessage('')
            await loadStockData()
          }}
          workspaceId={workspaceId}
        />
      ) : null}

      {requestProduct ? (
        <StockRequestCreateModal
          onClose={() => setRequestProduct(null)}
          onCreated={async () => {
            setRequestProduct(null)
            setSuccessMessage(
              'Solicitação enviada. Quem cuida do estoque vai aprovar ou recusar.',
            )
            await queryClient.invalidateQueries({
              queryKey: ['stock-requests', workspaceId],
            })
          }}
          product={requestProduct}
          workspaceId={workspaceId}
        />
      ) : null}

      {replenishmentProduct ? (
        <ReplenishmentCreationModal
          error={replenishmentError}
          isSaving={isSavingReplenishment}
          onClose={closeReplenishmentModal}
          onSubmit={handleCreateReplenishment}
          product={replenishmentProduct}
        />
      ) : null}

      {movementProduct ? (
        <ModalPortal>
        <div className="modal-backdrop" role="presentation">
          <section className="workspace-modal stock-modal" role="dialog" aria-modal="true">
            <div className="workspace-modal__header">
              <div className="stock-modal__product">
                <ProductThumb
                  name={movementProduct.name}
                  size={48}
                  src={
                    movementProduct.image_url ??
                    products.find((product) => product.id === movementProduct.id)?.image_url
                  }
                />
                <div>
                  <span>Movimentação</span>
                  <h2>{movementProduct.name}</h2>
                </div>
              </div>
              <button
                aria-label="Fechar modal"
                className="icon-button"
                type="button"
                onClick={() => setMovementProduct(null)}
              >
                x
              </button>
            </div>

            <form noValidate className="stock-form" onSubmit={handleMoveStock}>
              {movementProduct.replenishmentRequestId ? (
                <p className="stock-form__hint">
                  A quantidade veio como previsão da reposição. Confirme os dados
                  abaixo para registrar a entrada real no estoque.
                </p>
              ) : null}
              <label>
                Tipo
                <SelectMenu
                  ariaLabel="Tipo de movimentação"
                  disabled={Boolean(movementProduct.replenishmentRequestId)}
                  onChange={(value) =>
                    updateMovementField('movementType', value)
                  }
                  options={[
                    { label: 'Entrada', value: 'entrada' },
                    { label: 'Saída', value: 'saida' },
                    { label: 'Ajuste', value: 'ajuste' },
                  ]}
                  portal
                  value={movementForm.movementType}
                />
              </label>
              <label>
                Quantidade
                <input
                  min="1"
                  onChange={(event) => updateMovementField('quantity', event.target.value)}
                  required
                  type="number"
                  value={movementForm.quantity}
                />
              </label>
              <label>
                Motivo/observação
                <textarea
                  maxLength="255"
                  onChange={(event) => updateMovementField('reason', event.target.value)}
                  placeholder="Reposição, venda, conferência..."
                  value={movementForm.reason}
                />
              </label>

              {movementError ? <p className="form-error">{movementError}</p> : null}

              <div className="workspace-form__actions">
                <Button disabled={isMovingStock} type="submit">
                  {isMovingStock
                    ? 'Registrando...'
                    : movementProduct.replenishmentRequestId
                      ? 'Registrar entrada'
                      : 'Registrar movimentação'}
                </Button>
                <Button
                  disabled={isMovingStock}
                  onClick={() => setMovementProduct(null)}
                  variant="secondary"
                >
                  Cancelar
                </Button>
              </div>
            </form>
          </section>
        </div>
        </ModalPortal>
      ) : null}

      {isCategoryModalOpen ? (
        <ModalPortal>
        <div className="modal-backdrop" role="presentation">
          <section className="workspace-modal stock-modal" role="dialog" aria-modal="true">
            <div className="workspace-modal__header">
              <div>
                <span>Categoria</span>
                <h2>Nova categoria</h2>
              </div>
              <button
                aria-label="Fechar modal"
                className="icon-button"
                type="button"
                onClick={() => setIsCategoryModalOpen(false)}
              >
                x
              </button>
            </div>

            <form noValidate className="stock-form" onSubmit={handleCreateCategory}>
              <label>
                Nome
                <input
                  maxLength="100"
                  onChange={(event) =>
                    setCategoryForm((currentForm) => ({
                      ...currentForm,
                      name: event.target.value,
                    }))
                  }
                  placeholder="Vestuário"
                  required
                  value={categoryForm.name}
                />
              </label>
              <label>
                Descrição
                <textarea
                  maxLength="255"
                  onChange={(event) =>
                    setCategoryForm((currentForm) => ({
                      ...currentForm,
                      description: event.target.value,
                    }))
                  }
                  placeholder="Descrição opcional"
                  value={categoryForm.description}
                />
              </label>

              {categoryError ? <p className="form-error">{categoryError}</p> : null}

              <div className="workspace-form__actions">
                <Button disabled={isSavingCategory} type="submit">
                  {isSavingCategory ? 'Criando...' : 'Criar categoria'}
                </Button>
                <Button
                  disabled={isSavingCategory}
                  onClick={() => setIsCategoryModalOpen(false)}
                  variant="secondary"
                >
                  Cancelar
                </Button>
              </div>
            </form>
          </section>
        </div>
        </ModalPortal>
      ) : null}

      {isEditCategoriesOpen ? (
        <ModalPortal>
        <div className="modal-backdrop" role="presentation">
          <section
            aria-labelledby="category-manager-title"
            aria-modal="true"
            className="workspace-modal stock-modal category-manager-modal"
            role="dialog"
          >
            <div className="workspace-modal__header">
              <div>
                <span>Categorias</span>
                <h2 id="category-manager-title">Gerenciar categorias</h2>
                <p>Organize os grupos usados nos produtos do estoque.</p>
              </div>
              <button
                aria-label="Fechar modal"
                className="icon-button"
                type="button"
                onClick={() => {
                  setIsEditCategoriesOpen(false)
                  setEditingCategoryId(null)
                }}
              >
                x
              </button>
            </div>

            <div
              aria-label="Visualização das categorias"
              className="category-manager-tabs"
              role="tablist"
            >
              <button
                aria-selected={categoryManagerView === 'active'}
                className={categoryManagerView === 'active' ? 'is-active' : ''}
                role="tab"
                type="button"
                onClick={() => {
                  setCategoryManagerView('active')
                  setEditingCategoryId(null)
                  setCategoryManagerError('')
                  setCategoryManagerSuccess('')
                }}
              >
                Ativas
                <span>{categories.length}</span>
              </button>
              <button
                aria-selected={categoryManagerView === 'deleted'}
                className={categoryManagerView === 'deleted' ? 'is-active' : ''}
                role="tab"
                type="button"
                onClick={() => {
                  setCategoryManagerView('deleted')
                  setEditingCategoryId(null)
                  setCategoryManagerError('')
                  setCategoryManagerSuccess('')
                }}
              >
                Lixeira
                <span>{deletedCategories.length}</span>
              </button>
            </div>

            <div
              className={`category-manager-toolbar ${
                categoryManagerView === 'deleted' ? 'is-trash' : ''
              }`}
            >
              <label className="category-manager-search">
                <span>Buscar categoria</span>
                <input
                  onChange={(event) => setCategorySearchTerm(event.target.value)}
                  placeholder="Buscar categoria..."
                  type="search"
                  value={categorySearchTerm}
                />
              </label>
              {categoryManagerView === 'active' ? (
                <Button
                  onClick={() => {
                    setIsEditCategoriesOpen(false)
                    openCreateCategoryModal()
                  }}
                  variant="secondary"
                >
                  Nova categoria
                </Button>
              ) : null}
            </div>

            {isLoadingCategoryProducts ? (
              <p className="category-manager-status">
                Calculando produtos vinculados...
              </p>
            ) : null}
            {categoryManagerError ? (
              <p className="stock-feedback stock-feedback--error">
                {categoryManagerError}
              </p>
            ) : null}
            {categoryManagerSuccess ? (
              <p className="stock-feedback stock-feedback--success">
                {categoryManagerSuccess}
              </p>
            ) : null}

            {filteredManagedCategories.length ? (
              <div className="category-editor-list">
                {filteredManagedCategories.map((category) => (
                  <article
                    className={`category-editor-item ${
                      categoryManagerView === 'active' &&
                      editingCategoryId === category.id
                        ? 'is-editing'
                        : ''
                    }`}
                    key={category.id}
                  >
                    {categoryManagerView === 'deleted' ? (
                      <>
                        <div className="category-editor-item__copy">
                          <strong>{category.name}</strong>
                          <p>{category.description || 'Sem descrição.'}</p>
                          <span>
                            Excluída em {formatDate(category.deleted_at)}
                          </span>
                          <span>
                            {formatProductsRemovedWithCategory(
                              deletedCategoryProductCounts[category.id] ?? 0,
                            )}
                          </span>
                        </div>
                        <div className="category-editor-item__actions">
                          <button
                            className="category-editor-item__restore"
                            disabled={restoringCategoryId === category.id}
                            type="button"
                            onClick={() => handleRestoreCategory(category)}
                          >
                            {restoringCategoryId === category.id
                              ? 'Restaurando...'
                              : 'Restaurar'}
                          </button>
                        </div>
                      </>
                    ) : editingCategoryId === category.id ? (
                      <form noValidate
                        className="stock-form category-editor-form"
                        onSubmit={handleSaveCategoryEdit}
                      >
                        <div className="category-editor-form__heading">
                          <div>
                            <strong>Editar categoria</strong>
                            <span>Atualize o nome e a descrição deste grupo.</span>
                          </div>
                        </div>
                        <label>
                          Nome
                          <input
                            maxLength="100"
                            onChange={(event) =>
                              setCategoryEditForm((currentForm) => ({
                                ...currentForm,
                                name: event.target.value,
                              }))
                            }
                            required
                            value={categoryEditForm.name}
                          />
                        </label>
                        <label>
                          Descrição
                          <textarea
                            maxLength="255"
                            onChange={(event) =>
                              setCategoryEditForm((currentForm) => ({
                                ...currentForm,
                                description: event.target.value,
                              }))
                            }
                            placeholder="Descrição opcional"
                            value={categoryEditForm.description}
                          />
                        </label>
                        {isRenamingCategory ? (
                          <div className="category-rename-options">
                            <label className="category-update-products">
                              <input
                                checked={updateLinkedProducts}
                                onChange={(event) =>
                                  setUpdateLinkedProducts(event.target.checked)
                                }
                                type="checkbox"
                              />
                              <span>
                                Atualizar produtos que usam esta categoria
                              </span>
                            </label>
                            <p>
                              {updateLinkedProducts
                                ? formatProductsToUpdate(
                                    categoryProductCounts[category.name] ?? 0,
                                  )
                                : 'Produtos existentes podem continuar vinculados ao nome antigo.'}
                            </p>
                          </div>
                        ) : null}
                        {categoryEditError ? (
                          <p className="form-error">{categoryEditError}</p>
                        ) : null}
                        <div className="workspace-form__actions">
                          <Button disabled={isSavingCategoryEdit} type="submit">
                            {isSavingCategoryEdit ? 'Salvando...' : 'Salvar'}
                          </Button>
                          <Button
                            disabled={isSavingCategoryEdit}
                            onClick={() => {
                              setEditingCategoryId(null)
                              setCategoryEditError('')
                              setUpdateLinkedProducts(false)
                            }}
                            variant="secondary"
                          >
                            Cancelar
                          </Button>
                        </div>
                      </form>
                    ) : (
                      <>
                        <div className="category-editor-item__copy">
                          <strong>{category.name}</strong>
                          <p>{category.description || 'Sem descrição.'}</p>
                          <span>
                            {formatLinkedProducts(
                              categoryProductCounts[category.name] ?? 0,
                            )}
                          </span>
                        </div>
                        <div className="category-editor-item__actions">
                          <button
                            className="category-editor-item__edit"
                            disabled={deletingCategoryId === category.id}
                            type="button"
                            onClick={() => openEditCategory(category)}
                          >
                            Editar
                          </button>
                          <button
                            className="category-editor-item__delete"
                            disabled={deletingCategoryId === category.id}
                            type="button"
                            onClick={() => handleDeleteCategory(category)}
                          >
                            {deletingCategoryId === category.id
                              ? 'Excluindo...'
                              : 'Excluir'}
                          </button>
                        </div>
                      </>
                    )}
                  </article>
                ))}
              </div>
            ) : (
              <div className="stock-empty">
                <h2>
                  {(categoryManagerView === 'deleted'
                    ? deletedCategories
                    : categories
                  ).length
                    ? 'Nenhuma categoria encontrada'
                    : categoryManagerView === 'deleted'
                      ? 'A lixeira está vazia'
                      : 'Nenhuma categoria cadastrada'}
                </h2>
                <p>
                  {(categoryManagerView === 'deleted'
                    ? deletedCategories
                    : categories
                  ).length
                    ? 'Tente buscar usando outro nome ou descrição.'
                    : categoryManagerView === 'deleted'
                      ? 'Categorias enviadas para a lixeira aparecerão aqui.'
                      : 'Crie uma categoria para organizar os produtos do estoque.'}
                </p>
              </div>
            )}
          </section>
        </div>
        </ModalPortal>
      ) : null}
    </div>
  )
}

export default StockPage
