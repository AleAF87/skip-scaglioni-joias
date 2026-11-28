/**
 * Blocos da montagem da maleta — organização VISUAL apenas.
 *
 * Cada clique em "Separar Bloco" transforma tudo que foi lançado desde o último
 * corte em um bloco fechado (com a quantidade de peças daquele trecho). Depois
 * do corte, novas peças entram como "bloco em aberto" e assim por diante.
 *
 * Persistência: localStorage (o usuário não pediu para salvar blocos no banco).
 * Um registro por revendedora+operador. A limpeza acontece ao confirmar a
 * entrega oficial ou ao clicar em "Nova Montagem" — nunca afeta o rascunho do
 * PocketBase nem a entrega oficial.
 */

export interface DeliveryBlocksState {
  /** Peças de cada bloco já fechado, na ordem em que foram criados. */
  closedBlocks: number[]
  /** Peças lançadas desde o último corte (bloco em aberto / andamento). */
  openBlockPieces: number
}

const STORAGE_PREFIX = 'maleta-blocos'

function storageKey(resellerId: string): string {
  return `${STORAGE_PREFIX}:${resellerId}`
}

function readState(resellerId: string): DeliveryBlocksState {
  try {
    const raw = localStorage.getItem(storageKey(resellerId))
    if (!raw) return { closedBlocks: [], openBlockPieces: 0 }
    const parsed = JSON.parse(raw) as Partial<DeliveryBlocksState>
    if (!parsed || !Array.isArray(parsed.closedBlocks)) {
      return { closedBlocks: [], openBlockPieces: 0 }
    }
    return {
      closedBlocks: parsed.closedBlocks.map((n) => Math.max(0, Number(n) || 0)),
      openBlockPieces: Math.max(0, Number(parsed.openBlockPieces) || 0),
    }
  } catch {
    return { closedBlocks: [], openBlockPieces: 0 }
  }
}

function writeState(resellerId: string, state: DeliveryBlocksState) {
  try {
    localStorage.setItem(storageKey(resellerId), JSON.stringify(state))
  } catch {
    /* localStorage indisponível — blocos seguem só em memória */
  }
}

export const deliveryBlocksService = {
  get(resellerId: string): DeliveryBlocksState {
    return readState(resellerId)
  },

  save(resellerId: string, state: DeliveryBlocksState) {
    writeState(resellerId, state)
  },

  clear(resellerId: string) {
    try {
      localStorage.removeItem(storageKey(resellerId))
    } catch {
      /* noop */
    }
  },
}
