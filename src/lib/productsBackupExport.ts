/**
 * Exportação de backup em LOTES (v0.0.402).
 * Substitui a exportação de arquivo único, que em produção estourava o timeout
 * da conexão (~230s com ~1.400 produtos → "broken pipe").
 *
 * Fluxo decidido com o usuário (fechado):
 *  - Modal lista os lotes (~100 produtos cada) e AVANÇA SOZINHO;
 *  - cada lote pronto JÁ dispara o download do seu próprio ZIP;
 *  - lote com falha: vermelho, "Tentar novamente" (só aquele lote) e
 *    "Cancelar tudo" (para os demais, mantém o já baixado);
 *  - resumo final: lotes baixados / com falha (+ baixar faltantes daí mesmo);
 *  - o ÚLTIMO lote traz, além dos produtos, o CSV de consignação
 *    (maletas/entregas com preços gravados + posses por revendedora).
 */

import pb from '@/lib/pocketbase/client'

const BATCH_ROUTE = '/backend/v1/products/export/backup-batch'

export const BACKUP_BATCH_SIZE = 100

export interface BackupPhotoFailure {
  product: string
  file: string
  reason: string
}

export interface BackupBatchPhoto {
  product_id: string
  index: number
  filename: string
  mime: string
  data_base64: string
}

export interface BackupBatchRow {
  id: string
  code: string
  sku_novo: string
  description: string
  nome_produto: string
  variacao: string
  type: string
  material: string
  size: string
  category: string
  brand: string
  quantity: number
  qtde_inicial: number
  qtde_loja_virtual: number
  cost_price: number
  selling_price: number
  location: string
  barcode: string
  barcode_tecson: string
  cod_produto_tecson: string
  id_tecson: string
  observacoes: string
  image_url: string
  photo_files: string
  created: string
  updated: string
}

export interface BackupBatchResponse {
  page: number
  perPage: number
  totalProducts: number
  totalPages: number
  photos_total: number
  photos_ok: number
  photos_failed: number
  photos_failed_list: BackupPhotoFailure[]
  rows: BackupBatchRow[]
  photos: BackupBatchPhoto[]
  consignment_csv_base64: string | null
}

export type BackupBatchStatus = 'pending' | 'downloading' | 'done' | 'failed' | 'cancelled'

export interface BackupBatchState {
  page: number
  status: BackupBatchStatus
  photosOk: number
  photosFailed: number
  failures: BackupPhotoFailure[]
  error?: string
}

const csvCell = (v: unknown): string => {
  const s = v === undefined || v === null ? '' : String(v)
  if (/[",;\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"'
  return s
}

/** Monta o CSV do lote com as MESMAS colunas do backup antigo. */
export const buildBatchCsv = (rows: BackupBatchRow[]): string => {
  const header = [
    'ID',
    'Codigo',
    'SKU Novo',
    'Descricao',
    'Nome Produto',
    'Variacao',
    'Tipo',
    'Material',
    'Tamanho',
    'Categoria',
    'Marca',
    'Quantidade',
    'Qtde Inicial',
    'Loja Virtual',
    'Preco Custo',
    'Preco Venda',
    'Localizacao',
    'Codigo Barras',
    'Codigo Barras Tecson',
    'Codigo Produto Tecson',
    'ID Tecson',
    'Observacoes',
    'Image URL',
    'Arquivo Foto',
    'Criado em',
    'Atualizado em',
  ]
  const lines = [header.join(';')]
  for (const r of rows) {
    lines.push(
      [
        r.id,
        r.code,
        r.sku_novo,
        r.description,
        r.nome_produto,
        r.variacao,
        r.type,
        r.material,
        r.size,
        r.category,
        r.brand,
        r.quantity,
        r.qtde_inicial,
        r.qtde_loja_virtual,
        r.cost_price,
        r.selling_price,
        r.location,
        r.barcode,
        r.barcode_tecson,
        r.cod_produto_tecson,
        r.id_tecson,
        r.observacoes,
        r.image_url,
        r.photo_files,
        r.created,
        r.updated,
      ]
        .map(csvCell)
        .join(';'),
    )
  }
  return '﻿' + lines.join('\r\n') + '\r\n'
}

const base64ToUint8 = (b64: string): Uint8Array => {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

const B64_SAFE_FILENAME = /[^a-zA-Z0-9._-]/g

export interface BatchRunCallbacks {
  /** Chamado a cada mudança de estado dos lotes (para re-render). */
  onUpdate: (batches: BackupBatchState[]) => void
  /** Dispara o download de um ZIP pronto. */
  onBatchReady: (page: number, zip: Blob, filename: string) => void
}

export class BackupBatchRunner {
  private cancelled = false
  private running = false
  private batches: BackupBatchState[] = []
  private totalPages = 0
  private totalProducts = 0

  get isCancelled() {
    return this.cancelled
  }

  get batchStates() {
    return this.batches
  }

  get totalBatches() {
    return this.totalPages || 0
  }

  get totalProductsCount() {
    return this.totalProducts
  }

  cancel() {
    this.cancelled = true
  }

  private emit(cb: BatchRunCallbacks) {
    cb.onUpdate(this.batches.map((b) => ({ ...b })))
  }

  private async fetchBatch(page: number, perPage: number): Promise<BackupBatchResponse> {
    return (await pb.send(BATCH_ROUTE, {
      method: 'POST',
      body: JSON.stringify({ page, perPage }),
      headers: { 'Content-Type': 'application/json' },
    })) as BackupBatchResponse
  }

  /**
   * Processa um único lote (busca + ZIP + download). Lança em falha.
   * Usado tanto pelo fluxo automático quanto pelo "Tentar novamente".
   */
  private async processBatch(
    page: number,
    perPage: number,
    cb: BatchRunCallbacks,
    dateStamp: string,
  ): Promise<BackupBatchState> {
    const st = this.batches.find((b) => b.page === page)
    if (!st) throw new Error('lote inexistente: ' + page)
    st.status = 'downloading'
    st.error = undefined
    this.emit(cb)

    const res = await this.fetchBatch(page, perPage)

    // Servidor pode informar um total maior que o previsto (produtos novos).
    if (res.totalPages > this.totalPages) {
      this.totalPages = res.totalPages
      while (this.batches.length < this.totalPages) {
        this.batches.push({
          page: this.batches.length + 1,
          status: 'pending',
          photosOk: 0,
          photosFailed: 0,
          failures: [],
        })
      }
    }

    // ZIP do lote
    const JSZip = (await import('jszip')).default
    const zip = new JSZip()
    const root = 'backup_produtos_' + dateStamp
    zip.file(root + '/produtos_lote_' + page + '.csv', buildBatchCsv(res.rows), {
      binary: false,
    })
    const photosDir = zip.folder(root + '/fotos')
    for (const ph of res.photos) {
      if (!ph || !ph.data_base64) continue
      let fname = ph.filename || 'produto_' + ph.product_id + '.jpg'
      fname = fname.replace(B64_SAFE_FILENAME, '_')
      photosDir?.file(fname, base64ToUint8(ph.data_base64))
    }
    if (res.consignment_csv_base64) {
      zip.file(root + '/consignacao_maletas_posses.csv', res.consignment_csv_base64, {
        base64: true,
      })
    }
    // Resumo do lote (falhas de foto mantidas como no backup antigo)
    const summaryLines = [
      'lote;' + page + ' de ' + res.totalPages,
      'produtos;' + res.rows.length,
      'fotos ok;' + res.photos_ok,
      'fotos com falha;' + res.photos_failed,
    ]
    for (const f of res.photos_failed_list) {
      summaryLines.push(
        'falha;' + f.product + ';' + f.file + ';' + f.reason.replace(/[\r\n;]/g, ' '),
      )
    }
    zip.file(root + '/resumo_lote.csv', summaryLines.join('\r\n'), { binary: false })

    const blob = await zip.generateAsync({ type: 'blob' })
    st.status = 'done'
    st.photosOk = res.photos_ok
    st.photosFailed = res.photos_failed
    st.failures = res.photos_failed_list || []
    this.emit(cb)
    cb.onBatchReady(
      page,
      blob,
      root + '_lote' + String(page).padStart(2, '0') + '_de' + res.totalPages + '.zip',
    )
    return st
  }

  /**
   * Fluxo automático: percorre os lotes em sequência, sem perguntar nada.
   * Para no primeiro lote que falha (os seguintes ficam pendentes; o modal
   * oferece "Tentar novamente" / "Cancelar tudo"), ou quando cancelado.
   */
  async run(cb: BatchRunCallbacks, perPage = BACKUP_BATCH_SIZE): Promise<void> {
    if (this.running) return
    this.running = true
    this.cancelled = false
    try {
      // Lote 1 define o total de páginas.
      const first = await this.fetchBatch(1, perPage)
      this.totalProducts = first.totalProducts
      this.totalPages = Math.max(1, first.totalPages)
      this.batches = []
      for (let i = 1; i <= this.totalPages; i++) {
        this.batches.push({
          page: i,
          status: 'pending',
          photosOk: 0,
          photosFailed: 0,
          failures: [],
        })
      }
      this.emit(cb)

      const dateStamp = new Date().toISOString().slice(0, 10)
      for (const st of this.batches) {
        if (this.cancelled) {
          for (const b of this.batches) {
            if (b.status === 'pending' || b.status === 'downloading') b.status = 'cancelled'
          }
          this.emit(cb)
          break
        }
        if (st.status === 'done') continue
        try {
          await this.processBatch(st.page, perPage, cb, dateStamp)
        } catch (err) {
          if (st.status === 'cancelled') break
          st.status = 'failed'
          st.error = err instanceof Error ? err.message : String(err)
          this.emit(cb)
          break // para o fluxo; o modal oferece retry/cancelar
        }
      }
      // Cancelamento após o último lote processado
      if (this.cancelled) {
        for (const b of this.batches) {
          if (b.status === 'pending' || b.status === 'downloading') b.status = 'cancelled'
        }
        this.emit(cb)
      }
    } finally {
      this.running = false
    }
  }

  /** "Tentar novamente": reprocessa SÓ aquele lote. */
  async retryBatch(
    page: number,
    cb: BatchRunCallbacks,
    perPage = BACKUP_BATCH_SIZE,
  ): Promise<void> {
    if (this.running) return
    this.running = true
    try {
      const dateStamp = new Date().toISOString().slice(0, 10)
      await this.processBatch(page, perPage, cb, dateStamp)
      // Se o lote recuperado era o único faltante e não há falhas, retoma
      // automaticamente os demais pendentes (mantém o fluxo "sozinho").
      const hasFailed = this.batches.some((b) => b.status === 'failed')
      if (!hasFailed && !this.cancelled) {
        for (const st of this.batches) {
          if (this.cancelled) break
          if (st.status === 'pending') {
            try {
              await this.processBatch(st.page, perPage, cb, dateStamp)
            } catch (err) {
              st.status = 'failed'
              st.error = err instanceof Error ? err.message : String(err)
              this.emit(cb)
              break
            }
          }
        }
      }
    } finally {
      this.running = false
    }
  }
}

export const backupBlobDownload = (blob: Blob, filename: string) => {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(() => URL.revokeObjectURL(url), 4000)
}
