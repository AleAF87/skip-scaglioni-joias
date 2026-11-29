import React, { useState, useEffect, useMemo, useCallback } from 'react'
import {
  Search,
  DollarSign,
  Boxes,
  RefreshCw,
  ChevronLeft,
  ChevronRight,
  Package,
  ArrowUpDown,
} from 'lucide-react'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'
import pb from '@/lib/pocketbase/client'
import { formatCurrency, formatDateTime } from '@/lib/formatters'
import { toast } from 'sonner'

import { FinancialMovementsTab } from '@/components/movements/FinancialMovementsTab'
import { ProductMovementsTab } from '@/components/movements/ProductMovementsTab'

// ─── Período ──────────────────────────────────────────────────────────────────

export type PeriodRange = {
  /** ISO 8601 completo, inclusive para PocketBase */
  start: string
  end: string
  label: string
}

const toISOLocalEndOfDay = (d: Date): string => {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T23:59:59`
}

const toISOLocalStartOfDay = (d: Date): string => {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T00:00:00`
}

const startOfToday = (): Date => {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  return d
}

const startOfMonth = (): Date => {
  const d = new Date()
  return new Date(d.getFullYear(), d.getMonth(), 1, 0, 0, 0, 0)
}

const startOfLastMonth = (): Date => {
  const d = new Date()
  return new Date(d.getFullYear(), d.getMonth() - 1, 1, 0, 0, 0, 0)
}

const endOfLastMonth = (): Date => {
  const d = new Date()
  return new Date(d.getFullYear(), d.getMonth(), 0, 23, 59, 59, 999)
}

const buildPeriodRange = (key: string): PeriodRange => {
  const now = new Date()
  if (key === 'today') {
    return {
      start: toISOLocalStartOfDay(startOfToday()),
      end: toISOLocalEndOfDay(now),
      label: 'Hoje',
    }
  }
  if (key === 'last7') {
    const sevenDaysAgo = new Date(startOfToday())
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 6)
    return {
      start: toISOLocalStartOfDay(sevenDaysAgo),
      end: toISOLocalEndOfDay(now),
      label: 'Últimos 7 dias',
    }
  }
  if (key === 'thisMonth') {
    return {
      start: toISOLocalStartOfDay(startOfMonth()),
      end: toISOLocalEndOfDay(now),
      label: 'Este mês',
    }
  }
  if (key === 'lastMonth') {
    return {
      start: toISOLocalStartOfDay(startOfLastMonth()),
      end: toISOLocalEndOfDay(endOfLastMonth()),
      label: 'Mês anterior',
    }
  }
  // custom: usa os valores atuais nos inputs controlados
  return { start: '', end: '', label: 'Personalizado' }
}

const PERIOD_OPTIONS = [
  { value: 'today', label: 'Hoje' },
  { value: 'last7', label: 'Últimos 7 dias' },
  { value: 'thisMonth', label: 'Este mês' },
  { value: 'lastMonth', label: 'Mês anterior' },
  { value: 'custom', label: 'Personalizado' },
]

// ─── Componente ───────────────────────────────────────────────────────────────

export default function MovimentacoesPage() {
  const [tab, setTab] = useState<'financial' | 'products'>('financial')

  // Período + busca de texto compartilhados entre as duas abas
  const [periodKey, setPeriodKey] = useState('thisMonth')
  const [customFrom, setCustomFrom] = useState('')
  const [customTo, setCustomTo] = useState('')
  const [search, setSearch] = useState('')

  const [period, setPeriod] = useState<PeriodRange>(() => buildPeriodRange('thisMonth'))
  const [reloadKey, setReloadKey] = useState(0)

  // Recalcula o período real (ISO) sempre que o atalho ou as datas mudam
  useEffect(() => {
    if (periodKey === 'custom') {
      setPeriod({
        start: customFrom ? `${customFrom}T00:00:00` : '',
        end: customTo ? `${customTo}T23:59:59` : '',
        label: 'Personalizado',
      })
      return
    }
    setPeriod(buildPeriodRange(periodKey))
  }, [periodKey, customFrom, customTo])

  const handleSearchChange = useCallback((v: string) => setSearch(v), [])

  const periodLabel = useMemo(() => {
    if (periodKey === 'custom') {
      if (customFrom && customTo)
        return `${customFrom.split('-').reverse().join('/')} — ${customTo.split('-').reverse().join('/')}`
      if (customFrom) return `De ${customFrom.split('-').reverse().join('/')}`
      if (customTo) return `Até ${customTo.split('-').reverse().join('/')}`
      return 'Sem período definido'
    }
    return buildPeriodRange(periodKey).label
  }, [periodKey, customFrom, customTo])

  return (
    <div className="space-y-6 max-w-7xl mx-auto pb-8">
      {/* Header */}
      <div className="border-b border-[#E5DFD5] pb-5">
        <div className="flex items-center gap-2 text-[#7A5C2E]">
          <ArrowUpDown className="h-5 w-5" />
          <h2 className="font-serif text-2xl font-bold tracking-tight text-[#2D2A26]">
            Movimentações
          </h2>
        </div>
        <p className="text-sm text-[#6B555E] mt-1">
          Consulta unificada de vendas, acertos, devoluções e movimentações de estoque. Página 100%
          de consulta — nenhum registro é editável aqui.
        </p>
      </div>

      {/* Filtros compartilhados (período + busca) */}
      <Card className="border-[#E5DFD5] shadow-xs">
        <CardContent className="p-4 grid grid-cols-1 md:grid-cols-3 gap-4">
          {/* Período */}
          <div className="space-y-1.5">
            <Label htmlFor="mov-periodo">Período</Label>
            <Select value={periodKey} onValueChange={setPeriodKey}>
              <SelectTrigger id="mov-periodo" aria-label="Selecionar período">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PERIOD_OPTIONS.map((o) => (
                  <SelectItem key={o.value} value={o.value}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Busca por texto */}
          <div className="space-y-1.5 md:col-span-2">
            <Label htmlFor="mov-busca">Busca</Label>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#8C8275]" />
              <Input
                id="mov-busca"
                type="text"
                autoComplete="off"
                placeholder={
                  tab === 'financial'
                    ? 'Buscar por código, cliente ou revendedora…'
                    : 'Buscar por código, nome ou código de barras…'
                }
                value={search}
                onChange={(e) => handleSearchChange(e.target.value)}
                className="pl-9"
              />
            </div>
          </div>

          {/* Intervalo personalizado */}
          {periodKey === 'custom' && (
            <>
              <div className="space-y-1.5">
                <Label htmlFor="mov-custom-from">Data inicial</Label>
                <Input
                  id="mov-custom-from"
                  type="date"
                  autoComplete="off"
                  value={customFrom}
                  onChange={(e) => setCustomFrom(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="mov-custom-to">Data final</Label>
                <Input
                  id="mov-custom-to"
                  type="date"
                  autoComplete="off"
                  value={customTo}
                  onChange={(e) => setCustomTo(e.target.value)}
                />
              </div>
              <div className="flex items-end">
                <Button
                  variant="outline"
                  size="sm"
                  className="w-full md:w-auto border-[#C6A664] text-[#7A5C2E] hover:bg-[#F3EAD8]"
                  onClick={() => {
                    setCustomFrom('')
                    setCustomTo('')
                  }}
                >
                  Limpar datas
                </Button>
              </div>
            </>
          )}

          <div className="md:col-span-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#6B555E]">
            <span>
              Período aplicado: <strong className="text-[#2D2A26]">{periodLabel}</strong>
            </span>
            <span className="italic">Compartilhado entre as abas Financeiro e Produtos</span>
          </div>
        </CardContent>
      </Card>

      {/* Abas */}
      <Tabs value={tab} onValueChange={(v) => setTab(v as 'financial' | 'products')}>
        <TabsList aria-label="Tipo de movimentação" className="grid grid-cols-2 w-full max-w-md">
          <TabsTrigger value="financial" className="flex items-center gap-1.5">
            <DollarSign className="h-3.5 w-3.5" /> Financeiro
          </TabsTrigger>
          <TabsTrigger value="products" className="flex items-center gap-1.5">
            <Boxes className="h-3.5 w-3.5" /> Produtos
          </TabsTrigger>
        </TabsList>

        <TabsContent value="financial" className="mt-4">
          <FinancialMovementsTab
            period={period}
            search={search}
            reloadKey={reloadKey}
            onReload={() => setReloadKey((k) => k + 1)}
          />
        </TabsContent>

        <TabsContent value="products" className="mt-4">
          <ProductMovementsTab period={period} search={search} reloadKey={reloadKey} />
        </TabsContent>
      </Tabs>
    </div>
  )
}

// Nota: 'pb' e 'toast' são referenciados pelos componentes filhos; mantidos aqui
// para evitar remoção acidental durante refatoração.
void pb
void toast
void RefreshCw
void Package
void Badge
