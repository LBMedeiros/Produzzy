import { useMemo, useState } from 'react'
import Button from '../ui/Button'
import ModalPortal from '../ui/ModalPortal'
import SelectMenu from '../ui/SelectMenu'
import { hasPendingLimits } from '../../lib/replenishment'
import { setProductLimits } from '../../services/productService'

const numberFormatter = new Intl.NumberFormat('pt-BR')

function plural(count, singular, pluralForm) {
  return `${numberFormatter.format(count)} ${count === 1 ? singular : pluralForm}`
}

function normalize(value) {
  return (value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
}

function describeLimits(product) {
  return hasPendingLimits(product)
    ? 'Limites pendentes'
    : `Mín. ${numberFormatter.format(product.minimum_quantity)} · máx. ${numberFormatter.format(product.maximum_quantity)}`
}

// Sets the same minimum and maximum stock for many products at once: the ones
// ticked in the list, or every active product of a category.
function ProductLimitsModal({ onClose, onSaved, products, workspaceId }) {
  const pendingCount = useMemo(() => products.filter(hasPendingLimits).length, [products])
  const [mode, setMode] = useState('products')
  const [search, setSearch] = useState('')
  const [onlyPending, setOnlyPending] = useState(pendingCount > 0)
  const [selectedIds, setSelectedIds] = useState(() => new Set())
  const [category, setCategory] = useState('')
  const [minimum, setMinimum] = useState('')
  const [maximum, setMaximum] = useState('')
  const [error, setError] = useState('')
  const [isSaving, setIsSaving] = useState(false)

  const categoryOptions = useMemo(() => {
    const counts = new Map()

    products.forEach((product) => {
      counts.set(product.category, (counts.get(product.category) ?? 0) + 1)
    })

    return [...counts.entries()]
      .sort(([first], [second]) => first.localeCompare(second, 'pt-BR'))
      .map(([name, count]) => ({
        label: `${name} (${numberFormatter.format(count)})`,
        value: name,
      }))
  }, [products])

  const visibleProducts = useMemo(() => {
    const term = normalize(search.trim())

    return products.filter(
      (product) =>
        (!onlyPending || hasPendingLimits(product)) &&
        (!term ||
          normalize(product.name).includes(term) ||
          normalize(product.category).includes(term)),
    )
  }, [onlyPending, products, search])

  const allVisibleSelected =
    visibleProducts.length > 0 && visibleProducts.every((product) => selectedIds.has(product.id))
  const targetCount =
    mode === 'products'
      ? selectedIds.size
      : products.filter((product) => product.category === category).length

  function toggleProduct(productId) {
    setSelectedIds((current) => {
      const next = new Set(current)

      if (next.has(productId)) {
        next.delete(productId)
      } else {
        next.add(productId)
      }

      return next
    })
    setError('')
  }

  function toggleAllVisible() {
    setSelectedIds((current) => {
      const next = new Set(current)

      visibleProducts.forEach((product) => {
        if (allVisibleSelected) {
          next.delete(product.id)
        } else {
          next.add(product.id)
        }
      })

      return next
    })
    setError('')
  }

  async function handleSubmit(event) {
    event.preventDefault()

    const minimumValue = Number(minimum)
    const maximumValue = Number(maximum)

    if (!targetCount) {
      setError(mode === 'products' ? 'Selecione pelo menos um produto.' : 'Escolha uma categoria.')
      return
    }

    if (minimum === '' || !Number.isInteger(minimumValue) || minimumValue < 1) {
      setError('Informe o estoque mínimo (1 ou mais).')
      return
    }

    if (maximum === '' || !Number.isInteger(maximumValue)) {
      setError('Informe o estoque máximo.')
      return
    }

    if (maximumValue <= minimumValue) {
      setError('O estoque máximo deve ser maior que o estoque mínimo.')
      return
    }

    setIsSaving(true)
    setError('')

    try {
      const result = await setProductLimits(workspaceId, {
        ...(mode === 'products' ? { product_ids: [...selectedIds] } : { category }),
        maximum_quantity: maximumValue,
        minimum_quantity: minimumValue,
      })
      await onSaved(result)
    } catch (saveError) {
      setError(saveError?.message ?? 'Não foi possível salvar os limites.')
      setIsSaving(false)
    }
  }

  return (
    <ModalPortal>
      <div className="modal-backdrop" role="presentation">
        <section
          aria-labelledby="product-limits-title"
          aria-modal="true"
          className="workspace-modal stock-modal limits-modal"
          role="dialog"
        >
          <div className="workspace-modal__header">
            <div>
              <span>Estoque</span>
              <h2 id="product-limits-title">Definir limites</h2>
            </div>
            <button
              aria-label="Fechar modal"
              className="icon-button"
              disabled={isSaving}
              onClick={onClose}
              type="button"
            >
              x
            </button>
          </div>

          <form className="stock-form" noValidate onSubmit={handleSubmit}>
            <div aria-label="Aplicar a" className="filters-row" role="group">
              <button
                aria-pressed={mode === 'products'}
                className={`filter-pill ${mode === 'products' ? 'is-active' : ''}`}
                onClick={() => {
                  setMode('products')
                  setError('')
                }}
                type="button"
              >
                Escolher produtos
              </button>
              <button
                aria-pressed={mode === 'category'}
                className={`filter-pill ${mode === 'category' ? 'is-active' : ''}`}
                onClick={() => {
                  setMode('category')
                  setError('')
                }}
                type="button"
              >
                Categoria inteira
              </button>
            </div>

            {mode === 'products' ? (
              <div className="limits-picker">
                <input
                  aria-label="Buscar produto"
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Buscar por nome ou categoria"
                  type="search"
                  value={search}
                />
                <div className="limits-picker__toolbar">
                  {pendingCount ? (
                    <label className="limits-picker__check">
                      <input
                        checked={onlyPending}
                        onChange={(event) => setOnlyPending(event.target.checked)}
                        type="checkbox"
                      />
                      Só limites pendentes ({numberFormatter.format(pendingCount)})
                    </label>
                  ) : (
                    <span />
                  )}
                  <button
                    className="limits-picker__all"
                    disabled={!visibleProducts.length}
                    onClick={toggleAllVisible}
                    type="button"
                  >
                    {allVisibleSelected
                      ? 'Desmarcar os listados'
                      : `Marcar os ${numberFormatter.format(visibleProducts.length)} listados`}
                  </button>
                </div>
                {visibleProducts.length ? (
                  <ul className="limits-picker__list">
                    {visibleProducts.map((product) => (
                      <li key={product.id}>
                        <label>
                          <input
                            checked={selectedIds.has(product.id)}
                            onChange={() => toggleProduct(product.id)}
                            type="checkbox"
                          />
                          <span className="limits-picker__name">
                            <strong>{product.name}</strong>
                            <span>
                              {product.category} · {describeLimits(product)}
                            </span>
                          </span>
                        </label>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="limits-picker__empty">Nenhum produto encontrado.</p>
                )}
              </div>
            ) : (
              <label>
                Categoria
                <SelectMenu
                  ariaLabel="Categoria"
                  onChange={(value) => {
                    setCategory(value)
                    setError('')
                  }}
                  options={[{ disabled: true, label: 'Escolha uma categoria', value: '' }, ...categoryOptions]}
                  portal
                  value={category}
                />
              </label>
            )}

            <div className="stock-form__pair">
              <label>
                Estoque mínimo
                <input
                  min="1"
                  onChange={(event) => {
                    setMinimum(event.target.value)
                    setError('')
                  }}
                  placeholder="Ex.: 10"
                  type="number"
                  value={minimum}
                />
              </label>
              <label>
                Estoque máximo
                <input
                  min="2"
                  onChange={(event) => {
                    setMaximum(event.target.value)
                    setError('')
                  }}
                  placeholder="Ex.: 50"
                  type="number"
                  value={maximum}
                />
              </label>
            </div>

            {error ? <p className="form-error">{error}</p> : null}

            <div className="workspace-form__actions">
              <Button disabled={isSaving || !targetCount} type="submit">
                {isSaving
                  ? 'Salvando...'
                  : targetCount
                    ? `Aplicar a ${plural(targetCount, 'produto', 'produtos')}`
                    : 'Aplicar'}
              </Button>
              <Button disabled={isSaving} onClick={onClose} variant="secondary">
                Cancelar
              </Button>
            </div>
          </form>
        </section>
      </div>
    </ModalPortal>
  )
}

export default ProductLimitsModal
