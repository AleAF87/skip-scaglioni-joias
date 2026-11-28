/**
 * Conferência da maleta — lista 100% local (localStorage), nada oficial.
 *
 * Um registro por revendedora+operador (o operador logado do dispositivo).
 * A conferência só compara as peças da maleta com o que está fisicamente
 * dentro dela, e NÃO altera rascunho, posse ou estoque de forma alguma.
 *
 * A limpeza acontece explicitamente:
 * - ao clicar em "Nova Montagem" (reset visual, sem apagar o rascunho do PB);
 * - ao confirmar a entrega oficial (nova maleta).
 */

import { Product } from '@/types'

export interface ConferenceEntry {
  /** marca de onde veio o produto conferido */
  draftItemId: string
  product: Product
  quantity: number
  selling_price: number
  source: 'basket' | 'extra'
}

interface StorageShape {
  entries: ConferenceEntry[]
  /** data da última movimentação, para depuração */
  updated_at?: string
}

const STORAGE_PREFIX = 'maleta-conferencia'

function storageKey(resellerId: string): string {
  return `${STORAGE_PREFIX}:${resellerId}`
}

function readEntries(resellerId: string): ConferenceEntry[] {
  try {
    const raw = localStorage.getItem(storageKey(resellerId))
    if (!raw) return []
    const parsed = JSON.parse(raw) as StorageShape
    if (!parsed || !Array.isArray(parsed.entries)) return []
    return parsed.entries.filter((e) => e && e.product && e.product.id)
  } catch {
    return []
  }
}

function writeEntries(resellerId: string, entries: ConferenceEntry[]) {
  try {
    const payload: StorageShape = {
      entries,
      updated_at: new Date().toISOString(),
    }
    localStorage.setItem(storageKey(resellerId), JSON.stringify(payload))
  } catch {
    /* localStorage indisponível (modo privado etc) — conferência segue em memória */
  }
}

export const conferenceService = {
  get(resellerId: string): ConferenceEntry[] {
    return readEntries(resellerId)
  },

  save(resellerId: string, entries: ConferenceEntry[]) {
    writeEntries(resellerId, entries)
  },

  clear(resellerId: string) {
    try {
      localStorage.removeItem(storageKey(resellerId))
    } catch {
      /* noop */
    }
  },
}
