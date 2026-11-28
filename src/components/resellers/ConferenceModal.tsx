import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  Barcode,
  CheckCircle2,
  ClipboardCheck,
  Loader2,
  Package,
  RotateCcw,
  Search,
  Trash2,
  ZoomIn,
} from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ImageLightbox } from '@/components/ImageLightbox'
import { productService } from '@/services/productService'
import { conferenceService, ConferenceEntry } from '@/services/conferenceService'
import { getFileUrl, getProductDisplayPhoto } from '@/lib/formatters'
import { isExactCodeMatch, matchesProductQuery } from '@/lib/barcodeSearch'
import { getProductFullName } from '@/types/labelContent'
import { DraftBasketItem } from '@/services/deliveryDraftService'
import { Product } from '@/types'

/**
 * Modal de CONFERÊNCIA da maleta — apenas conferência, nada oficial.
 *
 * - Coluna esquerda: produtos incluídos na maleta (rascunho).
 * - Coluna direita: tabela que se preenche conforme o usuário digita na busca
 *   ou dispara o leitor de código de barras (o leitor global da página continua
 *   funcionando dentro do modal).
 * - O produto "sai" da esquerda e "entra" na direita; um botão o devolve.
 * - Estado 100% em localStorage — não altera rascunho, posse, estoque nem a
 *   entrega oficial.
 */

const SCAN_BURST_GAP_MS = 120
const SCAN_MIN_LENGTH = 3

interface ConferenceModalProps {
  open: boolean
  onClose: () => void
  resellerId: string
  draftItems: DraftBasketItem[]
}

function isSameBasketProduct(a: Product, b: Product): boolean {
  return a.id === b.id && (a.selected_variation_id || null) === (b.selected_variation_id || null)
}

export function ConferenceModal({ open, onClose, resellerId, draftItems }: ConferenceModalProps) {
  const [entries, setEntries] = useState<ConferenceEntry[]>([])
  const [search, setSearch] = useState('')
  const [scanInput, setScanInput] = useState('')
  const [scanAlert, setScanAlert] = useState<string | null>(null)
  const [isProcessingScan, setIsProcessingScan] = useState(false)

  // Lightbox de fotos
  const [lightboxOpen, setLightboxOpen] = useState(false)
  const [lightboxPhotos, setLightboxPhotos] = useState<string[]>([])
  const [lightboxTitle, setLightboxTitle] = useState('')
  const [lightboxIndex, setLightboxIndex] = useState(0)

  // ---------------------------------------------------------------------
  // Carga / persistência (localStorage)
  // ---------------------------------------------------------------------
  useEffect(() => {
    if (!open || !resellerId) return
    setEntries(conferenceService.get(resellerId))
    setScanAlert(null)
  }, [open, resellerId])

  const persistEntries = useCallback(
    (next: ConferenceEntry[]) => {
      setEntries(next)
      conferenceService.save(resellerId, next)
    },
    [resellerId],
  )

  // ---------------------------------------------------------------------
  // Conferir um produto: sai da esquerda, entra na direita
  // ---------------------------------------------------------------------
  const conferenceProduct = useCallback(
    (prod: Product, source: 'basket' | 'extra') => {
      setScanAlert(null)
      const existing = entries.find((e) => isSameBasketProduct(e.product, prod))
      if (existing) {
        const nextQty = existing.quantity + 1
        persistEntries(
          entries.map((e) =>
            isSameBasketProduct(e.product, prod) ? { ...e, quantity: nextQty } : e,
          ),
        )
        toast.success(`+1 conferida — ${prod.code} (${nextQty} na conferência)`)
        return
      }
      const entry: ConferenceEntry = {
        draftItemId:
          source === 'basket' ? `basket:${prod.id}:${prod.selected_variation_id || ''}` : '',
        product: prod,
        quantity: 1,
        selling_price: prod.selling_price || 0,
        source,
      }
      persistEntries([...entries, entry])
      toast.success(`Conferido: ${prod.code}`)
    },
    [entries, persistEntries],
  )

  const processScan = useCallback(
    async (rawCode: string) => {
      const code = (rawCode || '').trim()
      if (!code) return
      setIsProcessingScan(true)
      setScanAlert(null)
      try {
        // 1. Preferência: produto que já está na maleta (caso normal)
        const inBasket = draftItems.find((it) => isExactCodeMatch(it.product, code))
        if (inBasket) {
          conferenceProduct(inBasket.product, 'basket')
          return
        }
        // 2. Caso contrário resolve no cadastro (ex.: peça a mais na maleta)
        let found: Product | undefined = undefined
        try {
          const resolved = await productService.resolveBarcode(code)
          if (resolved?.matched && resolved.product) {
            found = resolved.product as Product
          } else if (resolved?.ambiguous && resolved.variations?.length) {
            setScanAlert(
              resolved.message ||
                `Código possui variações (${resolved.variations.map((v) => v.variacao).join(', ')}). Leia o código completo da variação.`,
            )
            return
          }
        } catch {
          /* fallback abaixo */
        }
        if (!found) {
          const res = await productService.getProducts({ search: code, perPage: 10 })
          found = res.items.find((p) => isExactCodeMatch(p, code))
        }
        if (!found) {
          setScanAlert(`Código "${code}" não encontrado no cadastro de produtos.`)
          return
        }
        if (
          !found.selected_variation_id &&
          (found.expand?.['product_variations(product)'] || []).length > 0
        ) {
          setScanAlert(
            `O código "${found.code}" possui variações. Leia o código completo da variação.`,
          )
          return
        }
        conferenceProduct(found, 'extra')
      } finally {
        setIsProcessingScan(false)
      }
    },
    [draftItems, conferenceProduct],
  )

  // Fila de 1 slot: leitura durante consulta pendente não se perde
  const processScanRef = useRef(processScan)
  processScanRef.current = processScan
  const isProcessingRef = useRef(false)
  const pendingScanRef = useRef<string | null>(null)

  const enqueueScan = useCallback((code: string) => {
    if (isProcessingRef.current) {
      pendingScanRef.current = code
      return
    }
    isProcessingRef.current = true
    void processScanRef.current(code).finally(() => {
      isProcessingRef.current = false
      const next = pendingScanRef.current
      pendingScanRef.current = null
      if (next) enqueueScan(next)
    })
  }, [])

  // Leitor global ATIVO também dentro do modal (modal aberto)
  useEffect(() => {
    if (!open) return
    let buffer = ''
    let lastKeyTime = 0

    const onKeyDown = (e: KeyboardEvent) => {
      const now = Date.now()
      const gap = now - lastKeyTime
      lastKeyTime = now

      if (e.key === 'Enter') {
        if (buffer.length >= SCAN_MIN_LENGTH) {
          e.preventDefault()
          const code = buffer
          buffer = ''
          enqueueScan(code)
        }
        return
      }
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        buffer = gap > SCAN_BURST_GAP_MS ? e.key : buffer + e.key
        const target = e.target as HTMLElement | null
        if (
          buffer.length >= 2 &&
          target &&
          (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')
        ) {
          e.preventDefault()
        }
      }
    }

    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [open, enqueueScan])

  // ---------------------------------------------------------------------
  // Devolver / remover
  // ---------------------------------------------------------------------
  const returnToBasket = useCallback(
    (entry: ConferenceEntry) => {
      persistEntries(entries.filter((e) => !isSameBasketProduct(e.product, entry.product)))
    },
    [entries, persistEntries],
  )

  const removeExtraEntry = useCallback(
    (entry: ConferenceEntry) => {
      persistEntries(entries.filter((e) => !isSameBasketProduct(e.product, entry.product)))
    },
    [entries, persistEntries],
  )

  // ---------------------------------------------------------------------
  // Derivados
  // ---------------------------------------------------------------------
  const conferencedProducts = useMemo(
    () => new Set(entries.map((e) => `${e.product.id}:${e.product.selected_variation_id || ''}`)),
    [entries],
  )

  // Coluna ESQUERDA: itens da maleta ainda não conferidos
  const leftItems = useMemo(
    () =>
      draftItems.filter(
        (it) =>
          !conferencedProducts.has(`${it.product.id}:${it.product.selected_variation_id || ''}`),
      ),
    [draftItems, conferencedProducts],
  )

  const filterText = search.trim().toLowerCase()
  const leftFiltered = useMemo(
    () =>
      filterText
        ? leftItems.filter((it) => matchesProductQuery(it.product, filterText))
        : leftItems,
    [leftItems, filterText],
  )
  const entriesFiltered = useMemo(
    () =>
      filterText ? entries.filter((e) => matchesProductQuery(e.product, filterText)) : entries,
    [entries, filterText],
  )

  const leftQty = leftItems.reduce((acc, it) => acc + it.quantity, 0)
  const rightQty = entries.reduce((acc, e) => acc + e.quantity, 0)
  const extraCount = entries.filter((e) => e.source === 'extra').length
  const isComplete = leftItems.length === 0 && draftItems.length > 0

  const photoBox =
    'relative group h-12 w-12 rounded-lg bg-neutral-100 border border-[#E5DFD5] shrink-0 overflow-hidden flex items-center justify-center'

  const renderPhoto = (product: Product, alt: string) => {
    const photo = getProductDisplayPhoto(product)
    if (!photo) {
      return (
        <span className={`${photoBox} cursor-default`} aria-hidden="true">
          <Package className="h-5 w-5 text-[#C6A664]" />
        </span>
      )
    }
    return (
      <button
        type="button"
        onClick={() => {
          const urls: string[] = []
          if (product.photos && product.photos.length > 0 && product.id) {
            product.photos.forEach((f) => urls.push(getFileUrl('products', product.id, f)))
          }
          if (urls.length === 0 && product.image_url) urls.push(product.image_url)
          if (urls.length === 0) return
          setLightboxPhotos(urls)
          setLightboxTitle(
            `${product.code || ''} — ${getProductFullName(product) || product.description || product.nome_produto || 'Joia'}`,
          )
          setLightboxIndex(0)
          setLightboxOpen(true)
        }}
        className={`${photoBox} hover:border-[#C6A664] cursor-pointer`}
        title="Ampliar foto"
        aria-label={`Ampliar foto de ${alt}`}
      >
        <img
          src={photo}
          alt={alt}
          width={48}
          height={48}
          className="h-full w-full object-cover group-hover:scale-105 transition-transform"
        />
        <span className="absolute inset-0 bg-black/30 opacity-0 group-hover:opacity-100 flex items-center justify-center text-white">
          <ZoomIn className="h-3.5 w-3.5" />
        </span>
      </button>
    )
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-5xl w-[95vw] max-h-[90dvh] overflow-hidden flex flex-col">
        <DialogHeader className="pb-3 border-b border-[#E5DFD5]">
          <DialogTitle className="font-serif text-lg font-bold text-[#2D2A26] flex items-center gap-2">
            <ClipboardCheck className="h-5 w-5 text-[#7A5C2E]" />
            Conferência da Maleta
            <Badge variant="outline" className="border-[#C6A664] text-[#7A5C2E] text-[10px]">
              Apenas conferência — nada oficial
            </Badge>
          </DialogTitle>
          <DialogDescription className="text-xs text-[#6B655E]">
            Dispare o leitor ou digite o código na busca para conferir cada peça. A conferência é
            salva apenas neste dispositivo (localStorage) e não altera a entrega.
          </DialogDescription>
        </DialogHeader>

        {/* Barra de busca + leitor */}
        <div className="pt-3 space-y-2">
          <div className="relative">
            <Barcode className="absolute left-3 top-2.5 h-4 w-4 text-[#7A5C2E]" />
            <Input
              value={scanInput}
              onChange={(e) => setScanInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  const code = scanInput.trim()
                  if (code) {
                    setScanInput('')
                    void processScan(code)
                  }
                }
              }}
              placeholder="Digite ou dispare o leitor — o código conferido passa para a direita..."
              className="pl-9 text-sm bg-white border-[#C6A664] focus-visible:ring-[#7A5C2E] font-mono h-9"
              aria-label="Código de barras para conferir"
            />
            {isProcessingScan && (
              <Loader2 className="absolute right-3 top-2.5 h-4 w-4 text-[#7A5C2E] animate-spin" />
            )}
          </div>
          <div className="relative">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-[#A8A196]" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filtrar por código ou descrição nas duas colunas..."
              className="pl-9 text-xs bg-white"
              aria-label="Filtrar produtos da conferência"
            />
          </div>
          {scanAlert && (
            <div className="p-2 rounded-lg bg-red-100 border border-red-300 text-red-900 text-xs font-semibold flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-red-600 shrink-0" />
              <span>{scanAlert}</span>
            </div>
          )}
          <div className="flex items-center gap-2 flex-wrap text-[11px] text-[#6B655E]">
            <span>
              Na maleta: <strong className="text-[#2D2A26]">{draftItems.length}</strong> item(ns) /{' '}
              {draftItems.reduce((a, it) => a + it.quantity, 0)} peça(s)
            </span>
            <span>•</span>
            <span>
              Conferidas: <strong className="text-[#2D2A26]">{entries.length}</strong> / {rightQty}{' '}
              peça(s)
            </span>
            <span>•</span>
            <span>
              Faltam: <strong className="text-[#2D2A26]">{leftItems.length}</strong>
            </span>
            {extraCount > 0 && (
              <Badge className="bg-amber-100 text-amber-900 border border-amber-300 text-[10px]">
                {extraCount} peça(s) fora da maleta
              </Badge>
            )}
            {isComplete && (
              <Badge className="bg-emerald-100 text-emerald-900 border border-emerald-300 text-[10px] flex items-center gap-1">
                <CheckCircle2 className="h-3 w-3" /> Conferência completa
              </Badge>
            )}
          </div>
        </div>

        {/* Duas colunas */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 flex-1 min-h-0 pt-3">
          {/* Esquerda: produtos da maleta ainda não conferidos */}
          <div className="border border-[#E5DFD5] rounded-xl flex flex-col min-h-0">
            <div className="px-3 py-2 bg-[#F3EAD8]/40 border-b border-[#E5DFD5] rounded-t-xl flex items-center justify-between">
              <span className="text-xs font-bold text-[#2D2A26]">Na maleta (a conferir)</span>
              <Badge variant="outline" className="border-[#C6A664] text-[#7A5C2E] text-[10px]">
                {leftQty} peça(s)
              </Badge>
            </div>
            <div className="p-2 overflow-y-auto space-y-1.5 min-h-0 flex-1 max-h-[42dvh]">
              {leftFiltered.length === 0 ? (
                <p className="text-center py-8 text-xs text-[#8C8275]">
                  {draftItems.length === 0
                    ? 'Nenhuma peça na maleta.'
                    : leftItems.length === 0
                      ? 'Todas as peças da maleta foram conferidas.'
                      : 'Nada corresponde ao filtro.'}
                </p>
              ) : (
                leftFiltered.map((it) => (
                  <div
                    key={it.id}
                    className="flex items-center gap-2.5 p-2 rounded-lg bg-[#FDFBF7] border border-[#E5DFD5]/80"
                  >
                    {renderPhoto(
                      it.product,
                      it.product.description || it.product.nome_produto || 'Joia',
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-semibold text-[#2D2A26] truncate">
                        {getProductFullName(it.product) ||
                          it.product.description ||
                          it.product.nome_produto}
                      </p>
                      <p className="text-[11px] text-[#6B655E]">
                        <span className="font-mono font-bold text-[#7A5C2E]">
                          {it.product.code}
                          {it.product.variacao ? ` — ${it.product.variacao}` : ''}
                        </span>{' '}
                        • {it.quantity} un
                      </p>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Direita: produtos conferidos */}
          <div className="border border-[#C6A664]/60 rounded-xl flex flex-col min-h-0">
            <div className="px-3 py-2 bg-[#F3EAD8]/40 border-b border-[#E5DFD5] rounded-t-xl flex items-center justify-between">
              <span className="text-xs font-bold text-[#2D2A26]">Conferidas</span>
              <Badge variant="outline" className="border-[#C6A664] text-[#7A5C2E] text-[10px]">
                {rightQty} peça(s)
              </Badge>
            </div>
            <div className="p-2 overflow-y-auto space-y-1.5 min-h-0 flex-1 max-h-[42dvh]">
              {entriesFiltered.length === 0 ? (
                <p className="text-center py-8 text-xs text-[#8C8275]">
                  Nenhuma peça conferida ainda. Dispare o leitor ou digite o código acima.
                </p>
              ) : (
                entriesFiltered.map((e, idx) => (
                  <div
                    key={`${e.product.id}-${e.product.selected_variation_id || ''}-${idx}`}
                    className="flex items-center gap-2.5 p-2 rounded-lg bg-emerald-50/60 border border-emerald-200/70"
                  >
                    {renderPhoto(
                      e.product,
                      e.product.description || e.product.nome_produto || 'Joia',
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-semibold text-[#2D2A26] truncate">
                        {getProductFullName(e.product) ||
                          e.product.description ||
                          e.product.nome_produto}
                      </p>
                      <p className="text-[11px] text-[#6B655E] flex items-center gap-1.5 flex-wrap">
                        <span className="font-mono font-bold text-[#7A5C2E]">
                          {e.product.code}
                          {e.product.variacao ? ` — ${e.product.variacao}` : ''}
                        </span>
                        <span>•</span>
                        <span>{e.quantity} un</span>
                        {e.source === 'extra' && (
                          <Badge className="bg-amber-100 text-amber-900 border border-amber-300 text-[9px] px-1 py-0">
                            fora da maleta
                          </Badge>
                        )}
                      </p>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => returnToBasket(e)}
                        className="h-7 px-2 text-[10px] border-[#C6A664] text-[#7A5C2E] hover:bg-[#F3EAD8]"
                        aria-label={`Devolver ${e.product.code} para a coluna da maleta`}
                      >
                        <RotateCcw className="h-3 w-3 mr-1" /> Devolver
                      </Button>
                      {e.source === 'extra' && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          onClick={() => removeExtraEntry(e)}
                          className="h-7 w-7 text-[#B3261E] hover:bg-[#B3261E]/10"
                          aria-label={`Remover ${e.product.code} da conferência`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between gap-3 pt-3 border-t border-[#E5DFD5]">
          <Label className="text-[10px] text-[#8C8275] font-normal">
            Lista salva apenas neste dispositivo — nada é gravado no banco.
          </Label>
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            className="border-[#C6A664] text-[#7A5C2E] hover:bg-[#F3EAD8] text-xs h-9 px-4"
          >
            Fechar
          </Button>
        </div>

        <ImageLightbox
          open={lightboxOpen}
          onClose={() => setLightboxOpen(false)}
          photos={lightboxPhotos}
          initialIndex={lightboxIndex}
          title={lightboxTitle}
        />
      </DialogContent>
    </Dialog>
  )
}
