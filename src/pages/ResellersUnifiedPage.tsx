import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import {
  Users2,
  PackagePlus,
  Boxes,
  RotateCcw,
  Search,
  Plus,
  FileText,
  DollarSign,
  Package,
  ArrowLeft,
  AlertCircle,
  X,
} from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog'
import { useAuth } from '@/contexts/AuthContext'
import { resellerService } from '@/services/resellerService'
import { productService } from '@/services/productService'
import { resellerStockService } from '@/services/resellerStockService'
import { companySettingsService } from '@/services/companySettingsService'
import {
  Reseller,
  Product,
  ResellerDelivery,
  ResellerStockItem,
  ResellerReturn,
  ResellerIssue,
  ConsignmentList,
  AppSettings,
  ResellerSale,
} from '@/types'
import {
  formatCurrency,
  formatDate,
  formatDateTime,
  getFileUrl,
  getProductDisplayPhoto,
} from '@/lib/formatters'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card, CardHeader, CardTitle, CardContent, CardDescription } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { TouchSignaturePad } from '@/components/TouchSignaturePad'
import { DeliveryReceiptModal } from '@/components/DeliveryReceiptModal'
import { SettlementReceiptModal } from '@/components/SettlementReceiptModal'
import { ConsignmentContractModal } from '@/components/ConsignmentContractModal'
import { DeliveryConsignmentTermModal } from '@/components/DeliveryConsignmentTermModal'
import { ImageLightbox } from '@/components/ImageLightbox'
import { ResellerFinancialContent } from '@/pages/ResellerFinancial'
import { ResellerReturnsIssuesContent } from '@/pages/ResellerReturnsAndIssues'
import { BarcodeScannerModal } from '@/components/pos/BarcodeScannerModal'
import { ResellerDirectCreateModal } from '@/components/resellers/ResellerDirectCreateModal'
import pb from '@/lib/pocketbase/client'
import { getBackendErrorMessage } from '@/lib/backendErrors'
import { getDeliveryDisplayStatus } from '@/lib/deliveryStatus'
import { compressSignatureDataUrl } from '@/lib/signatureCompression'
import { toast } from 'sonner'

export default function ResellersUnifiedPage() {
  const { user, isSuperAdmin, isAdmin, isOperator, isReseller } = useAuth()
  const canManage = isAdmin || isOperator
  const [searchParams, setSearchParams] = useSearchParams()
  const navigate = useNavigate()

  // Reseller Context
  const [resellers, setResellers] = useState<Reseller[]>([])
  const [currentReseller, setCurrentReseller] = useState<Reseller | null>(null)
  const [resellerSearch, setResellerSearch] = useState<string>('')

  // Overview metrics (all resellers)
  const [allStockItems, setAllStockItems] = useState<ResellerStockItem[]>([])
  const [isLoadingOverview, setIsLoadingOverview] = useState<boolean>(true)

  // Profile Active Tab: 'deliveries' | 'history_closing' | 'financial' | 'returns' (demais abas migradas para modais e botões contextuais)
  const [profileTab, setProfileTab] = useState<
    'deliveries' | 'history_closing' | 'financial' | 'returns'
  >('deliveries')

  const [isStockModalOpen, setIsStockModalOpen] = useState(false)
  const [isDirectCreateModalOpen, setIsDirectCreateModalOpen] = useState(false)

  // Deliveries List
  const [deliveries, setDeliveries] = useState<ResellerDelivery[]>([])
  const [isLoadingDeliveries, setIsLoadingDeliveries] = useState<boolean>(false)

  // Current reseller stock items
  const [stockItems, setStockItems] = useState<ResellerStockItem[]>([])
  const [isLoadingStock, setIsLoadingStock] = useState<boolean>(false)

  // Vendas no PDV da revendedora (usadas no modal Recebidas: seções Vendidas / Reservadas no PDV)
  const [resellerSales, setResellerSales] = useState<ResellerSale[]>([])
  const [contextLoadError, setContextLoadError] = useState<string | null>(null)

  // Receipt Modal & Touch Sign
  const [selectedReceiptDelivery, setSelectedReceiptDelivery] = useState<ResellerDelivery | null>(
    null,
  )
  const [isReceiptOpen, setIsReceiptOpen] = useState(false)
  const [signingDelivery, setSigningDelivery] = useState<ResellerDelivery | null>(null)
  // Termo de Recebimento de Maleta (romaneio): entrega selecionada para o modal de termo
  const [termDelivery, setTermDelivery] = useState<ResellerDelivery | null>(null)

  // Returns / Devoluções & Conferência State
  // (v0.0.172: o modal antigo de conferência foi removido — o fluxo completo vive
  //  na página dedicada /revendedoras/conferencia, que persiste as devoluções pelo
  //  resellerStockService.processReturn. Estados/funções órfãos foram retirados.)
  const [returnsHistory, setReturnsHistory] = useState<ResellerReturn[]>([])
  const [issues, setIssues] = useState<ResellerIssue[]>([])

  // Comprovante de Fechamento / Acerto State
  const [selectedSettlementReceipt, setSelectedSettlementReceipt] = useState<ResellerReturn | null>(
    null,
  )
  const [isSettlementReceiptOpen, setIsSettlementReceiptOpen] = useState(false)

  // Legacy / Historical Consignment Lists
  const [legacyLists, setLegacyLists] = useState<ConsignmentList[]>([])
  const [companySettings, setCompanySettings] = useState<AppSettings | null>(null)
  const [activeContractList, setActiveContractList] = useState<ConsignmentList | null>(null)
  const [contractModalOpen, setContractModalOpen] = useState(false)

  // Lightbox
  const [lightboxOpen, setLightboxOpen] = useState(false)
  const [lightboxPhotos, setLightboxPhotos] = useState<string[]>([])
  const [lightboxTitle, setLightboxTitle] = useState('')
  const [lightboxIndex, setLightboxIndex] = useState(0)

  const handleOpenLightbox = (p: Product, initialIdx: number = 0) => {
    const urls: string[] = []
    if (p.photos && p.photos.length > 0) {
      urls.push(...p.photos.map((ph) => getFileUrl('products', p.id, ph)))
    }
    if (p.image_url && !urls.includes(p.image_url)) {
      urls.push(p.image_url)
    }
    if (urls.length === 0) return
    setLightboxPhotos(urls)
    setLightboxTitle(`${p.code} — ${p.description || p.nome_produto || ''}`)
    setLightboxIndex(initialIdx)
    setLightboxOpen(true)
  }

  // 1. Initial Load
  useEffect(() => {
    loadInitial()
  }, [user])

  const loadInitial = async () => {
    try {
      setIsLoadingOverview(true)
      let loadedResellers: Reseller[] = []

      if (canManage) {
        loadedResellers = await resellerService.getResellers({ status: 'active' })
        // Dedup: garante que a mesma revendedora não apareça duas vezes na lista
        // (ex.: registro duplicado ou resposta repetida), evitando keys duplicadas na renderização.
        const seenIds = new Set<string>()
        loadedResellers = loadedResellers.filter((r) => {
          const k = r.id || r.name
          if (seenIds.has(k)) return false
          seenIds.add(k)
          return true
        })
        setResellers(loadedResellers)

        // Load all stock items for the overview
        try {
          const allStock = await resellerStockService.getAllResellerStockItems('')
          setAllStockItems(allStock)
        } catch {
          /* ignore */
        }
      } else if (isReseller && user) {
        try {
          const res = await resellerService.getResellerByUserId(user.id)
          loadedResellers = [res]
          setResellers(loadedResellers)
          setCurrentReseller(res)
        } catch (err) {
          console.error('Revendedora não localizada:', err)
        }
      }

      // Check query param for reseller ID if manager
      const urlResellerId = searchParams.get('reseller')
      if (canManage && urlResellerId) {
        const found = loadedResellers.find((r) => r.id === urlResellerId)
        if (found) {
          setCurrentReseller(found)
        }
      }

      // Settings (for contracts if any)
      try {
        const setts = await companySettingsService.getSettings()
        setCompanySettings(setts)
      } catch {
        /* ignore */
      }
    } catch (err) {
      console.error('Erro ao carregar dados iniciais:', err)
    } finally {
      setIsLoadingOverview(false)
    }
  }

  // Navigate into a Reseller profile — abre direto na aba Financeiro & Lucro (pedido do usuário:
  // o conteúdo da antiga página Financeiro agora vive dentro dos dados da revendedora)
  const handleOpenResellerProfile = (reseller: Reseller, action?: 'new_delivery' | 'stock') => {
    setCurrentReseller(reseller)
    setProfileTab('financial')
    if (canManage) {
      setSearchParams({ reseller: reseller.id }, { replace: true })
    }
    if (action === 'new_delivery') {
      navigate('/revendedoras/entrega?reseller=' + encodeURIComponent(reseller.id))
    } else if (action === 'stock') {
      setIsStockModalOpen(true)
    }
  }

  // Back to overview
  const handleBackToOverview = () => {
    setCurrentReseller(null)
    setIsStockModalOpen(false)
    setSearchParams({}, { replace: true })
  }

  // Entregas realizadas (v0.0.152): SOMENTE entregas com peças ainda em aberto
  // (aguardando assinatura ou com peças em posse da revendedora). Entrega 100%
  // devolvida sai desta lista e fica consultável apenas no histórico de
  // devoluções (aba Devolução & Pendências / Histórico & Fechamentos).
  const openDeliveries = useMemo(
    () =>
      deliveries.filter((del) => !getDeliveryDisplayStatus(del, returnsHistory).isFullyReturned),
    [deliveries, returnsHistory],
  )

  // v0.0.172 — Modal "Recebidas" em 3 seções:
  // Seção 1 "Não Vendidas": posse (stockItems) menos o que já foi vendido/reservado no PDV
  // Seção 2 "Vendidas": itens de reseller_sales com status 'completed'
  // Seção 3 "Reservadas no PDV": itens de reseller_sales com status 'pending'
  // reseller_stock_items já representa a posse atual da revendedora. Vendas concluídas
  // são baixadas desse estoque no PDV; portanto, não devem ser descontadas outra vez aqui.
  const nonSoldStockItems = useMemo(
    () =>
      stockItems
        .filter((item) => item.quantity > 0)
        .map((item) => ({ item, remainingQty: item.quantity })),
    [stockItems],
  )

  const saleRowsByStatus = useMemo(() => {
    const build = (status: 'completed' | 'pending') => {
      const map = new Map<
        string,
        { code: string; description: string; quantity: number; total: number }
      >()
      for (const sale of resellerSales) {
        if (sale.status !== status) continue
        for (const it of sale.items || []) {
          const key = it.product_id || `${it.code}-${it.description}`
          const prev = map.get(key) || {
            code: it.code,
            description: it.description,
            quantity: 0,
            total: 0,
          }
          prev.quantity += it.quantity || 0
          prev.total += it.total || 0
          map.set(key, prev)
        }
      }
      return Array.from(map.values())
    }
    return { sold: build('completed'), reserved: build('pending') }
  }, [resellerSales])

  // 2. Load context data whenever currentReseller changes with realtime auto-refresh
  useEffect(() => {
    if (!currentReseller?.id) return

    const resellerId = currentReseller.id
    let isMounted = true
    let debounceTimer: any = null

    // Função silenciosa de recarga de contexto da revendedora
    const refreshContextData = async (silent = false) => {
      if (!silent) {
        setIsLoadingDeliveries(true)
        setIsLoadingStock(true)
      }
      if (isMounted) setContextLoadError(null)
      try {
        const [dels, items, issuesList, returnsList, legacy, salesList] = await Promise.all([
          resellerStockService.getDeliveries({ resellerId }),
          resellerStockService.getResellerStock(resellerId),
          resellerStockService.getIssues({ resellerId }),
          resellerStockService.getReturns({ resellerId }),
          resellerService.getConsignmentLists({ resellerId }),
          resellerStockService.getResellerSales({ resellerId }),
        ])
        if (!isMounted) return

        setDeliveries(dels)
        setStockItems(items)
        setIssues(issuesList)
        setReturnsHistory(returnsList)
        setLegacyLists(legacy)
        setResellerSales(salesList)
      } catch (err) {
        console.error('Erro ao carregar dados da revendedora:', err)
        if (isMounted) {
          setContextLoadError(
            'Não foi possível carregar a posse e as vendas desta revendedora. Verifique a sessão e as permissões de acesso antes de considerar o saldo vazio.',
          )
        }
      } finally {
        if (isMounted && !silent) {
          setIsLoadingDeliveries(false)
          setIsLoadingStock(false)
        }
      }
    }

    // Carga inicial
    refreshContextData(false)

    // Debounce leve (350ms) para não recarregar em rajada
    const scheduleRefresh = () => {
      if (debounceTimer) clearTimeout(debounceTimer)
      debounceTimer = setTimeout(() => {
        if (isMounted) {
          refreshContextData(true)
        }
      }, 350)
    }

    // Subscrição em tempo real para coleções relacionadas à revendedora
    const collectionsToWatch = [
      'reseller_sales',
      'reseller_stock_items',
      'reseller_deliveries',
      'reseller_returns',
      'reseller_issues',
    ]
    let subscriptionsActive = true

    collectionsToWatch.forEach((colName) => {
      try {
        pb.collection(colName)
          .subscribe('*', (e) => {
            const recordReseller = (e.record as any)?.reseller
            if (!recordReseller || recordReseller === resellerId) {
              scheduleRefresh()
            }
          })
          .catch((err) => {
            console.warn(`[Realtime Unified] Erro ao assinar ${colName}:`, err)
          })
      } catch (err) {
        console.warn(`[Realtime Unified] Falha ao iniciar subscribe em ${colName}:`, err)
      }
    })

    // Polling de fallback (a cada 20s)
    const pollInterval = setInterval(() => {
      if (isMounted) {
        refreshContextData(true)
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
  }, [currentReseller?.id])

  const loadDeliveries = async (resellerId: string) => {
    setIsLoadingDeliveries(true)
    try {
      const res = await resellerStockService.getDeliveries({ resellerId })
      setDeliveries(res)
    } catch (err) {
      console.error('Erro ao carregar entregas:', err)
    } finally {
      setIsLoadingDeliveries(false)
    }
  }

  const loadIssues = async (resellerId: string) => {
    try {
      const list = await resellerStockService.getIssues({ resellerId })
      setIssues(list)
    } catch (err) {
      console.error('Erro ao carregar pendências:', err)
    }
  }

  const loadReturnsHistory = async (resellerId: string) => {
    try {
      const list = await resellerStockService.getReturns({ resellerId })
      setReturnsHistory(list)
    } catch (err) {
      console.error('Erro ao carregar devoluções:', err)
    }
  }

  const loadLegacyLists = async (resellerId: string) => {
    try {
      const data = await resellerService.getConsignmentLists({ resellerId })
      setLegacyLists(data)
    } catch (err) {
      console.error('Erro ao carregar histórico legado:', err)
    }
  }

  // Handle standalone sign on pending delivery.
  // A assinatura de recebimento é aceita mesmo em entrega cujas peças já foram
  // totalmente devolvidas (status derivado "Devolvida / Finalizada") — é apenas
  // um registro histórico. Em caso de falha do backend, o erro é capturado aqui
  // e vira um aviso claro em português; NUNCA é relançado — relançar cairia no
  // handler global de erro do app, que mostra "Something went wrong" e desloga
  // o usuário (bug corrigido na 0.0.147).
  const handleSaveSignature = async (dataUrl: string) => {
    if (!signingDelivery || !currentReseller) return
    try {
      // Rede de segurança: comprime a assinatura (largura máx. 400px, JPEG)
      // para que o payload caiba em qualquer limite residual do campo de texto.
      const compressedSignature = await compressSignatureDataUrl(dataUrl)
      await resellerStockService.signDelivery({
        delivery_id: signingDelivery.id,
        signature_data: compressedSignature,
        signer_name: currentReseller.name || user?.name,
      })
      toast.success('Assinatura da entrega confirmada com sucesso!')
      setSigningDelivery(null)
      loadDeliveries(currentReseller.id)
    } catch (err) {
      // Aviso claro em português (não silencioso): o hook responde { error: "..." }
      // e o SDK exibiria "Something went wrong." sem o helper.
      console.error('Erro ao salvar assinatura da entrega:', err)
      toast.error('Não foi possível salvar a assinatura: ' + getBackendErrorMessage(err), {
        duration: 8000,
      })
      // Fecha o pad de assinatura para a tela continuar utilizável; os dados
      // da entrega e o card permanecem como estavam.
      setSigningDelivery(null)
    }
  }

  // Overall metrics calculation
  const resellerOverviewList = resellers
    .filter((r) => {
      if (!resellerSearch.trim()) return true
      const term = resellerSearch.toLowerCase()
      return (
        r.name.toLowerCase().includes(term) ||
        r.email?.toLowerCase().includes(term) ||
        r.city?.toLowerCase().includes(term) ||
        r.phone?.toLowerCase().includes(term)
      )
    })
    .map((r, idx) => {
      const itemsForR = allStockItems.filter((it) => it.reseller === r.id && it.quantity > 0)
      const piecesCount = itemsForR.reduce((acc, it) => acc + (it.quantity || 0), 0)
      const totalValue = itemsForR.reduce(
        (acc, it) =>
          acc + (it.quantity || 0) * (it.selling_price || it.expand?.product?.selling_price || 0),
        0,
      )
      return {
        reseller: r,
        // Key única e estável: id do registro, reforçado com o índice da lista
        // (proteção extra caso dois registros cheguem com o mesmo id na resposta)
        key: `${r.id || 'sem-id'}-${idx}`,
        piecesCount,
        distinctProducts: itemsForR.length,
        totalValue,
      }
    })

  const grandTotalPieces = resellerOverviewList.reduce((acc, it) => acc + it.piecesCount, 0)
  const grandTotalValue = resellerOverviewList.reduce((acc, it) => acc + it.totalValue, 0)

  // Código de identificação da revendedora: derivado do usuário vinculado (login),
  // pois a collection resellers não possui campo próprio de código.
  const resellerCode = (r: Reseller): string => r.expand?.user?.id || r.id || '—'

  const pendingIssuesList = issues.filter((i) => i.status === 'pending')
  const totalPendingDue = pendingIssuesList.reduce(
    (acc, i) => acc + (i.scaglioni_due_total || 0),
    0,
  )

  return (
    <div className="space-y-6 max-w-7xl mx-auto">
      {/* ------------------------------------------------------------------- */}
      {/* MODO 1: VISÃO GERAL (Cards de Resumo + Busca + Cards das Revendedoras) */}
      {/* ------------------------------------------------------------------- */}
      {!currentReseller && (
        <div className="space-y-6">
          {/* Top Header da Visão Geral */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[#E5DFD5] pb-5">
            <div>
              <div className="flex items-center gap-2 text-[#7A5C2E]">
                <Users2 className="h-6 w-6" />
                <h1 className="font-serif text-2xl md:text-3xl font-bold tracking-tight text-[#2D2A26]">
                  Revendedoras
                </h1>
              </div>
              <p className="text-sm text-[#6B655E] mt-1">
                {canManage
                  ? 'Visão geral das revendedoras ativas. Clique no card de uma revendedora para abrir o perfil com entregas, estoque, conferência e fechamentos.'
                  : 'Acompanhe suas peças recebidas, assine recebimentos pendentes, consulte seu estoque e realize vendas no seu PDV.'}
              </p>
            </div>

            {/* Apenas admin e superadmin podem cadastrar revendedoras diretamente */}
            {isAdmin && (
              <div className="flex items-center gap-2 self-start sm:self-center">
                <Button
                  onClick={() => setIsDirectCreateModalOpen(true)}
                  className="bg-[#7A5C2E] hover:bg-[#634923] text-white font-medium text-xs h-9 px-4 shadow-sm flex items-center gap-2"
                >
                  <Plus className="h-4 w-4" />
                  Cadastrar Revendedora
                </Button>
              </div>
            )}
          </div>

          {/* Cards de Resumos no topo */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Card className="border-[#E5DFD5] bg-white shadow-xs">
              <CardContent className="p-4 flex items-center justify-between">
                <div>
                  <p className="text-xs uppercase font-semibold text-[#6B655E]">
                    Revendedoras Ativas
                  </p>
                  <p className="text-2xl font-bold font-serif text-[#2D2A26] mt-1">
                    {resellers.length}
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-[#F3EAD8] text-[#7A5C2E]">
                  <Users2 className="h-6 w-6" />
                </div>
              </CardContent>
            </Card>

            <Card className="border-[#E5DFD5] bg-white shadow-xs">
              <CardContent className="p-4 flex items-center justify-between">
                <div>
                  <p className="text-xs uppercase font-semibold text-[#6B655E]">
                    Peças com Revendedoras
                  </p>
                  <p className="text-2xl font-bold font-serif text-[#2D2A26] mt-1">
                    {grandTotalPieces}{' '}
                    <span className="text-sm font-normal text-[#6B655E]">unidades</span>
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-[#F3EAD8] text-[#7A5C2E]">
                  <Boxes className="h-6 w-6" />
                </div>
              </CardContent>
            </Card>

            <Card className="border-[#E5DFD5] bg-white shadow-xs">
              <CardContent className="p-4 flex items-center justify-between">
                <div>
                  <p className="text-xs uppercase font-semibold text-[#6B655E]">
                    Valor Total em Posse (R$)
                  </p>
                  <p className="text-2xl font-bold font-serif text-[#7A5C2E] mt-1">
                    {formatCurrency(grandTotalValue)}
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-[#2E7D4F]/10 text-[#2E7D4F]">
                  <DollarSign className="h-6 w-6" />
                </div>
              </CardContent>
            </Card>
          </div>

          {/* Busca da revendedora */}
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#8C8275]" />
            <Input
              value={resellerSearch}
              onChange={(e) => setResellerSearch(e.target.value)}
              placeholder="Buscar revendedora por nome, e-mail ou código..."
              className="pl-9 pr-9 h-11 text-sm border-[#E5DFD5]"
            />
            {resellerSearch && (
              <button
                type="button"
                onClick={() => setResellerSearch('')}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-[#8C8275] hover:text-[#B3261E]"
                aria-label="Limpar busca"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>

          {/* Grid de cards das revendedoras */}
          {resellerOverviewList.length === 0 ? (
            <div className="border border-[#E5DFD5] rounded-2xl bg-white p-12 text-center shadow-xs">
              <Users2 className="h-10 w-10 text-[#C6A664] mx-auto mb-3 opacity-60" />
              <p className="text-base font-semibold text-[#2D2A26]">
                {resellerSearch
                  ? 'Nenhuma revendedora encontrada para esta busca.'
                  : 'Nenhuma revendedora cadastrada ainda.'}
              </p>
              <p className="text-xs text-[#6B655E] mt-1">
                {resellerSearch
                  ? 'Tente buscar por outro nome ou código.'
                  : canManage
                    ? 'Use o botão "Cadastrar Revendedora" acima para criar a primeira conta.'
                    : 'Aguarde enquanto a equipe cadastra as revendedoras.'}
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {resellerOverviewList.map(
                ({ reseller: r, key, piecesCount, distinctProducts, totalValue }) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => handleOpenResellerProfile(r)}
                    className="text-left border border-[#E5DFD5] rounded-2xl bg-white p-4 shadow-xs hover:border-[#C6A664] hover:shadow-sm transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C6A664]"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-serif text-base font-bold text-[#2D2A26] truncate">
                          {r.name}
                        </p>
                        <p className="text-[11px] text-[#6B655E] truncate mt-0.5">
                          {r.expand?.user?.email || r.email || '—'}
                        </p>
                      </div>
                      <Badge
                        variant="outline"
                        className="shrink-0 text-[10px] border-[#C6A664] text-[#7A5C2E]"
                      >
                        {resellerCode(r)}
                      </Badge>
                    </div>

                    <div className="grid grid-cols-3 gap-2 mt-3 text-center">
                      <div className="rounded-xl bg-[#FDFBF7] border border-[#E5DFD5]/70 py-2">
                        <p className="text-sm font-bold text-[#2D2A26]">{piecesCount}</p>
                        <p className="text-[10px] text-[#6B655E]">peças</p>
                      </div>
                      <div className="rounded-xl bg-[#FDFBF7] border border-[#E5DFD5]/70 py-2">
                        <p className="text-sm font-bold text-[#2D2A26]">{distinctProducts}</p>
                        <p className="text-[10px] text-[#6B655E]">modelos</p>
                      </div>
                      <div className="rounded-xl bg-[#FDFBF7] border border-[#E5DFD5]/70 py-2">
                        <p className="text-sm font-bold text-[#7A5C2E]">
                          {formatCurrency(totalValue)}
                        </p>
                        <p className="text-[10px] text-[#6B655E]">valor</p>
                      </div>
                    </div>
                  </button>
                ),
              )}
            </div>
          )}
        </div>
      )}

      {/* ------------------------------------------------------------------- */}
      {/* MODO 2: PERFIL DA REVENDEDORA (Abas: Financeiro | Devolução & Pendências) */}
      {/* ------------------------------------------------------------------- */}
      {currentReseller && (
        <div className="space-y-6">
          {/* Cabeçalho do perfil: botão Voltar + nome + código real da revendedora */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[#E5DFD5] pb-5">
            <div className="flex items-center gap-3 min-w-0">
              <Button
                variant="outline"
                size="sm"
                onClick={handleBackToOverview}
                className="border-[#C6A664] text-[#7A5C2E] hover:bg-[#F3EAD8] shrink-0 flex items-center gap-1.5"
              >
                <ArrowLeft className="h-4 w-4" />
                Voltar
              </Button>
              <div className="min-w-0">
                <div className="flex items-center gap-2 min-w-0">
                  <h1 className="font-serif text-2xl md:text-3xl font-bold tracking-tight text-[#2D2A26] truncate">
                    {currentReseller.name}
                  </h1>
                  <Badge
                    variant="outline"
                    className="shrink-0 text-[10px] border-[#C6A664] text-[#7A5C2E]"
                  >
                    {resellerCode(currentReseller)}
                  </Badge>
                </div>
                <p className="text-xs text-[#6B655E] mt-1 truncate">
                  {currentReseller.expand?.user?.email || currentReseller.email || '—'}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 self-start sm:self-center shrink-0">
              <Button
                size="sm"
                onClick={() =>
                  navigate(
                    '/revendedoras/entrega?reseller=' + encodeURIComponent(currentReseller.id),
                  )
                }
                className="bg-[#7A5C2E] hover:bg-[#634923] text-white text-xs h-9 px-4 flex items-center gap-1.5"
              >
                <PackagePlus className="h-4 w-4" />
                Nova Entrega
              </Button>
            </div>
          </div>

          {/* Abas do perfil */}
          <div className="flex items-center gap-2 border-b border-[#E5DFD5] overflow-x-auto">
            {(
              [
                { id: 'financial', label: 'Financeiro & Lucro', icon: DollarSign },
                { id: 'returns', label: 'Devolução & Pendências', icon: RotateCcw },
              ] as const
            ).map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => setProfileTab(id)}
                aria-current={profileTab === id ? 'page' : undefined}
                className={`px-4 py-2.5 text-sm font-semibold whitespace-nowrap border-b-2 transition-colors flex items-center gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C6A664] ${
                  profileTab === id
                    ? 'border-[#7A5C2E] text-[#7A5C2E]'
                    : 'border-transparent text-[#6B655E] hover:text-[#2D2A26]'
                }`}
              >
                <Icon className="h-4 w-4" />
                {label}
              </button>
            ))}
          </div>

          {/* Entregas em aberto — botão "Termo de Recebimento" por entrega (v0.0.291) */}
          {openDeliveries.length > 0 && (
            <div className="space-y-3">
              <h3 className="font-serif text-sm font-bold text-[#2D2A26] flex items-center gap-2">
                <FileText className="h-4 w-4 text-[#7A5C2E]" />
                Entregas em aberto ({openDeliveries.length})
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
                {openDeliveries.map((del, idxDel) => (
                  <div
                    key={`${del.id || 'sem-id'}-${del.code || 'sem-cod'}-${idxDel}`}
                    className="border border-[#E5DFD5] rounded-xl bg-white p-3 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <span className="font-mono text-xs font-bold text-[#7A5C2E] px-2 py-0.5 rounded bg-[#F3EAD8]">
                        {del.code}
                      </span>
                      <p className="text-[11px] text-[#6B655E] mt-1.5 truncate">
                        {formatDateTime(del.created)} • {del.total_items_count} peça
                        {del.total_items_count === 1 ? '' : 's'}
                      </p>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setTermDelivery(del)}
                      className="shrink-0 text-xs border-[#C6A664] text-[#7A5C2E] hover:bg-[#F3EAD8] flex items-center gap-1.5"
                    >
                      <FileText className="h-3.5 w-3.5" />
                      Termo de Recebimento
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Conteúdo das abas */}
          {profileTab === 'financial' && (
            <ResellerFinancialContent reseller={currentReseller} showCatalogButton={false} />
          )}
          {profileTab === 'returns' && <ResellerReturnsIssuesContent reseller={currentReseller} />}
        </div>
      )}

      {/* v0.0.302: o modal antigo de Nova Entrega (Dialog isNewDeliveryModalOpen) e o leitor
          de câmera a ele associado foram removidos — a montagem da maleta vive exclusivamente
          na página dedicada /revendedoras/entrega */}

      {/* ------------------------------------------------------------------- */}
      {/* MODAL: ESTOQUE EM PODER DA REVENDEDORA (Joias em mãos) */}
      {/* ------------------------------------------------------------------- */}
      {currentReseller && (
        <Dialog open={isStockModalOpen} onOpenChange={setIsStockModalOpen}>
          <DialogContent className="max-w-4xl max-h-[88vh] overflow-y-auto p-6 bg-white border-[#E5DFD5]">
            <DialogHeader className="pb-3 border-b border-[#E5DFD5]">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <DialogTitle className="font-serif text-xl font-bold text-[#2D2A26] flex items-center gap-2">
                  <Boxes className="h-5 w-5 text-[#7A5C2E]" />
                  Joias em Poder — {currentReseller.name}
                </DialogTitle>
                <div className="flex items-center gap-3 text-xs">
                  <span className="text-[#6B655E]">
                    Total de peças:{' '}
                    <strong className="text-[#2D2A26]">
                      {stockItems.reduce((acc, it) => acc + it.quantity, 0)} un
                    </strong>
                  </span>
                  <span>•</span>
                  <span className="text-[#6B655E]">
                    Valor total:{' '}
                    <strong className="text-[#7A5C2E]">
                      {formatCurrency(
                        stockItems.reduce(
                          (acc, it) =>
                            acc +
                            it.quantity *
                              (it.selling_price || it.expand?.product?.selling_price || 0),
                          0,
                        ),
                      )}
                    </strong>
                  </span>
                </div>
              </div>
              <DialogDescription className="text-xs text-[#6B655E]">
                Listagem detalhada das joias em posse da revendedora para venda ou devolução, com
                código, quantidade, preço de venda e subtotal.
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4 pt-2">
              {isLoadingStock ? (
                <div className="p-12 text-center text-[#8C8275] text-xs">
                  Carregando dados da revendedora...
                </div>
              ) : contextLoadError ? (
                <div className="border border-red-200 p-5 text-center rounded-xl bg-red-50">
                  <AlertCircle className="h-8 w-8 text-red-600 mx-auto mb-2" />
                  <p className="text-sm font-semibold text-red-800">Falha ao carregar os dados</p>
                  <p className="text-xs text-red-700 mt-1">{contextLoadError}</p>
                </div>
              ) : stockItems.length === 0 && resellerSales.length === 0 ? (
                <div className="border border-[#E5DFD5] p-10 text-center rounded-xl bg-[#FDFBF7]">
                  <Boxes className="h-10 w-10 text-[#C6A664] mx-auto mb-3 opacity-60" />
                  <p className="text-base font-semibold text-[#2D2A26]">
                    Nenhuma joia em poder desta revendedora
                  </p>
                  <p className="text-xs text-[#6B655E] mt-1">
                    O saldo em mãos dela é zero. Realize uma nova entrega para transferir peças da
                    loja.
                  </p>
                </div>
              ) : (
                <div className="border border-[#E5DFD5] rounded-xl overflow-hidden bg-white shadow-xs">
                  {/* SEÇÃO 1 — NÃO VENDIDAS (peças em posse que não constam em venda */}
                  {/* completed nem reserva pending do PDV) */}
                  <div className="overflow-x-auto">
                    <p className="px-4 pt-3 pb-2 text-[11px] uppercase font-bold tracking-wide text-[#7A5C2E]">
                      Não Vendidas
                    </p>
                    <table className="w-full text-left text-xs">
                      <thead className="bg-[#F3EAD8]/60 text-[#7A5C2E] uppercase font-semibold border-b border-[#E5DFD5]">
                        <tr>
                          <th className="py-3 px-3 w-12 text-center">Foto</th>
                          <th className="py-3 px-4">Código</th>
                          <th className="py-3 px-4">Descrição da Joia</th>
                          <th className="py-3 px-4">Tipo / Material</th>
                          <th className="py-3 px-4 text-center">Quantidade</th>
                          <th className="py-3 px-4 text-right">Preço de Venda</th>
                          <th className="py-3 px-4 text-right">Subtotal</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E5DFD5]">
                        {nonSoldStockItems.length === 0 ? (
                          <tr>
                            <td
                              colSpan={7}
                              className="py-6 px-4 text-center text-[#8C8275] text-xs"
                            >
                              Nenhuma peça não vendida em posse — todas foram vendidas ou estão
                              reservadas no PDV.
                            </td>
                          </tr>
                        ) : (
                          nonSoldStockItems.map(({ item, remainingQty }, idxStock) => {
                            const prod = item.expand?.product
                            const photo = prod ? getProductDisplayPhoto(prod) : null
                            const hasPhoto = Boolean(photo)
                            const price = item.selling_price || prod?.selling_price || 0
                            const subtotal = price * remainingQty
                            return (
                              <tr
                                key={`${item.id || 'sem-id'}-${item.product || 'sem-prod'}-${idxStock}`}
                                className="hover:bg-[#FDFBF7]"
                              >
                                <td className="py-2.5 px-3 text-center">
                                  <button
                                    type="button"
                                    onClick={() => prod && hasPhoto && handleOpenLightbox(prod)}
                                    disabled={!hasPhoto}
                                    className={`relative group h-10 w-10 mx-auto rounded-lg bg-neutral-100 border border-[#E5DFD5] overflow-hidden flex items-center justify-center ${
                                      hasPhoto
                                        ? 'hover:border-[#C6A664] cursor-pointer'
                                        : 'cursor-default'
                                    }`}
                                    title={hasPhoto ? 'Ampliar foto' : 'Sem foto'}
                                  >
                                    {photo ? (
                                      <img
                                        src={photo}
                                        alt={prod?.description || prod?.nome_produto || 'Joia'}
                                        className="h-full w-full object-cover group-hover:scale-105 transition-transform"
                                      />
                                    ) : (
                                      <Package className="h-4 w-4 text-[#C6A664]" />
                                    )}
                                  </button>
                                </td>
                                <td className="py-3 px-4 font-mono font-bold text-[#7A5C2E]">
                                  {prod?.code || '—'}
                                </td>
                                <td className="py-3 px-4 font-semibold text-[#2D2A26]">
                                  {prod?.description || prod?.nome_produto || 'Joia'}
                                </td>
                                <td className="py-3 px-4 text-[#6B655E]">
                                  {prod?.expand?.type?.name || '—'} •{' '}
                                  {prod?.expand?.material?.name || '—'}
                                </td>
                                <td className="py-3 px-4 text-center">
                                  <span className="inline-block px-2.5 py-1 rounded-md font-bold bg-[#E8D5A3]/30 text-[#7A5C2E]">
                                    {remainingQty} un
                                  </span>
                                </td>
                                <td className="py-3 px-4 text-right text-[#6B655E]">
                                  {formatCurrency(price)}
                                </td>
                                <td className="py-3 px-4 text-right font-bold text-[#2D2A26]">
                                  {formatCurrency(subtotal)}
                                </td>
                              </tr>
                            )
                          })
                        )}
                      </tbody>
                    </table>
                  </div>

                  {/* Separador sutil entre as seções */}
                  <hr className="border-t border-[#E5DFD5] my-1" />

                  {/* SEÇÃO 2 — VENDIDAS (vendas completed no PDV da revendedora) */}
                  <div className="overflow-x-auto">
                    <p className="px-4 pt-3 pb-2 text-[11px] uppercase font-bold tracking-wide text-[#2E7D4F]">
                      Vendidas
                    </p>
                    <table className="w-full text-left text-xs">
                      <thead className="bg-emerald-50/70 text-[#2E7D4F] uppercase font-semibold border-b border-[#E5DFD5]">
                        <tr>
                          <th className="py-3 px-4">Código</th>
                          <th className="py-3 px-4">Joia</th>
                          <th className="py-3 px-4 text-center">Quantidade</th>
                          <th className="py-3 px-4 text-right">Valor</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E5DFD5]">
                        {saleRowsByStatus.sold.length === 0 ? (
                          <tr>
                            <td
                              colSpan={4}
                              className="py-6 px-4 text-center text-[#8C8275] text-xs"
                            >
                              Nenhuma venda realizada no PDV desta revendedora.
                            </td>
                          </tr>
                        ) : (
                          saleRowsByStatus.sold.map((row, idxSold) => (
                            <tr
                              key={`vendida-${row.code}-${idxSold}`}
                              className="hover:bg-[#FDFBF7]"
                            >
                              <td className="py-3 px-4 font-mono font-bold text-[#7A5C2E]">
                                {row.code || '—'}
                              </td>
                              <td className="py-3 px-4 font-semibold text-[#2D2A26]">
                                {row.description || 'Joia'}
                              </td>
                              <td className="py-3 px-4 text-center">
                                <span className="inline-block px-2.5 py-1 rounded-md font-bold bg-emerald-100/70 text-[#2E7D4F]">
                                  {row.quantity} un
                                </span>
                              </td>
                              <td className="py-3 px-4 text-right font-bold text-[#2D2A26]">
                                {formatCurrency(row.total)}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>

                  {/* Separador sutil entre as seções */}
                  <hr className="border-t border-[#E5DFD5] my-1" />

                  {/* SEÇÃO 3 — RESERVADAS NO PDV (vendas pending = reservas em aberto) */}
                  <div className="overflow-x-auto">
                    <p className="px-4 pt-3 pb-2 text-[11px] uppercase font-bold tracking-wide text-amber-700">
                      Reservadas no PDV
                    </p>
                    <table className="w-full text-left text-xs">
                      <thead className="bg-amber-50/70 text-amber-700 uppercase font-semibold border-b border-[#E5DFD5]">
                        <tr>
                          <th className="py-3 px-4">Código</th>
                          <th className="py-3 px-4">Joia</th>
                          <th className="py-3 px-4 text-center">Quantidade</th>
                          <th className="py-3 px-4 text-right">Valor</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E5DFD5]">
                        {saleRowsByStatus.reserved.length === 0 ? (
                          <tr>
                            <td
                              colSpan={4}
                              className="py-6 px-4 text-center text-[#8C8275] text-xs"
                            >
                              Nenhuma reserva em aberto no PDV desta revendedora.
                            </td>
                          </tr>
                        ) : (
                          saleRowsByStatus.reserved.map((row, idxRes) => (
                            <tr
                              key={`reservada-${row.code}-${idxRes}`}
                              className="hover:bg-[#FDFBF7]"
                            >
                              <td className="py-3 px-4 font-mono font-bold text-[#7A5C2E]">
                                {row.code || '—'}
                              </td>
                              <td className="py-3 px-4 font-semibold text-[#2D2A26]">
                                {row.description || 'Joia'}
                              </td>
                              <td className="py-3 px-4 text-center">
                                <span className="inline-block px-2.5 py-1 rounded-md font-bold bg-amber-100/70 text-amber-700">
                                  {row.quantity} un
                                </span>
                              </td>
                              <td className="py-3 px-4 text-right font-bold text-[#2D2A26]">
                                {formatCurrency(row.total)}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {canManage && stockItems.length > 0 && (
                <div className="flex justify-end pt-2">
                  <Button
                    size="sm"
                    onClick={() => {
                      setIsStockModalOpen(false)
                      navigate('/revendedoras/devolucao?reseller=' + currentReseller.id)
                    }}
                    className="text-xs bg-[#7A5C2E] hover:bg-[#634923] text-white flex items-center gap-1.5"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Abrir Devolução
                  </Button>
                </div>
              )}
            </div>
          </DialogContent>
        </Dialog>
      )}

      {/* Modal de Cadastro Direto de Revendedora (Admin e Superadmin) */}
      {isAdmin && (
        <ResellerDirectCreateModal
          open={isDirectCreateModalOpen}
          onOpenChange={setIsDirectCreateModalOpen}
          onSuccess={async (newResellerId) => {
            await loadInitial()
            toast.success('Revendedora cadastrada com sucesso e pronta para uso!')
            if (newResellerId) {
              try {
                const created = await resellerService.getResellerById(newResellerId)
                if (created) {
                  handleOpenResellerProfile(created)
                }
              } catch {
                /* se falhar ao abrir direto, lista já estará atualizada */
              }
            }
          }}
        />
      )}

      {/* MODAL: TERMO DE RECEBIMENTO DE MALETA (prévia A4 + impressão) */}
      <DeliveryConsignmentTermModal
        delivery={termDelivery}
        isOpen={termDelivery !== null}
        onClose={() => setTermDelivery(null)}
      />
    </div>
  )
}
