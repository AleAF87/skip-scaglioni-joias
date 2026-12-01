import React, { useMemo, useRef, useState, useEffect } from 'react'
import { Printer, X, ClipboardList } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ResellerDelivery, AppSettings } from '@/types'
import { formatCurrency, formatDateTime, formatPhone } from '@/lib/formatters'
import { companySettingsService } from '@/services/companySettingsService'
import { getDeliveryBlocksSnapshot } from '@/lib/blocksSnapshot'
import { LOGO_ICON_URL } from '@/constants/branding'

interface PickingListModalProps {
  delivery: ResellerDelivery | null
  isOpen: boolean
  onClose: () => void
}

/**
 * Lista de Separação da maleta — documento de separação FÍSICA das peças,
 * IMPRESSO À PARTE (separado do Termo de Recebimento, que não é alterado).
 *
 * - Produtos em layout de lista, na MESMA ORDEM em que foram inclusos na
 *   maleta (mais antigos primeiro, a ordem do romaneio/Termo).
 * - Um separador vertical discreto (linha à esquerda) marca a divisão de cada
 *   bloco, com o nome do bloco de forma discreta (ex.: "bloco 2").
 * - Peça posicionada via "focar" para um bloco aparece onde foi inserida
 *   (blocks_snapshot.piece_ids mantém a ordem de inserção de cada bloco).
 * - Retrocompatível: maletas sem blocks_snapshot imprimem como lista simples,
 *   sem separadores.
 * - Vaga "Conferido": cada linha traz um quadradinho para marcar à mão na
 *   separação física.
 */

const PICKING_PRINT_CSS = `
@media print {
  html, body {
    height: auto !important;
    min-height: 0 !important;
    overflow: visible !important;
    background: #ffffff !important;
  }
  body *:not(:has(#picking-list-print-area)):not(:is(#picking-list-print-area, #picking-list-print-area *)) {
    display: none !important;
  }
  body :has(#picking-list-print-area) {
    position: static !important;
    display: block !important;
    overflow: visible !important;
    height: auto !important;
    min-height: 0 !important;
    max-height: none !important;
    background: #ffffff !important;
  }
  #picking-list-print-area {
    position: static !important;
    overflow: visible !important;
    max-height: none !important;
  }
}
`

interface PickingRow {
  key: string
  code: string
  name: string
  qty: number
  price: number
  /** "bloco N" quando a linha abre um bloco; null = fora de bloco / lista simples */
  blockLabel: string | null
  /** True na primeira linha do bloco (recebe o separador vertical discreto). */
  blockStart: boolean
}

/** Linhas da lista na ORDEM DE INSERÇÃO (antigas primeiro) + divisões de bloco. */
function buildPickingRows(delivery: ResellerDelivery): PickingRow[] {
  const items = delivery.items || []
  const blocks = getDeliveryBlocksSnapshot(delivery)

  // Blocos achatados na ordem dos IDs: [{ productId, blockIdx }]
  const flattened: { productId: string; blockIdx: number }[] = []
  blocks.forEach((b, blockIdx) => {
    for (const pid of b.piece_ids) {
      if (pid) flattened.push({ productId: pid, blockIdx })
    }
  })

  // Sem blocos (maletas antigas): lista simples, sem separadores.
  const hasBlocks = flattened.length > 0

  // Total de ocorrências de cada produto dentro dos blocos — peças de bloco
  // consomem as ocorrências do romaneio da mais ANTIGA para a mais nova.
  const consumed = new Map<string, number>()
  const blockOfOccurrence = new Map<string, number[]>()
  // Para cada item do romaneio (antigo → novo), descobre se aquela ocorrência
  // está dentro de algum bloco: a ocorrência k do produto é de bloco quando os
  // blocos já consumiram mais do que k ocorrências anteriores a ela.
  const occurrenceCount = new Map<string, number>()
  for (const it of items) {
    const pid = it?.product_id || ''
    if (!pid) continue
    const priorCount = occurrenceCount.get(pid) || 0
    occurrenceCount.set(pid, priorCount + 1)
  }

  // Mapeia bloco de cada ocorrência: percorre os blocos acumulando consumo por
  // produto; cada entrada de bloco consome a ocorrência livre mais antiga.
  const freeOccurrence = new Map<string, number>()
  for (const flat of flattened) {
    const pid = flat.productId
    const occ = freeOccurrence.get(pid) || 0
    freeOccurrence.set(pid, occ + 1)
    const arr = blockOfOccurrence.get(pid) || []
    arr[occ] = flat.blockIdx
    blockOfOccurrence.set(pid, arr)
  }

  // Ocorrências SEM bloco: sobras (peças fora de qualquer bloco).
  const totalInBlocks = new Map<string, number>()
  for (const flat of flattened) {
    totalInBlocks.set(flat.productId, (totalInBlocks.get(flat.productId) || 0) + 1)
  }

  const rows: PickingRow[] = []
  const seenOccurrences = new Map<string, number>()
  for (const it of items) {
    const pid = it?.product_id || ''
    if (!pid) continue
    const occ = seenOccurrences.get(pid) || 0
    seenOccurrences.set(pid, occ + 1)
    const blocksForProduct = blockOfOccurrence.get(pid) || []
    const blockIdx = blocksForProduct[occ]
    const inBlock = blockIdx !== undefined && blocksForProduct.length > 0

    if (it.quantity > 1 && !inBlock) {
      // Agregado (fora de bloco): uma linha com a quantidade do romaneio,
      // EXCETO quando o produto tem ocorrências em blocos — aí cada
      // ocorrência vira linha própria para respeitar o separador.
      const remainingOutside = Math.max(0, (it.quantity || 0) - (totalInBlocks.get(pid) || 0))
      if (remainingOutside > 0) {
        rows.push({
          key: `${pid}-out-${occ}`,
          code: it?.code || '',
          name: it?.description || '',
          qty: remainingOutside,
          price: Number(it?.selling_price) || 0,
          blockLabel: null,
          blockStart: false,
        })
      }
    }
    if (inBlock) {
      rows.push({
        key: `${pid}-in-${occ}`,
        code: it?.code || '',
        name: it?.description || '',
        qty: 1,
        price: Number(it?.selling_price) || 0,
        blockLabel: `bloco ${blocks[blockIdx].seq}`,
        blockStart: false, // preenchido abaixo
      })
    }
  }

  // Marca o início de cada bloco (primeira linha de cada bloco).
  const seenBlocks = new Set<number>()
  for (const row of rows) {
    if (row.blockLabel === null) continue
    const blockIdx = Number(row.blockLabel.replace('bloco ', '')) - 1
    if (!seenBlocks.has(blockIdx)) {
      seenBlocks.add(blockIdx)
      row.blockStart = true
    }
  }

  return rows
}

export const PickingListModal: React.FC<PickingListModalProps> = ({
  delivery,
  isOpen,
  onClose,
}) => {
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [printing, setPrinting] = useState(false)
  const skipCloseOnPrintRef = useRef(false)

  useEffect(() => {
    if (!isOpen) return
    let cancelled = false
    companySettingsService
      .getSettings()
      .then((s) => {
        if (!cancelled) setSettings(s)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [isOpen])

  useEffect(() => {
    return () => {
      document.body.style.removeProperty('overflow')
    }
  }, [])

  const reseller = delivery?.expand?.reseller

  const rows = useMemo(() => (delivery ? buildPickingRows(delivery) : []), [delivery])

  const totals = useMemo(() => {
    let pieces = 0
    for (const r of rows) pieces += r.qty
    return { pieces }
  }, [rows])

  const handlePrint = async () => {
    if (printing) return
    setPrinting(true)
    skipCloseOnPrintRef.current = true
    try {
      document.body.style.setProperty('overflow', 'hidden')
      await new Promise((r) => setTimeout(r, 80))
      window.print()
      await new Promise((r) => setTimeout(r, 150))
    } finally {
      document.body.style.removeProperty('overflow')
      setPrinting(false)
    }
  }

  if (!isOpen || !delivery) return null

  const resellerName = reseller?.name || delivery.signer_name || ''

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-[#2D2A26]/60 backdrop-blur-xs overflow-y-auto print:p-0 print:bg-white print:static print:inset-auto print:overflow-visible"
      role="dialog"
      aria-modal="true"
      aria-label="Lista de Separação da Maleta"
    >
      <style>{PICKING_PRINT_CSS}</style>
      <div className="relative w-full max-w-4xl bg-white rounded-2xl shadow-2xl border border-[#E5DFD5] overflow-hidden flex flex-col max-h-[92dvh] print:max-w-none print:max-h-none print:shadow-none print:border-none print:rounded-none print:m-0 print:static print:overflow-visible">
        {/* Header bar (somente tela) */}
        <div className="px-5 py-4 border-b border-[#E5DFD5] flex items-center justify-between bg-[#FDFBF7] print:hidden">
          <div className="flex items-center gap-2 text-[#7A5C2E]">
            <ClipboardList className="h-5 w-5" />
            <h2 className="font-serif font-bold text-lg text-[#2D2A26]">
              Lista de Separação da Maleta
            </h2>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={handlePrint}
              className="border-[#C6A664] text-[#7A5C2E] hover:bg-[#F3EAD8] text-xs flex items-center gap-1.5"
            >
              <Printer className="h-3.5 w-3.5" />
              Imprimir / Salvar como PDF
            </Button>
            <Button
              variant="ghost"
              size="icon"
              onClick={onClose}
              aria-label="Fechar"
              className="text-[#6B655E] h-8 w-8 rounded-lg"
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
        </div>

        {/* Corpo imprimível A4 retrato */}
        <div className="overflow-y-auto p-4 sm:p-6 bg-[#F7F4EE] print:overflow-visible print:p-0 print:bg-white">
          <div
            id="picking-list-print-area"
            className="mx-auto bg-white text-[#2D2A26] shadow print:shadow-none w-full max-w-[820px] print:max-w-none px-6 py-8 sm:px-10 sm:py-12 print:px-0 print:py-0"
          >
            {resellerName && (
              <h2
                className="text-center font-serif font-bold text-2xl sm:text-3xl print:text-3xl leading-tight text-[#2D2A26] mb-4 print:mb-5 break-inside-avoid"
                aria-label={`Revendedora: ${resellerName}`}
              >
                {resellerName}
              </h2>
            )}
            {/* Cabeçalho da empresa */}
            <div className="flex items-start justify-between gap-4 border-b-2 border-[#7A5C2E] pb-4">
              <div className="flex items-start gap-3">
                <img
                  src={LOGO_ICON_URL}
                  alt="Logotipo da empresa"
                  width={48}
                  height={48}
                  className="h-12 w-12 object-contain rounded-lg border border-[#E5DFD5] bg-white p-1"
                />
                <div>
                  <p className="font-serif text-lg font-bold leading-tight text-[#2D2A26]">
                    {settings?.company_trade_name || 'Scaglioni Joias'}
                  </p>
                  {settings?.company_phone && (
                    <p className="text-[11px] text-[#6B655E]">
                      {[settings.company_phone, settings.company_email].filter(Boolean).join(' • ')}
                    </p>
                  )}
                </div>
              </div>
              <div className="text-right shrink-0">
                <p className="text-[10px] uppercase tracking-widest text-[#7A5C2E] font-semibold">
                  Romaneio
                </p>
                <p className="font-mono text-sm font-bold text-[#2D2A26]">{delivery.code}</p>
                <p className="text-[11px] text-[#6B655E]">
                  Data: {formatDateTime(delivery.created)}
                </p>
              </div>
            </div>

            <h1 className="text-center font-serif text-base font-bold uppercase tracking-wide text-[#2D2A26] mt-5">
              Lista de Separação por Blocos
            </h1>

            <p className="text-center text-[11px] text-[#6B595E] mt-1 text-[#6B655E]">
              {reseller?.phone ? <>Tel: {formatPhone(reseller.phone)} • </> : null}
              {totals.pieces} peça{totals.pieces === 1 ? '' : 's'} para separar
            </p>

            {/* Lista de separação (layout de lista mantido) */}
            <div className="mt-4 text-[12px]">
              {rows.length === 0 ? (
                <p className="p-3 text-center text-[#6B655E] border border-[#E5DFD5] rounded-lg">
                  Nenhum produto registrado nesta entrega.
                </p>
              ) : (
                <ul className="divide-y divide-[#E5DFD5] border border-[#E5DFD5] rounded-lg overflow-hidden">
                  {rows.map((row, idx) => (
                    <li
                      key={`${row.key}-${idx}`}
                      className={`flex items-center gap-3 px-3 py-2 break-inside-avoid ${
                        row.blockStart
                          ? 'border-l-[3px] border-l-[#C6A664] bg-[#FDFBF7]'
                          : 'border-l-2 border-l-transparent'
                      }`}
                    >
                      <span className="w-6 text-right font-mono text-[10px] text-[#B0A99E] shrink-0">
                        {idx + 1}
                      </span>
                      <span className="font-mono text-xs font-bold text-[#7A5C2E] w-28 shrink-0 truncate">
                        {row.code || '—'}
                      </span>
                      <span className="flex-1 min-w-0 truncate">{row.name || '—'}</span>
                      {row.blockStart && (
                        <>
                          <span className="text-[10px] italic text-[#8C8275] shrink-0">
                            {row.blockLabel}
                          </span>
                          <span className="sr-only">divisão de bloco: {row.blockLabel}</span>
                        </>
                      )}
                      <span className="w-14 text-right font-mono text-[11px] text-[#6B655E] shrink-0">
                        {row.qty > 1 ? `${row.qty}×` : ''}
                      </span>
                      <span className="w-5 h-5 border border-[#B0A99E] rounded-sm shrink-0 print:border-[#6B655E]" />
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <p className="mt-6 text-center text-[10px] text-[#6B655E]">
              Documento gerado pelo sistema Scaglioni Joias — Entrega {delivery.code}
            </p>
          </div>
        </div>
      </div>
    </div>
  )
}
