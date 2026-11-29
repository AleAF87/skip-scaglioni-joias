import React, { useState, useEffect, useMemo, useCallback } from 'react'
import { ChevronLeft, ChevronRight, Package } from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import pb from '@/lib/pocketbase/client'
import { formatDateTime, getProductDisplayPhoto } from '@/lib/formatters'
import type { PeriodRange } from '@/pages/MovimentacoesPage'

// ─── Tipos internos ───────────────────────────────────────────────────────────

type ProductMovement = {
  id: string
  created: string
  product_id: string
  product_name: string
  product_code: string
  barcode: string
  type: string // entrada | saida | ajuste | importacao | ...
  old_qty: number
  new_qty: number
  diff: number
  reason: string
  operator: string
  photo_url?: string
}

const TYPE_LABELS: Record<string, string> = {
  entrada: 'Entrada',
  saida: 'Saída',
  ajuste: 'Ajuste',
  importacao: 'Importação',
}

const PAGE_SIZE = 20

interface ProductMovementsTabProps {
  period: PeriodRange
  search: string
  reloadKey: number
}

export function ProductMovementsTab({ period, search, reloadKey }: ProductMovementsTabProps) {
  const [typeFilter, setTypeFilter] = useState('all')
  const [operatorFilter, setOperatorFilter] = useState('all')

  const [items, setItems] = useState<ProductMovement[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [page, setPage] = useState(1)

  // Cache de fotos/nomes de produto para não buscar o mesmo produto várias vezes
  const productCache = useMemo(
    () => new Map<string, { name: string; code: string; photo: string }>(),
    [],
  )

  // ─── Carregamento ───────────────────────────────────────────────────────────

  const loadMovements = useCallback(async () => {
    setIsLoading(true)
    try {
      const filters: string[] = []
      if (period.start) filters.push(`created >= '${period.start}'`)
      if (period.end) filters.push(`created <= '${period.end}'`)
      const filterStr = filters.length > 0 ? filters.join(' && ') : undefined

      const movements = await pb.collection('stock_movements').getFullList<any>({
        filter: filterStr,
        sort: '-created',
      })

      const mapped: ProductMovement[] = []
      for (const m of movements || []) {
        const productId = m?.product || ''
        const productMeta = productCache.get(productId)

        mapped.push({
          id: m.id,
          created: m.created,
          product_id: productId,
          product_name: productMeta?.name || m?.product_name || '',
          product_code: productMeta?.code || m?.product_code || '',
          barcode: m?.barcode || m?.codigo_barras || '',
          type: m?.type || m?.movement_type || '',
          old_qty: m?.old_quantity ?? m?.previous_qty ?? 0,
          new_qty: m?.new_quantity ?? m?.quantity_after ?? 0,
          diff:
            m?.difference ??
            (m?.new_quantity ?? m?.quantity_after ?? 0) - (m?.old_quantity ?? m?.previous_qty ?? 0),
          reason: m?.reason || m?.origin || '',
          operator: m?.operator_name || m?.expand?.operator?.name || m?.operator || '',
        })

        // Busca metadados do produto só quando ainda não estão em cache
        if (productId && !productMeta) {
          productCache.set(productId, { name: '', code: '', photo: '' })
          pb.collection('products')
            .getOne<any>(productId)
            .then((p: any) => {
              productCache.set(productId, {
                name: p?.nome_produto || p?.description || p?.name || '',
                code: p?.code || '',
                photo: getProductDisplayPhoto(p),
              })
              // força refresh leve para pintar as fotos/nomes
              setItems((prev) => [...prev])
            })
            .catch(() => {})
        }
      }

      setItems(mapped)
      setPage(1)
    } catch (err) {
      console.error('Erro ao carregar movimentações de estoque:', err)
    } finally {
      setIsLoading(false)
    }
  }, [period, productCache])

  useEffect(() => {
    loadMovements()
  }, [loadMovements, reloadKey])

  // ─── Filtros derivados ──────────────────────────────────────────────────────

  const searchLower = (search || '').trim().toLowerCase()

  const filtered = useMemo(() => {
    return items.filter((it) => {
      if (typeFilter !== 'all' && it.type !== typeFilter) return false
      if (operatorFilter !== 'all' && (it.operator || '') !== operatorFilter) return false
      if (searchLower) {
        const haystack = `${it.product_code} ${it.product_name} ${it.barcode}`.toLowerCase()
        if (!haystack.includes(searchLower)) return false
      }
      return true
    })
  }, [items, typeFilter, operatorFilter, searchLower])

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const safePage = Math.min(page, totalPages)
  const pageItems = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE)

  const availableTypes = useMemo(() => {
    const set = new Set<string>()
    for (const it of items) if (it.type) set.add(it.type)
    return Array.from(set)
  }, [items])

  const availableOperators = useMemo(() => {
    const set = new Set<string>()
    for (const it of items) if (it.operator) set.add(it.operator)
    return Array.from(set)
  }, [items])

  // ─── Render ─────────────────────────────────────────────────────────────────

  return (
    <div className="space-y-4">
      {/* Filtros de select */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="prod-filtro-tipo">Tipo de movimentação</Label>
          <Select
            value={typeFilter}
            onValueChange={(v) => {
              setTypeFilter(v)
              setPage(1)
            }}
          >
            <SelectTrigger id="prod-filtro-tipo" aria-label="Filtrar por tipo de movimentação">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Todos os tipos</SelectItem>
              {availableTypes.map((t) => (
                <SelectItem key={t} value={t}>
                  {TYPE_LABELS[t] || t}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="prod-filtro-operador">Operador</Label>
          <Select
            value={operatorFilter}
            onValueChange={(v) => {
              setOperatorFilter(v)
              setPage(1)
            }}
          >
            <SelectTrigger id="prod-filtro-operador" aria-label="Filtrar por operador">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Todos os operadores</SelectItem>
              {availableOperators.map((o) => (
                <SelectItem key={o} value={o}>
                  {o}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* Lista */}
      <Card className="border-[#E5DFD5]">
        <CardHeader className="p-4 border-b border-[#E5DFD5] bg-[#FDFBF7]">
          <CardTitle className="font-serif text-base font-bold text-[#2D2A26]">
            Movimentações de Estoque ({filtered.length})
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0 overflow-x-auto">
          {isLoading ? (
            <p className="py-10 text-center text-xs text-[#8C8275]">Carregando movimentações…</p>
          ) : pageItems.length === 0 ? (
            <p className="py-10 text-center text-xs text-[#8C8275]">
              Nenhuma movimentação no período
            </p>
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="bg-[#FDFBF7] text-[#6B555E] uppercase font-semibold border-b border-[#E5DFD5]">
                <tr>
                  <th className="py-2.5 px-3">Data/Hora</th>
                  <th className="py-2.5 px-3">Produto</th>
                  <th className="py-2.5 px-3">Tipo</th>
                  <th className="py-2.5 px-3 text-center">Antes → Depois</th>
                  <th className="py-2.5 px-3 text-center">Diferença</th>
                  <th className="py-2.5 px-3">Origem/Motivo</th>
                  <th className="py-2.5 px-3">Operador</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5DFD5]">
                {pageItems.map((it) => {
                  const meta = productCache.get(it.product_id)
                  const displayName = it.product_name || meta?.name || ''
                  const displayCode = it.product_code || meta?.code || ''
                  const photoUrl = it.photo_url ?? meta?.photo ?? ''

                  return (
                    <tr key={it.id} className="hover:bg-[#FDFBF7]">
                      <td className="py-2.5 px-3 text-[#6B555E] whitespace-nowrap">
                        {formatDateTime(it.created)}
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="flex items-center gap-2.5">
                          {photoUrl ? (
                            <img
                              src={photoUrl}
                              alt={displayName || 'Produto'}
                              className="h-9 w-9 rounded-md object-cover border border-[#E5DFD5]"
                              width={36}
                              height={36}
                            />
                          ) : (
                            <div className="h-9 w-9 rounded-md bg-[#F3EAD8] border border-[#E5DFD5] flex items-center justify-center text-[#C6A664]">
                              <Package className="h-4 w-4" />
                            </div>
                          )}
                          <div className="min-w-0">
                            <strong className="font-mono text-[#7A5C2E] block">
                              {displayCode || '—'}
                            </strong>
                            <span className="text-[#2D2A26] block truncate max-w-[220px]">
                              {displayName || '—'}
                            </span>
                          </div>
                        </div>
                      </td>
                      <td className="py-2.5 px-3">
                        <Badge
                          variant="outline"
                          className="text-[10px] border-[#E5DFD5] text-[#2D2A26]"
                        >
                          {TYPE_LABELS[it.type] || it.type || '—'}
                        </Badge>
                      </td>
                      <td className="py-2.5 px-3 text-center whitespace-nowrap text-[#2D2A26]">
                        {it.old_qty} → {it.new_qty}
                      </td>
                      <td className="py-2.5 px-3 text-center font-bold whitespace-nowrap">
                        {it.diff > 0 ? (
                          <span className="text-emerald-700">+{it.diff}</span>
                        ) : it.diff < 0 ? (
                          <span className="text-red-700">{it.diff}</span>
                        ) : (
                          <span className="text-[#8C8275]">0</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-[#6B555E]">{it.reason || '—'}</td>
                      <td className="py-2.5 px-3 text-[#6B555E]">{it.operator || '—'}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>

      {/* Paginação */}
      {!isLoading && totalPages > 1 && (
        <div className="flex items-center justify-between">
          <Button
            variant="outline"
            size="sm"
            disabled={safePage <= 1}
            onClick={() => setPage(safePage - 1)}
            className="border-[#E5DFD5] text-[#2D2A26]"
          >
            <ChevronLeft className="h-4 w-4" /> Anterior
          </Button>
          <span className="text-xs text-[#6B555E]">
            Página {safePage} de {totalPages}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={safePage >= totalPages}
            onClick={() => setPage(safePage + 1)}
            className="border-[#E5DFD5] text-[#2D2A26]"
          >
            Próxima <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
      )}
    </div>
  )
}
