import { useEffect, useRef, useState } from 'react'
import Button from '../ui/Button'
import ModalPortal from '../ui/ModalPortal'
import { importProducts, setProductImageFromUrl } from '../../services/productService'

const numberFormatter = new Intl.NumberFormat('pt-BR')
const IMAGE_CONCURRENCY = 3
const MAX_LISTED_ERRORS = 50
const MAX_LISTED_CATEGORIES = 8

function plural(count, singular, pluralForm) {
  return `${numberFormatter.format(count)} ${count === 1 ? singular : pluralForm}`
}

function ImportStat({ label, tone, value }) {
  return (
    <div className={`import-stat${tone && value ? ` import-stat--${tone}` : ''}`}>
      <dt>{label}</dt>
      <dd>{numberFormatter.format(value)}</dd>
    </div>
  )
}

// Imports products from a spreadsheet in three steps: preview (nothing saved),
// create products and categories, then send each photo link to Cloudinary.
// Re-importing the same file skips existing products and retries the photos
// that are still missing.
function ProductImportModal({ onClose, onImported, workspaceId }) {
  const fileInputRef = useRef(null)
  const stopRef = useRef(false)
  const [step, setStep] = useState('pick')
  const [file, setFile] = useState(null)
  const [preview, setPreview] = useState(null)
  const [result, setResult] = useState(null)
  const [error, setError] = useState('')
  const [images, setImages] = useState({ done: 0, failed: [], stopped: false, total: 0 })

  const isBusy = step === 'reading' || step === 'importing' || step === 'images'

  useEffect(() => () => {
    stopRef.current = true
  }, [])

  async function handleFileChange(selectedFile) {
    if (fileInputRef.current) {
      fileInputRef.current.value = ''
    }

    if (!selectedFile) {
      return
    }

    setFile(selectedFile)
    setError('')
    setPreview(null)
    setStep('reading')

    try {
      setPreview(await importProducts(workspaceId, selectedFile, { dryRun: true }))
      setStep('preview')
    } catch (readError) {
      setError(readError?.message ?? 'Não foi possível ler a planilha.')
      setStep('pick')
    }
  }

  async function uploadImages(pending) {
    stopRef.current = false
    const failed = []
    let done = 0
    let next = 0
    let storageMissing = ''

    setImages({ done: 0, failed: [], stopped: false, total: pending.length })
    setStep('images')

    async function worker() {
      while (next < pending.length && !stopRef.current && !storageMissing) {
        const item = pending[next]
        next += 1

        try {
          await setProductImageFromUrl(workspaceId, item.product_id, item.image_url)
        } catch (uploadError) {
          if (uploadError?.status === 503) {
            storageMissing = uploadError.message
          }

          failed.push({
            message: uploadError?.message ?? 'Não foi possível enviar a foto.',
            name: item.name,
            row: item.row,
          })
        }

        done += 1
        setImages({ done, failed: [...failed], stopped: false, total: pending.length })
      }
    }

    await Promise.all(
      Array.from({ length: Math.min(IMAGE_CONCURRENCY, pending.length) }, worker),
    )

    setImages({
      done,
      failed,
      storageMissing,
      stopped: stopRef.current && done < pending.length,
      total: pending.length,
    })
  }

  async function handleConfirm() {
    setError('')
    setStep('importing')

    let imported

    try {
      imported = await importProducts(workspaceId, file, { dryRun: false })
    } catch (importError) {
      setError(importError?.message ?? 'Não foi possível importar a planilha.')
      setStep('preview')
      return
    }

    setResult(imported)
    await onImported?.()

    const pending = imported.items.filter((item) => item.needs_image && item.product_id)

    if (pending.length) {
      await uploadImages(pending)
      await onImported?.()
    }

    setStep('done')
  }

  function chooseAnotherFile() {
    setStep('pick')
    setPreview(null)
    setFile(null)
    setError('')
  }

  const errorItems = preview?.items.filter((item) => item.status === 'error') ?? []
  const sentImages = images.done - images.failed.length

  return (
    <ModalPortal>
      <div className="modal-backdrop" role="presentation">
        <section
          aria-labelledby="product-import-title"
          aria-modal="true"
          className="workspace-modal stock-modal import-modal"
          role="dialog"
        >
          <div className="workspace-modal__header">
            <div>
              <span>Estoque</span>
              <h2 id="product-import-title">Importar planilha</h2>
            </div>
            <button
              aria-label="Fechar modal"
              className="icon-button"
              disabled={isBusy}
              onClick={onClose}
              type="button"
            >
              x
            </button>
          </div>

          {step === 'pick' || step === 'reading' ? (
            <div className="stock-form">
              <p className="stock-form__hint">
                Envie um arquivo <strong>.xlsx</strong> ou <strong>.csv</strong> com uma linha
                por produto. As colunas <strong>Nome</strong>, <strong>Categoria</strong>,{' '}
                <strong>Estoque mínimo</strong> (1 ou mais) e <strong>Estoque máximo</strong>{' '}
                (maior que o mínimo) são obrigatórias para produtos novos;{' '}
                <strong>Quantidade</strong> e <strong>URL da imagem</strong> são opcionais.
                Antes de salvar, você vê o que vai ser criado.
              </p>
              <input
                accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
                className="visually-hidden"
                onChange={(event) => handleFileChange(event.target.files?.[0])}
                ref={fileInputRef}
                tabIndex={-1}
                type="file"
              />
              {error ? <p className="form-error">{error}</p> : null}
              <div className="workspace-form__actions">
                <Button
                  disabled={step === 'reading'}
                  onClick={() => fileInputRef.current?.click()}
                >
                  {step === 'reading' ? 'Lendo planilha...' : 'Escolher arquivo'}
                </Button>
              </div>
            </div>
          ) : null}

          {step === 'preview' || step === 'importing' ? (
            <div className="import-modal__body">
              <p className="import-modal__file">{file?.name}</p>
              <dl className="import-stats">
                <ImportStat label="Novos produtos" value={preview.create_count} />
                <ImportStat label="Já existem" value={preview.existing_count} />
                <ImportStat label="Com erro" tone="bad" value={preview.error_count} />
                <ImportStat label="Fotos" value={preview.image_count} />
              </dl>

              {preview.new_categories.length ? (
                <p className="import-modal__note">
                  {preview.new_categories.length === 1
                    ? 'Uma categoria nova será criada: '
                    : `${numberFormatter.format(preview.new_categories.length)} categorias novas serão criadas: `}
                  {preview.new_categories.slice(0, MAX_LISTED_CATEGORIES).join(', ')}
                  {preview.new_categories.length > MAX_LISTED_CATEGORIES
                    ? ` e mais ${numberFormatter.format(preview.new_categories.length - MAX_LISTED_CATEGORIES)}.`
                    : '.'}
                </p>
              ) : null}

              {preview.existing_count ? (
                <p className="import-modal__note">
                  Produtos que já existem não são alterados
                  {preview.image_count && !preview.create_count
                    ? '; só recebem a foto, se ainda não tiverem.'
                    : '.'}
                </p>
              ) : null}

              {errorItems.length ? (
                <div className="import-errors">
                  <p>
                    {errorItems.length === 1
                      ? 'Esta linha será ignorada:'
                      : 'Estas linhas serão ignoradas:'}
                  </p>
                  <ul>
                    {errorItems.slice(0, MAX_LISTED_ERRORS).map((item) => (
                      <li key={item.row}>
                        <strong>Linha {item.row}</strong>
                        {item.name ? ` · ${item.name}` : ''} — {item.message}
                      </li>
                    ))}
                  </ul>
                  {errorItems.length > MAX_LISTED_ERRORS ? (
                    <p>
                      e mais {plural(errorItems.length - MAX_LISTED_ERRORS, 'linha', 'linhas')}.
                    </p>
                  ) : null}
                </div>
              ) : null}

              {error ? <p className="form-error">{error}</p> : null}

              <div className="workspace-form__actions">
                <Button
                  disabled={
                    step === 'importing' || (!preview.create_count && !preview.image_count)
                  }
                  onClick={handleConfirm}
                >
                  {step === 'importing'
                    ? 'Importando...'
                    : preview.create_count
                      ? `Importar ${plural(preview.create_count, 'produto', 'produtos')}`
                      : `Enviar ${plural(preview.image_count, 'foto', 'fotos')}`}
                </Button>
                <Button
                  disabled={step === 'importing'}
                  onClick={chooseAnotherFile}
                  variant="secondary"
                >
                  Escolher outro arquivo
                </Button>
              </div>
            </div>
          ) : null}

          {step === 'images' ? (
            <div className="import-modal__body">
              <p className="import-modal__note">
                {plural(result?.create_count ?? 0, 'produto criado', 'produtos criados')}. Agora
                as fotos estão sendo enviadas; deixe esta janela aberta até terminar.
              </p>
              <div className="import-progress">
                <div className="import-progress__text">
                  <span>Enviando fotos</span>
                  <b>
                    {numberFormatter.format(images.done)} de {numberFormatter.format(images.total)}
                  </b>
                </div>
                <div
                  aria-label="Progresso do envio das fotos"
                  aria-valuemax={images.total}
                  aria-valuemin={0}
                  aria-valuenow={images.done}
                  className="import-progress__bar"
                  role="progressbar"
                >
                  <i style={{ width: `${images.total ? (images.done / images.total) * 100 : 0}%` }} />
                </div>
                {images.failed.length ? (
                  <span className="import-progress__failed">
                    {plural(images.failed.length, 'foto não enviada', 'fotos não enviadas')}
                  </span>
                ) : null}
              </div>
              <div className="workspace-form__actions">
                <Button
                  onClick={() => {
                    stopRef.current = true
                  }}
                  variant="secondary"
                >
                  Parar envio
                </Button>
              </div>
            </div>
          ) : null}

          {step === 'done' ? (
            <div className="import-modal__body">
              <p className="form-success">
                Importação concluída:{' '}
                {plural(result?.create_count ?? 0, 'produto criado', 'produtos criados')}
                {result?.new_categories.length
                  ? `, ${plural(result.new_categories.length, 'categoria criada', 'categorias criadas')}`
                  : ''}
                {images.total ? `, ${plural(sentImages, 'foto enviada', 'fotos enviadas')}` : ''}.
              </p>

              {images.storageMissing ? (
                <p className="form-error">
                  As fotos não foram enviadas: {images.storageMissing}
                </p>
              ) : null}

              {images.stopped || images.failed.length ? (
                <p className="import-modal__note">
                  {images.stopped
                    ? `Envio interrompido com ${plural(images.total - images.done, 'foto pendente', 'fotos pendentes')}. `
                    : ''}
                  Para tentar de novo as fotos que faltaram, importe a mesma planilha outra vez:
                  os produtos já criados são mantidos e só as fotos que faltam são enviadas.
                </p>
              ) : null}

              {images.failed.length && !images.storageMissing ? (
                <div className="import-errors">
                  <p>Fotos não enviadas:</p>
                  <ul>
                    {images.failed.slice(0, MAX_LISTED_ERRORS).map((item) => (
                      <li key={item.row}>
                        <strong>Linha {item.row}</strong> · {item.name} — {item.message}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              <div className="workspace-form__actions">
                <Button onClick={onClose}>Fechar</Button>
              </div>
            </div>
          ) : null}
        </section>
      </div>
    </ModalPortal>
  )
}

export default ProductImportModal
