import React, { useState, useEffect } from 'react'
import { productService } from '@/services/productService'
import { salesService } from '@/services/salesService'
import { resellerService } from '@/services/resellerService'
import { resellerStockService } from '@/services/resellerStockService'
import { getProductTotalStock, fetchResellerStockQuantityMap } from '@/services/totalStockService'
import { DeliveryDeadlinesBoard } from '@/components/resellers/DeliveryDeadlinesBoard'
import type { ResellerDelivery } from '@/types'
import pb from '@/lib/pocketbase/client'
import { formatCurrency, formatDateTime } from '@/lib/formatters'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  TrendingUp,
  DollarSign,
  Gem,
  Boxes,
  Handshake,
  AlertTriangle,
  ArrowUpRight,
  ShoppingCart,
  Mic,
  Sparkles,
  Users2,
} from 'lucide-react'
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  CartesianGrid,
} from 'recharts'
import { Link } from 'react-router-dom'
import { useAuth } from '@/contexts/AuthContext'

export default function Dashboard() {
  const { isSuperAdmin, canManageInternal } = useAuth()
  const [deadlineDeliveries, setDeadlineDeliveries] = useState<ResellerDelivery[]>([])
  const [salesToday, setSalesToday] = useState(0)
  const [salesMonth, setSalesMonth] = useState(0)
  const [totalStockPieces, setTotalStockPieces] = useState(0)
  const [totalStockValue, setTotalStockValue] = useState(0)
  const [consignedPieces, setConsignedPieces] = useState(0)
  const [openConsignmentsCount, setOpenConsignmentsCount] = useState(0)
  const [recentSales, setRecentSales] = useState<any[]>([])
  const [lowStockProducts, setLowStockProducts] = useState<any[]>([])
  const [chartSales7Days, setChartSales7Days] = useState<any[]>([])
  const [categoryData, setCategoryData] = useState<any[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let isMounted = true
    let debounceTimer: any = null

    const fetchMetrics = async (silent = false) => {
      if (!silent) {
        setLoading(true)
      }
      try {
        const [
          prodRes,
          salesRes,
          resellerSalesRes,
          consignRes,
          settingsRes,
          resellerMap,
          resellerStockRes,
        ] = await Promise.all([
          pb.collection('products').getFullList({ expand: 'type' }),
          pb.collection('sales').getFullList({ sort: '-created', expand: 'customer,operator' }),
          pb
            .collection('reseller_sales')
            .getFullList()
            .catch(() => []),
          pb.collection('consignment_lists').getFullList(),
          pb.collection('settings').getFullList(),
          fetchResellerStockQuantityMap(),
          pb
            .collection('reseller_stock_items')
            .getFullList({ filter: 'quantity > 0' })
            .catch(() => []),
        ])

        if (!isMounted) return

        if (canManageInternal) {
          // v0.0.392: maletas de todas as revendedoras para o quadro de prazos no Dashboard
          resellerStockService
            .getDeliveries({})
            .then((dels) => {
              if (isMounted) setDeadlineDeliveries(dels)
            })
            .catch((err) => console.error('Erro ao carregar maletas (quadro de prazos):', err))
        }

        // Stock totals (estoque total somado: geral + e-commerce + revendedoras)
        let pieces = 0
        let value = 0
        const lowStock: any[] = []
        const typeCounter: { [key: string]: number } = {}

        prodRes.forEach((p: any) => {
          const resQty = resellerMap.get(p.id) || 0
          const qty = getProductTotalStock(p, resQty)
          pieces += qty
          value += qty * (p.selling_price || 0)

          // Regra da usuária: o alerta ativa quando a quantidade atual atinge o estoque mínimo (30% do inicial gravado)
          const initial =
            typeof p.qtde_inicial === 'number' && p.qtde_inicial > 0 ? p.qtde_inicial : qty || 1
          const effectiveMin =
            p.minimum_quantity && p.minimum_quantity > 0
              ? p.minimum_quantity
              : Math.max(1, Math.round(initial * 0.3))

          if (qty <= effectiveMin) {
            lowStock.push({ ...p, totalStock: qty })
          }
          const typeName = p.expand?.type?.name || 'Não informado'
          typeCounter[typeName] = (typeCounter[typeName] || 0) + qty
        })

        setTotalStockPieces(pieces)
        setTotalStockValue(value)
        setLowStockProducts(lowStock.slice(0, 5))

        // Category chart data
        const catChart = Object.keys(typeCounter).map((name) => ({
          name,
          value: typeCounter[name],
        }))
        setCategoryData(catChart)

        // Sales metrics
        const now = new Date()
        const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
        const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1).getTime()

        let todaySum = 0
        let monthSum = 0

        // Last 7 days bucket
        const days7Map: { [key: string]: number } = {}
        for (let i = 6; i >= 0; i--) {
          const d = new Date()
          d.setDate(d.getDate() - i)
          const dayLabel = d.toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit' })
          days7Map[dayLabel] = 0
        }

        const sumSale = (sVal: number, sDate: Date) => {
          const sTime = sDate.getTime()

          if (sTime >= startOfDay) todaySum += sVal
          if (sTime >= startOfMonth) monthSum += sVal

          // Check if in 7 days
          const diffDays = Math.floor((now.getTime() - sTime) / (1000 * 60 * 60 * 24))
          if (diffDays <= 6 && diffDays >= 0) {
            const dayLabel = sDate.toLocaleDateString('pt-BR', {
              weekday: 'short',
              day: '2-digit',
            })
            if (days7Map[dayLabel] !== undefined) {
              days7Map[dayLabel] += sVal
            }
          }
        }

        salesRes.forEach((s: any) => {
          if (s.status === 'completed') {
            sumSale(s.total || 0, new Date(s.created))
          }
        })

        // Vendas do PDV da revendedora (reseller_sales) entram no quadro de vendas
        resellerSalesRes.forEach((s: any) => {
          if (s.status === 'completed') {
            sumSale(s.total || 0, new Date(s.created))
          }
        })

        setSalesToday(todaySum)
        setSalesMonth(monthSum)
        setRecentSales(salesRes.slice(0, 5))

        setChartSales7Days(
          Object.keys(days7Map).map((day) => ({
            day,
            total: days7Map[day],
          })),
        )

        // Consignments metrics — soma listas em aberto + saldo real com revendedoras
        let openConsignCount = 0
        let totalConsignedPieces = 0

        consignRes.forEach((c: any) => {
          if (c.status === 'pending' || c.status === 'accepted' || c.status === 'in_progress') {
            openConsignCount++
            try {
              const items = Array.isArray(c.items) ? c.items : JSON.parse(c.items || '[]')
              items.forEach((it: any) => {
                totalConsignedPieces += it.quantity || 0
              })
            } catch {
              /* intentionally ignored */
            }
          }
        })

        // Se houver itens na collection direta de estoque de revendedoras, unifica ou prioriza
        if (Array.isArray(resellerStockRes) && resellerStockRes.length > 0) {
          let directCount = 0
          resellerStockRes.forEach((item: any) => {
            directCount += Number(item.quantity) || 0
          })
          if (directCount > 0) {
            totalConsignedPieces = directCount
          }
        }

        setOpenConsignmentsCount(openConsignCount)
        setConsignedPieces(totalConsignedPieces)
      } catch (err) {
        console.error(err)
      } finally {
        if (isMounted && !silent) {
          setLoading(false)
        }
      }
    }

    // Carga inicial
    fetchMetrics(false)

    // Debounce leve (400ms) para não recarregar em rajadas
    const scheduleRefresh = () => {
      if (debounceTimer) clearTimeout(debounceTimer)
      debounceTimer = setTimeout(() => {
        if (isMounted) {
          fetchMetrics(true)
        }
      }, 400)
    }

    // Subscrição em tempo real para coleções que afetam os KPIs do Dashboard:
    // sales (vendas do PDV admin), reseller_sales (vendas de revendedora), products (estoque/produtos),
    // reseller_stock_items (estoque em posse), consignment_lists e reseller_deliveries
    const collectionsToWatch = [
      'sales',
      'reseller_sales',
      'products',
      'reseller_stock_items',
      'consignment_lists',
      'reseller_deliveries',
    ]
    let subscriptionsActive = true

    collectionsToWatch.forEach((colName) => {
      try {
        pb.collection(colName)
          .subscribe('*', () => {
            scheduleRefresh()
          })
          .catch((err) => {
            console.warn(`[Realtime Dashboard] Erro ao assinar ${colName}:`, err)
          })
      } catch (err) {
        console.warn(`[Realtime Dashboard] Falha ao iniciar subscribe em ${colName}:`, err)
      }
    })

    // Polling de fallback (a cada 20s)
    const pollInterval = setInterval(() => {
      if (isMounted) {
        fetchMetrics(true)
      }
    }, 20000)

    return () => {
      isMounted = false
      if (debounceTimer) clearTimeout(debounceTimer)
      clearInterval(pollInterval)
      if (subscriptionsActive) {
        subscriptionsActive = false
        collectionsToWatch.forEach((colName) => {
          try {
            pb.collection(colName)
              .unsubscribe('*')
              .catch(() => {})
          } catch {
            /* ignore */
          }
        })
      }
    }
  }, [])

  const loadDashboardMetrics = async () => {
    setLoading(true)
    try {
      const [
        prodRes,
        salesRes,
        resellerSalesRes,
        consignRes,
        settingsRes,
        resellerMap,
        resellerStockRes,
      ] = await Promise.all([
        pb.collection('products').getFullList({ expand: 'type' }),
        pb.collection('sales').getFullList({ sort: '-created', expand: 'customer,operator' }),
        pb
          .collection('reseller_sales')
          .getFullList()
          .catch(() => []),
        pb.collection('consignment_lists').getFullList(),
        pb.collection('settings').getFullList(),
        fetchResellerStockQuantityMap(),
        pb
          .collection('reseller_stock_items')
          .getFullList({ filter: 'quantity > 0' })
          .catch(() => []),
      ])

      let pieces = 0
      let value = 0
      const lowStock: any[] = []
      const typeCounter: { [key: string]: number } = {}

      prodRes.forEach((p: any) => {
        const resQty = resellerMap.get(p.id) || 0
        const qty = getProductTotalStock(p, resQty)
        pieces += qty
        value += qty * (p.selling_price || 0)

        const initial =
          typeof p.qtde_inicial === 'number' && p.qtde_inicial > 0 ? p.qtde_inicial : qty || 1
        const effectiveMin =
          p.minimum_quantity && p.minimum_quantity > 0
            ? p.minimum_quantity
            : Math.max(1, Math.round(initial * 0.3))

        if (qty <= effectiveMin) {
          lowStock.push({ ...p, totalStock: qty })
        }
        const typeName = p.expand?.type?.name || 'Não informado'
        typeCounter[typeName] = (typeCounter[typeName] || 0) + qty
      })

      setTotalStockPieces(pieces)
      setTotalStockValue(value)
      setLowStockProducts(lowStock.slice(0, 5))

      const catChart = Object.keys(typeCounter).map((name) => ({
        name,
        value: typeCounter[name],
      }))
      setCategoryData(catChart)

      const now = new Date()
      const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
      const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1).getTime()

      let todaySum = 0
      let monthSum = 0

      const days7Map: { [key: string]: number } = {}
      for (let i = 6; i >= 0; i--) {
        const d = new Date()
        d.setDate(d.getDate() - i)
        const dayLabel = d.toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit' })
        days7Map[dayLabel] = 0
      }

      const sumSale = (sVal: number, sDate: Date) => {
        const sTime = sDate.getTime()

        if (sTime >= startOfDay) todaySum += sVal
        if (sTime >= startOfMonth) monthSum += sVal

        const diffDays = Math.floor((now.getTime() - sTime) / (1000 * 60 * 60 * 24))
        if (diffDays <= 6 && diffDays >= 0) {
          const dayLabel = sDate.toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit' })
          if (days7Map[dayLabel] !== undefined) {
            days7Map[dayLabel] += sVal
          }
        }
      }

      salesRes.forEach((s: any) => {
        if (s.status === 'completed') {
          sumSale(s.total || 0, new Date(s.created))
        }
      })

      // Vendas do PDV da revendedora (reseller_sales) entram no quadro de vendas
      resellerSalesRes.forEach((s: any) => {
        if (s.status === 'completed') {
          sumSale(s.total || 0, new Date(s.created))
        }
      })

      setSalesToday(todaySum)
      setSalesMonth(monthSum)
      setRecentSales(salesRes.slice(0, 5))

      setChartSales7Days(
        Object.keys(days7Map).map((day) => ({
          day,
          total: days7Map[day],
        })),
      )

      let openConsignCount = 0
      let totalConsignedPieces = 0

      consignRes.forEach((c: any) => {
        if (c.status === 'pending' || c.status === 'accepted' || c.status === 'in_progress') {
          openConsignCount++
          try {
            const items = Array.isArray(c.items) ? c.items : JSON.parse(c.items || '[]')
            items.forEach((it: any) => {
              totalConsignedPieces += it.quantity || 0
            })
          } catch {
            /* intentionally ignored */
          }
        }
      })

      if (Array.isArray(resellerStockRes) && resellerStockRes.length > 0) {
        let directCount = 0
        resellerStockRes.forEach((item: any) => {
          directCount += Number(item.quantity) || 0
        })
        if (directCount > 0) {
          totalConsignedPieces = directCount
        }
      }

      setOpenConsignmentsCount(openConsignCount)
      setConsignedPieces(totalConsignedPieces)
    } catch (err) {
      console.error(err)
    } finally {
      setLoading(false)
    }
  }

  const COLORS = ['#C6A664', '#7A5C2E', '#E8D5A3', '#B08F4E', '#4A3B22', '#2E7D4F']

  return (
    <div className="space-y-6">
      {/* Title & Quick Actions */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-[#E5DFD5] pb-4">
        <div>
          <h1 className="font-serif text-2xl md:text-3xl font-bold text-[#2D2A26]">
            Painel Executivo
          </h1>
          <p className="text-sm text-[#6B655E] mt-1">
            Visão geral em tempo real da Scaglioni Joias: vendas, estoque, revendedoras e alertas.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isSuperAdmin && (
            <Link to="/voz">
              <Button className="bg-gradient-to-r from-[#7A5C2E] to-[#C6A664] hover:opacity-90 text-white font-semibold shadow-xs">
                <Mic className="h-4 w-4 mr-1.5" /> Cadastro por Voz
              </Button>
            </Link>
          )}
          <Link to="/pdv">
            <Button
              variant="outline"
              className="border-[#C6A664] text-[#7A5C2E] hover:bg-[#F3EAD8] font-semibold"
            >
              <ShoppingCart className="h-4 w-4 mr-1.5" /> Abrir PDV
            </Button>
          </Link>
        </div>
      </div>

      {/* 6 Metric KPI Cards */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
        <Card className="border-[#E5DFD5] bg-white shadow-xs p-3">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase text-[#6B655E]">Vendas Hoje</span>
            <span className="p-1.5 rounded-lg bg-[#2E7D4F]/10 text-[#2E7D4F]">
              <DollarSign className="h-3.5 w-3.5" />
            </span>
          </div>
          <p className="font-serif text-lg font-bold text-[#2D2A26] mt-2 truncate">
            {formatCurrency(salesToday)}
          </p>
        </Card>

        <Card className="border-[#E5DFD5] bg-white shadow-xs p-3">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase text-[#6B655E]">Vendas Mês</span>
            <span className="p-1.5 rounded-lg bg-[#C6A664]/10 text-[#7A5C2E]">
              <TrendingUp className="h-3.5 w-3.5" />
            </span>
          </div>
          <p className="font-serif text-lg font-bold text-[#2D2A26] mt-2 truncate">
            {formatCurrency(salesMonth)}
          </p>
        </Card>

        <Card className="border-[#E5DFD5] bg-white shadow-xs p-3">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase text-[#6B655E]">Em Estoque</span>
            <span className="p-1.5 rounded-lg bg-[#7A5C2E]/10 text-[#7A5C2E]">
              <Boxes className="h-3.5 w-3.5" />
            </span>
          </div>
          <p className="font-serif text-lg font-bold text-[#2D2A26] mt-2 truncate">
            {totalStockPieces}{' '}
            <span className="text-xs font-sans font-normal text-[#6B655E]">peças</span>
          </p>
        </Card>

        <Card className="border-[#E5DFD5] bg-white shadow-xs p-3">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase text-[#6B655E]">
              Valor Estoque
            </span>
            <span className="p-1.5 rounded-lg bg-[#C6A664]/15 text-[#7A5C2E]">
              <Gem className="h-3.5 w-3.5" />
            </span>
          </div>
          <p className="font-serif text-lg font-bold text-[#2D2A26] mt-2 truncate">
            {formatCurrency(totalStockValue)}
          </p>
        </Card>

        <Card className="border-[#E5DFD5] bg-white shadow-xs p-3">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase text-[#6B655E]">
              Com Revendedoras
            </span>
            <span className="p-1.5 rounded-lg bg-[#B26A00]/10 text-[#B26A00]">
              <Users2 className="h-3.5 w-3.5" />
            </span>
          </div>
          <p className="font-serif text-lg font-bold text-[#2D2A26] mt-2 truncate">
            {consignedPieces}{' '}
            <span className="text-xs font-sans font-normal text-[#6B655E]">peças</span>
          </p>
        </Card>

        <Card className="border-[#E5DFD5] bg-white shadow-xs p-3">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase text-[#6B655E]">
              Entregas Ativas
            </span>
            <span className="p-1.5 rounded-lg bg-[#7A5C2E]/10 text-[#7A5C2E]">
              <Users2 className="h-3.5 w-3.5" />
            </span>
          </div>
          <p className="font-serif text-lg font-bold text-[#2D2A26] mt-2 truncate">
            {openConsignmentsCount}{' '}
            <span className="text-xs font-sans font-normal text-[#6B655E]">entregas</span>
          </p>
        </Card>
      </div>

      {/* Quadro de prazos das maletas (v0.0.392) — mesmo quadro da página Revendedoras */}
      {canManageInternal && <DeliveryDeadlinesBoard deliveries={deadlineDeliveries} />}

      {/* Charts Section: 7-Day sales (Bar) + Product Types (Pie) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* 7 Days Sales Chart */}
        <Card className="lg:col-span-7 border-[#E5DFD5] bg-white shadow-xs">
          <CardHeader className="pb-2">
            <CardTitle className="font-serif text-lg text-[#2D2A26]">
              Vendas nos Últimos 7 Dias
            </CardTitle>
            <CardDescription className="text-xs text-[#6B655E]">
              Faturamento diário consolidado das vendas em reais (R$)
            </CardDescription>
          </CardHeader>
          <CardContent className="h-64 pt-4">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartSales7Days}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#E5DFD5" />
                <XAxis dataKey="day" stroke="#6B655E" fontSize={11} tickLine={false} />
                <YAxis
                  stroke="#6B655E"
                  fontSize={11}
                  tickLine={false}
                  tickFormatter={(val) => `R$${val}`}
                />
                <Tooltip
                  formatter={(value: any) => [formatCurrency(Number(value)), 'Vendas']}
                  contentStyle={{
                    backgroundColor: '#FFFFFF',
                    borderColor: '#E5DFD5',
                    borderRadius: '8px',
                    fontSize: '12px',
                  }}
                />
                <Bar dataKey="total" fill="#C6A664" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        {/* Categories Distribution */}
        <Card className="lg:col-span-5 border-[#E5DFD5] bg-white shadow-xs">
          <CardHeader className="pb-2">
            <CardTitle className="font-serif text-lg text-[#2D2A26]">
              Distribuição por Tipo de Joia
            </CardTitle>
            <CardDescription className="text-xs text-[#6B655E]">
              Proporção de peças cadastradas por categoria no estoque
            </CardDescription>
          </CardHeader>
          <CardContent className="h-64 flex items-center justify-center pt-2">
            {categoryData.length === 0 ? (
              <p className="text-xs text-[#6B655E]">Nenhuma joia com tipo cadastrado.</p>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={categoryData}
                    cx="50%"
                    cy="50%"
                    innerRadius={50}
                    outerRadius={80}
                    paddingAngle={4}
                    dataKey="value"
                    label={({ name, percent }) => `${name} ${(percent * 100).toFixed(0)}%`}
                    labelLine={false}
                    fontSize={10}
                  >
                    {categoryData.map((_, index) => (
                      <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip
                    formatter={(val: any) => [`${val} peças`, 'Quantidade']}
                    contentStyle={{ borderRadius: '8px', fontSize: '12px' }}
                  />
                </PieChart>
              </ResponsiveContainer>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Two columns: Recent Sales & Low Stock Alerts */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Recent Sales Table */}
        <Card className="lg:col-span-7 border-[#E5DFD5] bg-white shadow-xs overflow-hidden">
          <CardHeader className="p-4 border-b border-[#E5DFD5] flex flex-row items-center justify-between">
            <div>
              <CardTitle className="font-serif text-lg text-[#2D2A26]">
                Últimas Vendas Realizadas
              </CardTitle>
            </div>
            <Link
              to="/pdv"
              className="text-xs font-semibold text-[#7A5C2E] hover:underline flex items-center"
            >
              Novo Atendimento <ArrowUpRight className="h-3.5 w-3.5 ml-0.5" />
            </Link>
          </CardHeader>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-[#F3EAD8] text-[#2D2A26] font-semibold border-b border-[#E5DFD5]">
                  <th className="py-2.5 px-4">Código</th>
                  <th className="py-2.5 px-4">Cliente</th>
                  <th className="py-2.5 px-4">Vendedor</th>
                  <th className="py-2.5 px-4">Data</th>
                  <th className="py-2.5 px-4 text-right">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5DFD5]">
                {recentSales.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-6 text-center text-[#6B655E]">
                      Nenhuma venda registrada ainda.
                    </td>
                  </tr>
                ) : (
                  recentSales.map((s) => (
                    <tr key={s.id} className="hover:bg-[#FDFBF7]">
                      <td className="py-2.5 px-4 font-mono font-bold text-[#7A5C2E]">{s.code}</td>
                      <td className="py-2.5 px-4 font-medium text-[#2D2A26]">
                        {s.expand?.customer?.name || 'Consumidor Final'}
                      </td>
                      <td className="py-2.5 px-4 text-[#6B655E]">
                        {s.expand?.operator?.name || '—'}
                      </td>
                      <td className="py-2.5 px-4 text-[#6B655E]">{formatDateTime(s.created)}</td>
                      <td className="py-2.5 px-4 text-right font-bold text-[#2D2A26]">
                        {formatCurrency(s.total)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </Card>

        {/* Low Stock Alerts */}
        <Card className="lg:col-span-5 border-[#E5DFD5] bg-white shadow-xs">
          <CardHeader className="p-4 border-b border-[#E5DFD5] flex flex-row items-center justify-between">
            <div>
              <CardTitle className="font-serif text-lg text-[#B26A00] flex items-center gap-1.5">
                <AlertTriangle className="h-4 w-4" /> Alertas de Estoque Baixo
              </CardTitle>
            </div>
            <Link to="/estoque" className="text-xs font-semibold text-[#7A5C2E] hover:underline">
              Ver Estoque Completo
            </Link>
          </CardHeader>

          <CardContent className="p-4 divide-y divide-[#E5DFD5]">
            {lowStockProducts.length === 0 ? (
              <p className="py-6 text-center text-xs text-[#2E7D4F] font-semibold">
                ✓ Todos os produtos estão com níveis de estoque adequados!
              </p>
            ) : (
              lowStockProducts.map((p) => (
                <div key={p.id} className="py-2.5 flex items-center justify-between">
                  <div>
                    <span className="font-mono text-xs font-bold text-[#7A5C2E] block">
                      {p.code}
                    </span>
                    <p className="text-sm font-semibold text-[#2D2A26] whitespace-normal break-words">
                      {p.description}
                    </p>
                  </div>
                  <div className="text-right">
                    <Badge
                      variant="outline"
                      className="border-[#B26A00] text-[#B26A00] bg-[#B26A00]/10 text-xs"
                    >
                      Restam {typeof p.totalStock === 'number' ? p.totalStock : p.quantity || 0}{' '}
                      unid.
                    </Badge>
                  </div>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
