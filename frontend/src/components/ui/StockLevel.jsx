import {
  getReplenishmentQuantity,
  getReplenishmentStatus,
  needsReplenishment,
} from '../../lib/replenishment'

const numberFormatter = new Intl.NumberFormat('pt-BR')

// Bar colour per stock status (the rule itself lives in lib/replenishment):
// zerado → bad, abaixo do mínimo → warn, acima do máximo → info, else ok.
const BAR_TONES = {
  danger: 'bad',
  info: 'info',
  success: 'ok',
  warning: 'warn',
}

// With a maximum: "<b>8</b> de 50" and a bar filled to quantity / maximum,
// with a tick where the minimum is. Without one (products from before stock
// limits): "<b>8</b> de 30" against the minimum and "sem máximo", or just the
// quantity and "sem limites" with an empty bar when there is no minimum either.
// `showReplenish` adds "repor N" (up to the maximum) when the item is below
// the minimum.
function StockLevel({ className = '', maximum = null, minimum, quantity, showReplenish = false }) {
  const product = { maximum_quantity: maximum, minimum_quantity: minimum, quantity }
  const tone = BAR_TONES[getReplenishmentStatus(product).tone]
  const isEmpty = quantity === 0
  const scale = maximum != null ? maximum : minimum
  const hasScale = scale > 0
  const ratio = hasScale ? quantity / scale : 0
  const fillPercent = Math.min(Math.max(ratio, 0), 1) * 100
  const minimumPercent =
    maximum != null && maximum > 0 ? Math.min((minimum / maximum) * 100, 100) : null
  const toReplenish = needsReplenishment(product) ? getReplenishmentQuantity(product) : 0

  return (
    <div className={`stock-level ${className}`.trim()}>
      <div className="stock-level__text">
        <span>
          <b>{numberFormatter.format(quantity)}</b>
          {hasScale ? ` de ${numberFormatter.format(scale)}` : ''}
        </span>
        {showReplenish && toReplenish > 0 ? (
          <span>repor {numberFormatter.format(toReplenish)}</span>
        ) : maximum != null ? (
          <span>mín. {numberFormatter.format(minimum)}</span>
        ) : (
          <span>{hasScale ? 'sem máximo' : 'sem limites'}</span>
        )}
      </div>
      <div
        aria-hidden="true"
        className={`stock-level__bar stock-level__bar--${tone}${
          isEmpty ? ' stock-level__bar--empty' : ''
        }`}
      >
        <i style={{ width: `${fillPercent}%` }} />
        {minimumPercent != null ? (
          <span className="stock-level__minimum" style={{ left: `${minimumPercent}%` }} />
        ) : null}
      </div>
    </div>
  )
}

export default StockLevel
