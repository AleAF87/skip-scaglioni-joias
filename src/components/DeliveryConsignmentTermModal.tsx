import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Printer, X, Save, Package } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { ResellerDelivery, ResellerDeliveryItem, AppSettings } from '@/types'
import {
  formatCurrency,
  formatDate,
  formatDateTime,
  formatPhone,
  getProductDisplayPhoto,
} from '@/lib/formatters'
import { valorPorExtenso } from '@/lib/numberToWords'
import { companySettingsService } from '@/services/companySettingsService'
import { compressSignatureDataUrl } from '@/lib/signatureCompression'
import { getDeliveryBlocksSnapshot } from '@/lib/blocksSnapshot'
import { LOGO_ICON_URL } from '@/constants/branding'
import pb from '@/lib/pocketbase/client'

interface DeliveryConsignmentTermModalProps {
  delivery: ResellerDelivery | null
  isOpen: boolean
  onClose: () => void
  /** Chamado após salvar o texto do termo na entrega (recebe o texto gravado) */
  onSaved?: (termText: string) => void
}

const DEFAULT_TERM_TEXT = `Eu, portador(a) dos dados pessoais identificados nesta via, declaro ter recebido da empresa acima identificada, em consignação, a maleta com os produtos relacionados na tabela acima, em perfeito estado de conservação e funcionamento, conferindo e concordando com as quantidades e valores discriminados.

Declaro estar ciente de que os produtos permanecem em meu poder sob minha guarda e exclusiva responsabilidade enquanto estiverem consignados, comprometendo-me a: (i) revendê-los e prestar contas das vendas realizadas; (ii) devolvê-los à empresa, no mesmo estado em que os recebi, imediatamente quando solicitado; e (iii) acertar financeiramente com a empresa os produtos vendidos e/ou não devolvidos, nos prazos combinados.`

/** Fontes de foto resolvidas em lote para os itens da entrega (mapas por id). */
interface PhotoSource {
  id: string
  photos?: string[]
  image_url?: string
}

interface PhotoMaps {
  products: Map<string, PhotoSource>
  variations: Map<string, PhotoSource>
}

const EMPTY_PHOTO_MAPS: PhotoMaps = { products: new Map(), variations: new Map() }

const SAFE_ID_RE = /^[A-Za-z0-9_-]+$/

/**
 * Mecânica de impressão do termo (CSS de impressão apenas — o conteúdo do
 * documento não é alterado). O modal é renderizado INLINE (não em portal no
 * <body>), então:
 *  1. O overlay fixed e o painel com max-h/overflow viram fluxo normal de
 *     página: um elemento fixed é preso a uma única folha e o navegador corta
 *     tudo que excede a primeira página (termo de 94 itens saía em branco ou
 *     cortado). No fluxo normal o A4 pagina naturalmente em várias folhas.
 *  2. Tudo que NÃO faz parte do documento do termo (a tela do app atrás do
 *     modal, cabeçalho e botões do modal) é removido do layout impresso —
 *     o modal está aninhado dentro da árvore do app, então a poda usa :has()
 *     para preservar apenas os ancestrais do documento e o documento em si.
 *     Se o navegador não suportar :has()/:not(complexo), a regra é ignorada
 *     e nada quebra (comportamento degradado, igual ao de antes).
 */
const DELIVERY_TERM_PRINT_CSS = `
@media print {
  html, body {
    height: auto !important;
    min-height: 0 !important;
    overflow: visible !important;
    background: #ffffff !important;
  }
  /* Fora do documento do termo: fora do layout impresso (display:none, não
     visibility, que deixaria espaço em branco nas folhas). */
  body *:not(:has(#delivery-consignment-term-print-area)):not(:is(#delivery-consignment-term-print-area, #delivery-consignment-term-print-area *)) {
    display: none !important;
  }
  /* Ancestrais do documento: saem de position fixed/sticky e de qualquer
     altura/rolagem da tela para o A4 paginar naturalmente. Fundo claro. */
  body :has(#delivery-consignment-term-print-area) {
    position: static !important;
    display: block !important;
    overflow: visible !important;
    height: auto !important;
    min-height: 0 !important;
    max-height: none !important;
    background: #ffffff !important;
  }
  #delivery-consignment-term-print-area {
    position: static !important;
    overflow: visible !important;
    max-height: none !important;
  }
}
`

/** Busca em lote registros de uma coleção pelos ids (um único getFullList com filtro OR). */
async function fetchPhotoSourcesByIds(
  collection: 'products' | 'product_variations',
  ids: string[],
): Promise<Map<string, PhotoSource>> {
  const result = new Map<string, PhotoSource>()
  const safeIds = ids.filter((id) => SAFE_ID_RE.test(id))
  if (safeIds.length === 0) return result
  const filter = safeIds.map((id) => `id="${id}"`).join(' || ')
  const records = await pb.collection(collection).getFullList<PhotoSource>({ filter })
  for (const r of records) {
    if (r?.id) result.set(r.id, r)
  }
  return result
}

function useEscapeToClose(isOpen: boolean, onClose: () => void, skip: boolean) {
  useEffect(() => {
    if (!isOpen || skip) return
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [isOpen, onClose, skip])
}

export const DeliveryConsignmentTermModal: React.FC<DeliveryConsignmentTermModalProps> = ({
  delivery,
  isOpen,
  onClose,
  onSaved,
}) => {
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [termText, setTermText] = useState('')
  const [saving, setSaving] = useState(false)
  const [savedOnce, setSavedOnce] = useState(false)
  const [printing, setPrinting] = useState(false)
  const skipCloseOnPrintRef = useRef(false)
  const photoCacheRef = useRef(new Map<string, PhotoMaps>())
  const [photoMaps, setPhotoMaps] = useState<PhotoMaps>(EMPTY_PHOTO_MAPS)

  useEscapeToClose(isOpen, onClose, printing)

  // Resolve as fotos em segundo plano (não bloqueia a abertura). Cache por delivery.id.
  useEffect(() => {
    if (!isOpen || !delivery) return
    const deliveryId = delivery.id
    const cached = photoCacheRef.current.get(deliveryId)
    if (cached) {
      setPhotoMaps(cached)
      return
    }
    setPhotoMaps(EMPTY_PHOTO_MAPS)
    let cancelled = false
    const deliveryItems = delivery.items || []
    const productIds = Array.from(
      new Set(deliveryItems.map((it) => it?.product_id).filter((x): x is string => !!x)),
    )
    const variationIds = Array.from(
      new Set(deliveryItems.map((it) => it?.variation_id).filter((x): x is string => !!x)),
    )
    Promise.all([
      fetchPhotoSourcesByIds('products', productIds),
      fetchPhotoSourcesByIds('product_variations', variationIds),
    ])
      .then(([products, variations]) => {
        const maps: PhotoMaps = { products, variations }
        photoCacheRef.current.set(deliveryId, maps)
        if (!cancelled) setPhotoMaps(maps)
      })
      .catch(() => {
        /* sem foto: o termo segue sendo gerado e impresso */
      })
    return () => {
      cancelled = true
    }
  }, [isOpen, delivery?.id, delivery?.items])

  useEffect(() => {
    if (!isOpen) return
    let cancelled = false
    setSavedOnce(false)
    setTermText(delivery?.term_text || DEFAULT_TERM_TEXT)
    companySettingsService
      .getSettings()
      .then((s) => {
        if (!cancelled) setSettings(s)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [isOpen, delivery?.id, delivery?.term_text])

  useEffect(() => {
    return () => {
      document.body.style.removeProperty('overflow')
    }
  }, [])

  const items = delivery?.items || []

  const totals = useMemo(() => {
    let pieces = 0
    let total = 0
    let types = 0
    for (const it of items) {
      if (!it) continue
      types += 1
      pieces += Number(it.quantity) || 0
      total += Number(it.subtotal) || 0
    }
    if (total === 0 && items.length > 0) {
      total = items.reduce(
        (acc, it) => acc + (Number(it.quantity) || 0) * (Number(it.selling_price) || 0),
        0,
      )
    }
    return { types, pieces, total }
  }, [items])

  const reseller = delivery?.expand?.reseller

  // v0.0.391 — o termo imprime com as divisões dos blocos a partir do retrato
  // gravado na maleta: grupos de linhas na ordem dos blocos, cada um precedido
  // pela linha separadora "Bloco N". Maletas antigas (sem blocks_snapshot) ou
  // peças fora de bloco imprimem como antes — retrocompatível.
  const { groupedRows, blockDivisions } = useMemo(() => {
    const snapshot = getDeliveryBlocksSnapshot(delivery)
    if (snapshot.length === 0) {
      return {
        groupedRows: items.map((item) => ({ item, blockSeq: 0 })),
        blockDivisions: [] as Array<{ seq: number; pieces: number }>,
      }
    }
    const blockSeqOf = new Map<string, number>()
    for (const b of snapshot) {
      for (const pid of b.piece_ids) {
        if (!blockSeqOf.has(pid)) blockSeqOf.set(pid, b.seq)
      }
    }
    const rows: Array<{ item: ResellerDeliveryItem; blockSeq: number; order: number }> = []
    items.forEach((it, idx) => {
      if (!it) return
      rows.push({ item: it, blockSeq: blockSeqOf.get(it.product_id) || 0, order: idx })
    })
    rows.sort((a, b) => {
      const sa = a.blockSeq || Number.MAX_SAFE_INTEGER
      const sb = b.blockSeq || Number.MAX_SAFE_INTEGER
      if (sa !== sb) return sa - sb
      return (a.order ?? 0) - (b.order ?? 0)
    })
    return {
      groupedRows: rows,
      blockDivisions: snapshot.map((b) => ({ seq: b.seq, pieces: b.piece_ids.length })),
    }
  }, [delivery, items])

  const handleSave = async () => {
    if (!delivery || saving) return
    setSaving(true)
    try {
      let text = termText
      try {
        const compact = await compressSignatureDataUrl(text)
        if (compact && compact.length < text.length) text = compact
      } catch {
        /* compactação é opcional */
      }
      await pb.collection('reseller_deliveries').update(delivery.id, { term_text: text })
      setSavedOnce(true)
      onSaved?.(text)
    } finally {
      setSaving(false)
    }
  }

  const handlePrint = async () => {
    if (printing) return
    setPrinting(true)
    skipCloseOnPrintRef.current = true
    try {
      if (delivery && termText !== (delivery.term_text || DEFAULT_TERM_TEXT)) {
        try {
          await pb.collection('reseller_deliveries').update(delivery.id, { term_text: termText })
          setSavedOnce(true)
          onSaved?.(termText)
        } catch {
          /* impressão segue */
        }
      }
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

  const signatureUrl = (() => {
    const sig = delivery.signature_data
    if (!sig) return ''
    if (sig.startsWith('data:image')) return sig
    if (sig.startsWith('http')) return sig
    return ''
  })()

  const productPhoto = (productId?: string, variationId?: string): string => {
    if (variationId) {
      const v = photoMaps.variations.get(variationId)
      if (v?.image_url) return v.image_url
    }
    if (productId) {
      const prod = photoMaps.products.get(productId)
      const url = getProductDisplayPhoto(prod)
      if (url) return url
    }
    return ''
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-[#2D2A26]/60 backdrop-blur-xs overflow-y-auto print:p-0 print:bg-white print:static print:inset-auto print:overflow-visible"
      role="dialog"
      aria-modal="true"
      aria-label="Termo de Recebimento de Maleta"
    >
      <style>{DELIVERY_TERM_PRINT_CSS}</style>
      <div className="relative w-full max-w-4xl bg-white rounded-2xl shadow-2xl border border-[#E5DFD5] overflow-hidden flex flex-col max-h-[92dvh] print:max-w-none print:max-h-none print:shadow-none print:border-none print:rounded-none print:m-0 print:static print:overflow-visible">
        {/* Header bar (somente tela) */}
        <div className="px-5 py-4 border-b border-[#E5DFD5] flex items-center justify-between bg-[#FDFBF7] print:hidden">
          <div className="flex items-center gap-2 text-[#7A5C2E]">
            <Package className="h-5 w-5" />
            <h2 className="font-serif font-bold text-lg text-[#2D2A26]">
              Termo de Recebimento de Maleta
            </h2>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={handleSave}
              disabled={saving}
              className="border-[#C6A664] text-[#7A5C2E] hover:bg-[#F3EAD8] text-xs flex items-center gap-1.5"
            >
              <Save className="h-3.5 w-3.5" />
              {saving ? 'Salvando…' : savedOnce ? 'Texto salvo' : 'Salvar texto'}
            </Button>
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
            id="delivery-consignment-term-print-area"
            className="mx-auto bg-white text-[#2D2A26] shadow print:shadow-none w-full max-w-[820px] print:max-w-none px-6 py-8 sm:px-10 sm:py-12 print:px-0 print:py-0"
          >
            {/* Nome da revendedora: grande e centralizado no topo da primeira página */}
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
                  {settings?.company_legal_name && (
                    <p className="text-[11px] text-[#6B655E]">{settings.company_legal_name}</p>
                  )}
                  {settings?.company_cnpj && (
                    <p className="text-[11px] text-[#6B655E]">CNPJ: {settings.company_cnpj}</p>
                  )}
                  <p className="text-[11px] text-[#6B655E]">
                    {[settings?.company_address_city, settings?.company_address_state]
                      .filter(Boolean)
                      .join(' / ')}
                  </p>
                  <p className="text-[11px] text-[#6B655E]">
                    {[settings?.company_phone, settings?.company_email].filter(Boolean).join(' • ')}
                  </p>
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

            {/* Título */}
            <h1 className="text-center font-serif text-base font-bold uppercase tracking-wide text-[#2D2A26] mt-5">
              Romaneio e Termo de Responsabilidade de Entrega de Maleta
            </h1>

            {/* Dados da revendedora */}
            <div className="mt-4 text-[12px] leading-relaxed">
              <p>
                <span className="font-semibold text-[#7A5C2E]">Revendedora:</span>{' '}
                <span className="font-bold">{resellerName || '—'}</span>
                {reseller?.document && (
                  <>
                    {' '}
                    • <span className="text-[#6B655E]">CPF/CNPJ:</span> {reseller.document}
                  </>
                )}
                {reseller?.phone && (
                  <>
                    {' '}
                    • <span className="text-[#6B655E]">Tel:</span> {formatPhone(reseller.phone)}
                  </>
                )}
              </p>
              {delivery?.return_deadline && (
                <p>
                  <span className="font-semibold text-[#7A5C2E]">Prazo de devolução:</span>{' '}
                  <span className="font-bold">{formatDate(delivery.return_deadline)}</span>
                </p>
              )}
              {(reseller?.city || reseller?.state) && (
                <p>
                  <span className="text-[#6B655E]">Cidade/UF:</span>{' '}
                  {[reseller.city, reseller.state].filter(Boolean).join('/')}
                </p>
              )}
            </div>

            {/* Tabela de produtos */}
            <table className="w-full mt-4 text-[11px] border-collapse border border-[#E5DFD5]">
              <thead className="print:table-header-group bg-[#F3EAD8] text-[#7A5C2E]">
                <tr className="border-b border-[#E5DFD5]">
                  <th className="p-2 text-center w-[52px]">Foto</th>
                  <th className="p-2 text-left">Produto</th>
                  <th className="p-2 text-left">Código</th>
                  <th className="p-2 text-left">Variação</th>
                  <th className="p-2 text-center">Qtde</th>
                  <th className="p-2 text-right">Vlr unit.</th>
                  <th className="p-2 text-right">Subtotal</th>
                  <th className="p-2 text-center w-12">Conferido</th>
                </tr>
              </thead>
              <tbody>
                {items.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="p-3 text-center text-[#6B655E]">
                      Nenhum produto registrado nesta entrega.
                    </td>
                  </tr>
                ) : (
                  groupedRows.map(({ item, blockSeq }, index) => {
                    const photo = productPhoto(item?.product_id, item?.variation_id)
                    // sem foto: célula discreta "Sem foto" (nunca bloqueia o termo)
                    const prevSeq = index > 0 ? groupedRows[index - 1].blockSeq : 0
                    const showBlockHeader = blockSeq > 0 && (index === 0 || prevSeq !== blockSeq)
                    return (
                      <React.Fragment key={`${item?.product_id || 'item'}-${index}`}>
                        {showBlockHeader && (
                          <tr className="break-inside-avoid">
                            <td
                              colSpan={8}
                              className="p-1 text-[10px] uppercase tracking-widest text-[#7A5C2E] font-bold border-b border-[#7A5C2E]/40 bg-[#FDFBF7]"
                            >
                              Bloco {blockSeq}
                            </td>
                          </tr>
                        )}
                        <tr className="border-b border-[#E5DFD5] break-inside-avoid">
                          <td className="p-1.5 text-center align-middle">
                            {photo ? (
                              <img
                                src={photo}
                                alt={item?.description || 'Produto da entrega'}
                                width={36}
                                height={36}
                                loading="lazy"
                                className="w-9 h-9 object-cover rounded border border-[#E5DFD5] mx-auto bg-white"
                              />
                            ) : (
                              <span className="text-[9px] text-[#B0A99E] italic">Sem foto</span>
                            )}
                          </td>
                          <td className="p-2 font-medium align-middle">
                            {item?.description || '—'}
                          </td>
                          <td className="p-2 font-mono align-middle">{item?.code || '—'}</td>
                          <td className="p-2 align-middle">{item?.variation_sku || '—'}</td>
                          <td className="p-2 text-center align-middle font-semibold">
                            {item?.quantity ?? 0}
                          </td>
                          <td className="p-2 text-right align-middle">
                            {formatCurrency(item?.selling_price)}
                          </td>
                          <td className="p-2 text-right align-middle font-semibold">
                            {formatCurrency(
                              item?.subtotal ??
                                (Number(item?.quantity) || 0) * (Number(item?.selling_price) || 0),
                            )}
                          </td>
                          <td className="p-2 text-center align-middle text-base text-[#7A5C2E]">
                            ☐
                          </td>
                        </tr>
                      </React.Fragment>
                    )
                  })
                )}
              </tbody>
            </table>

            {/* Texto de responsabilidade EDITÁVEL */}
            <div className="mt-5 print:mt-4">
              <div className="flex items-center justify-between print:hidden">
                <p className="text-[11px] font-semibold text-[#7A5C2E] uppercase tracking-wide">
                  Texto de responsabilidade (editável)
                </p>
                <span className="text-[10px] text-[#6B655E]">
                  Salvo na entrega ao salvar/imprimir
                </span>
              </div>
              <Textarea
                id="term-text-area"
                value={termText}
                onChange={(e) => setTermText(e.target.value)}
                rows={6}
                aria-label="Texto de responsabilidade do termo"
                className="mt-1 min-h-[120px] text-[12px] leading-relaxed bg-white border-[#E5DFD5] resize-y print:hidden"
              />
              <div className="hidden print:block whitespace-pre-wrap text-[11.5px] leading-relaxed text-[#2D2A26] mt-3 border-t border-[#E5DFD5] pt-3 break-inside-avoid">
                {termText}
              </div>
            </div>

            {/* Divisões por bloco (retrato gravado na maleta; maletas antigas não têm e imprimem sem isto) */}
            {blockDivisions.length > 0 && (
              <div className="mt-4 print:mt-3 text-[11.5px] break-inside-avoid border border-[#E5DFD5] rounded-lg bg-[#FDFBF7] p-3">
                <p className="font-semibold uppercase tracking-wide text-[#7A5C2E] text-[10px] mb-1">
                  Divisões por bloco
                </p>

                <p>
                  {blockDivisions
                    .map((b) => `Bloco ${b.seq} (${b.pieces} peça${b.pieces === 1 ? '' : 's'})`)
                    .join(' • ')}
                </p>
              </div>
            )}

            {/* Rodapé: totais */}
            <div className="mt-5 print:mt-4 grid grid-cols-1 gap-1 text-[12px] break-inside-avoid bg-[#FDFBF7] p-3 rounded-lg border border-[#E5DFD5]">
              <p>
                <span className="font-semibold text-[#7A5C2E]">Total de tipos:</span>{' '}
                <span className="font-bold">{totals.types}</span>
              </p>
              <p>
                <span className="font-semibold text-[#7A5C2E]">Total de peças:</span>{' '}
                <span className="font-bold">{totals.pieces}</span>
              </p>
              <p>
                <span className="font-semibold text-[#7A5C2E]">Valor total consignado:</span>{' '}
                <span className="font-bold text-sm text-[#7A5C2E]">
                  {formatCurrency(totals.total)}
                </span>
              </p>
              {delivery?.return_deadline && (
                <p>
                  <span className="font-semibold text-[#7A5C2E]">Prazo de devolução:</span>{' '}
                  <span className="font-bold">{formatDate(delivery.return_deadline)}</span>
                </p>
              )}
              <p className="text-[11.5px] text-[#2D2A26]">
                <span className="font-semibold text-[#7A5C2E]">Valor por extenso:</span>{' '}
                {valorPorExtenso(totals.total)}
              </p>
            </div>

            {/* Assinaturas */}
            <div className="mt-8 print:mt-6 grid grid-cols-1 sm:grid-cols-2 gap-8 break-inside-avoid">
              {/* Assinatura da revendedora */}
              <div className="flex flex-col items-center justify-end">
                {signatureUrl ? (
                  <img
                    src={signatureUrl}
                    alt="Assinatura digital da revendedora"
                    className="h-14 object-contain max-w-full"
                  />
                ) : (
                  <div className="h-14" />
                )}
                <div className="w-full border-t border-[#2D2A26] pt-1 mt-0.5 text-center">
                  <p className="text-[11px] font-bold text-[#2D2A26]">
                    {resellerName || 'Assinatura da revendedora'}
                  </p>
                  {delivery.signed_at && (
                    <p className="text-[10px] text-[#6B655E]">
                      Assinado em: {formatDateTime(delivery.signed_at)}
                    </p>
                  )}
                </div>
              </div>

              {/* Assinatura da empresa (sem nome de operador) */}
              <div className="flex flex-col items-center justify-end">
                <div className="h-14" />
                <div className="w-full border-t border-[#2D2A26] pt-1 mt-0.5 text-center">
                  <p className="text-[11px] font-bold text-[#2D2A26]">Scaglioni Joias</p>
                </div>
              </div>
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
