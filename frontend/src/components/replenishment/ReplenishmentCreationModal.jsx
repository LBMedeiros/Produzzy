import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { getReplenishmentQuantity } from '../../lib/replenishment'
import Button from '../ui/Button'
import SelectMenu from '../ui/SelectMenu'

function formatNumber(value) {
  return new Intl.NumberFormat('pt-BR').format(value ?? 0)
}

function getSuggestedQuantity(product) {
  return Math.max(getReplenishmentQuantity(product), 1)
}

function ReplenishmentCreationModal({
  error = '',
  isSaving = false,
  onClose,
  onSubmit,
  product,
}) {
  const suggestedQuantity = useMemo(
    () => getSuggestedQuantity(product),
    [product],
  )
  const [replenishmentType, setReplenishmentType] = useState('purchase')
  const [quantityNeeded, setQuantityNeeded] = useState(
    String(suggestedQuantity),
  )
  const [notes, setNotes] = useState('')
  const [validationError, setValidationError] = useState('')
  const bodyRef = useRef(null)

  useEffect(() => {
    const previousBodyOverflow = document.body.style.overflow

    document.body.style.overflow = 'hidden'
    bodyRef.current?.scrollTo({ top: 0 })

    return () => {
      document.body.style.overflow = previousBodyOverflow
    }
  }, [])

  function handleSubmit(event) {
    event.preventDefault()

    const parsedQuantity = Number(quantityNeeded)

    if (!Number.isInteger(parsedQuantity) || parsedQuantity <= 0) {
      setValidationError('Informe uma quantidade prevista maior que zero.')
      return
    }

    setValidationError('')
    onSubmit({
      notes: notes.trim() || null,
      quantity_needed: parsedQuantity,
      type: replenishmentType,
    })
  }

  const hasMaximum = product.maximum_quantity != null
  const suggestionLabel = hasMaximum ? 'Para completar o máximo' : 'Para chegar ao mínimo'

  const modal = (
    <div className="modal-backdrop" role="presentation">
      <section
        aria-modal="true"
        className="workspace-modal stock-modal replenishment-creation-modal"
        role="dialog"
      >
        <div className="workspace-modal__header">
          <div>
            <span>Reposição</span>
            <h2>Nova reposição</h2>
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

        <div className="replenishment-creation-modal__body" ref={bodyRef}>
          <div className="replenishment-modal__summary">
            <span>Produto selecionado</span>
            <strong>{product.name}</strong>
            <div className="replenishment-modal__metrics">
              <div>
                <span>Categoria</span>
                <strong>{product.category}</strong>
              </div>
              <div>
                <span>Estoque atual</span>
                <strong>{formatNumber(product.quantity)}</strong>
              </div>
              <div>
                <span>{hasMaximum ? 'Mínimo / máximo' : 'Mínimo cadastrado'}</span>
                <strong>
                  {formatNumber(product.minimum_quantity)}
                  {hasMaximum ? ` / ${formatNumber(product.maximum_quantity)}` : ''}
                </strong>
              </div>
              <div>
                <span>{suggestionLabel}</span>
                <strong>{formatNumber(suggestedQuantity)} un.</strong>
              </div>
            </div>
          </div>

          <form noValidate className="stock-form" onSubmit={handleSubmit}>
            <label>
              Tipo de reposição
              <SelectMenu
                ariaLabel="Tipo de reposição"
                disabled={isSaving}
                onChange={setReplenishmentType}
                options={[
                  { label: 'Compra', value: 'purchase' },
                  { label: 'Produção', value: 'production' },
                ]}
                portal
                value={replenishmentType}
              />
            </label>
            <label>
              Quantidade prevista
              <input
                disabled={isSaving}
                min="1"
                onChange={(event) => setQuantityNeeded(event.target.value)}
                required
                type="number"
                value={quantityNeeded}
              />
            </label>
            <p className="stock-form__hint">
              Essa quantidade é apenas uma previsão e não altera o estoque
              automaticamente.
            </p>

            <label>
              Observação (opcional)
              <textarea
                disabled={isSaving}
                onChange={(event) => setNotes(event.target.value)}
                placeholder="Prazo, fornecedor ou orientação para a produção"
                value={notes}
              />
            </label>

            {validationError || error ? (
              <p className="form-error">{validationError || error}</p>
            ) : null}

            <div className="workspace-form__actions">
              <Button disabled={isSaving} type="submit">
                {isSaving ? 'Criando...' : 'Confirmar'}
              </Button>
              <Button
                disabled={isSaving}
                onClick={onClose}
                variant="secondary"
              >
                Voltar
              </Button>
            </div>
          </form>
        </div>
      </section>
    </div>
  )

  if (typeof document === 'undefined') {
    return null
  }

  return createPortal(modal, document.body)
}

export default ReplenishmentCreationModal
