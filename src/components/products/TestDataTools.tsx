import { useState } from 'react'
import { useAuth } from '@/contexts/AuthContext'
import { toast } from '@/hooks/use-toast'
import { pb } from '@/lib/pocketbase/client'
import { getBackendErrorMessage } from '@/lib/backendErrors'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Loader2, Sparkles, Trash2 } from 'lucide-react'

export interface TestCleanupPreview {
  test_products: number
  reseller_sales: number
  reseller_deliveries: number
  reseller_stock_items: number
  reseller_returns: number
  reseller_issues: number
  reseller_settlement_payments: number
  stock_movements: number
  customers: number
}

const PREVIEW_ROWS: Array<{ key: keyof TestCleanupPreview; label: string }> = [
  { key: 'test_products', label: 'Produtos "Teste*"' },
  { key: 'reseller_sales', label: 'Vendas do PDV da revendedora' },
  { key: 'reseller_deliveries', label: 'Maletas entregues' },
  { key: 'reseller_stock_items', label: 'Itens em posse de revendedora' },
  { key: 'reseller_returns', label: 'Devoluções / acertos' },
  { key: 'reseller_issues', label: 'Peças extraviadas' },
  { key: 'reseller_settlement_payments', label: 'Pagamentos de acerto' },
  { key: 'stock_movements', label: 'Movimentações de estoque' },
  { key: 'customers', label: 'Clientes criados nos testes' },
]

export function TestDataTools() {
  const { profile } = useAuth()
  const isSuperadmin = profile?.role === 'superadmin'

  const [generateOpen, setGenerateOpen] = useState(false)
  const [count, setCount] = useState('80')
  const [generating, setGenerating] = useState(false)
  const [previewOpen, setPreviewOpen] = useState(false)
  const [preview, setPreview] = useState<TestCleanupPreview | null>(null)
  const [loadingPreview, setLoadingPreview] = useState(false)
  const [cleaning, setCleaning] = useState(false)

  if (!isSuperadmin) return null

  const handleGenerate = async () => {
    const n = parseInt(count, 10)
    if (isNaN(n) || n < 1) {
      toast({ title: 'Quantidade inválida', variant: 'destructive' })
      return
    }
    setGenerating(true)
    try {
      const result = await pb.send('/backend/v1/test-data/generate', {
        method: 'POST',
        body: { count: n },
      })
      toast({
        title: 'Produtos de teste gerados',
        description: `${result?.created ?? 0} de ${result?.requested ?? n} produtos criados com sucesso.`,
      })
      setGenerateOpen(false)
      window.location.reload()
    } catch (err) {
      toast({
        title: 'Falha ao gerar produtos de teste',
        description: getBackendErrorMessage(err),
        variant: 'destructive',
      })
    } finally {
      setGenerating(false)
    }
  }

  const loadPreview = async () => {
    setLoadingPreview(true)
    try {
      const data = await pb.send('/backend/v1/test-data/preview', { method: 'GET' })
      setPreview(data as TestCleanupPreview)
      setPreviewOpen(true)
    } catch (err) {
      toast({
        title: 'Falha ao carregar prévia',
        description: getBackendErrorMessage(err),
        variant: 'destructive',
      })
    } finally {
      setLoadingPreview(false)
    }
  }

  const handleCleanup = async () => {
    setCleaning(true)
    try {
      const result = await pb.send('/backend/v1/test-data/cleanup', {
        method: 'POST',
        body: { confirm: true },
      })
      toast({
        title: 'Limpeza concluída',
        description: `Apagados: ${result?.deleted_products ?? 0} produtos, ${result?.deleted_reseller_sales ?? 0} vendas, ${result?.deleted_reseller_deliveries ?? 0} maletas, ${result?.deleted_customers ?? 0} clientes.`,
      })
      setPreviewOpen(false)
      window.location.reload()
    } catch (err) {
      toast({
        title: 'Falha na limpeza',
        description: getBackendErrorMessage(err),
        variant: 'destructive',
      })
    } finally {
      setCleaning(false)
    }
  }

  const totalPreviewItems = preview
    ? PREVIEW_ROWS.reduce((sum, r) => sum + (preview[r.key] || 0), 0)
    : 0

  return (
    <>
      <div className="flex items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={() => setGenerateOpen(true)}
          aria-label="Gerar produtos de teste"
        >
          <Sparkles className="mr-2 h-4 w-4" />
          Gerar produtos de teste
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={loadPreview}
          disabled={loadingPreview}
          aria-label="Limpar dados de teste"
        >
          {loadingPreview ? (
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          ) : (
            <Trash2 className="mr-2 h-4 w-4" />
          )}
          Limpar dados de teste
        </Button>
      </div>

      {/* Modal 1 — Gerar */}
      <Dialog open={generateOpen} onOpenChange={setGenerateOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Gerar produtos de teste</DialogTitle>
            <DialogDescription>
              Cria produtos "Teste 01", "Teste 02"... com TIPO, METAL, categorias e preços sorteados
              dos cadastros auxiliares. Estoques entre 1 e 5 un. Nada vai para maleta de revendedora
              — isso continua manual.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor="test-count">Quantos produtos gerar?</Label>
            <Input
              id="test-count"
              type="number"
              inputMode="numeric"
              min={1}
              max={500}
              value={count}
              onChange={(e) => setCount(e.target.value)}
              autoFocus
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setGenerateOpen(false)} disabled={generating}>
              Cancelar
            </Button>
            <Button onClick={handleGenerate} disabled={generating}>
              {generating ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="mr-2 h-4 w-4" />
              )}
              {generating ? 'Gerando...' : 'Gerar'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Modal 2 — Prévia da limpeza */}
      <Dialog open={previewOpen} onOpenChange={setPreviewOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Prévia da limpeza</DialogTitle>
            <DialogDescription>
              Tudo abaixo será apagado. Produtos reais não são tocados; estoques físicos de produtos
              de teste vão junto com o produto.
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-72 overflow-y-auto rounded-md border divide-y">
            {preview ? (
              PREVIEW_ROWS.map((row) => (
                <div key={row.key} className="flex items-center justify-between px-3 py-2 text-sm">
                  <span>{row.label}</span>
                  <span className="font-mono font-semibold">{preview[row.key] || 0}</span>
                </div>
              ))
            ) : (
              <div className="px-3 py-4 text-sm text-muted-foreground">Carregando...</div>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            Total de {totalPreviewItems} registros afetados.
          </p>
          <DialogFooter className="gap-2 sm:gap-0">
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button
                  variant="destructive"
                  disabled={cleaning || !preview || totalPreviewItems === 0}
                >
                  <Trash2 className="mr-2 h-4 w-4" />
                  Apagar dados de teste
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Confirmar limpeza?</AlertDialogTitle>
                  <AlertDialogDescription>
                    Esta ação é irreversível. Tudo listado acima será apagado permanentemente.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancelar</AlertDialogCancel>
                  <AlertDialogAction onClick={handleCleanup} disabled={cleaning}>
                    {cleaning ? (
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    ) : (
                      <Trash2 className="mr-2 h-4 w-4" />
                    )}
                    {cleaning ? 'Limpando...' : 'Confirmar e apagar'}
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
            <Button variant="outline" onClick={() => setPreviewOpen(false)} disabled={cleaning}>
              Fechar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
