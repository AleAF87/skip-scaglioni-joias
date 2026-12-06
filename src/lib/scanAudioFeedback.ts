import { Product } from '@/types'
import { resolveStockTypeMaterialNames } from '@/lib/stockCategoryNames'

/**
 * Retorno sonoro das leituras na montagem da maleta.
 * - Bipes gerados com Web Audio API (oscilador), sem arquivos externos.
 * - Voz com SpeechSynthesis em pt-BR; sem voz pt-BR cai para a voz padrão.
 * - A voz só fala depois do bipe terminar.
 */

export type ScanAudioMode = 'mute' | 'beep' | 'voice-code' | 'voice-name'

export const SCAN_AUDIO_MODES: { value: ScanAudioMode; label: string }[] = [
  { value: 'mute', label: 'Mudo' },
  { value: 'beep', label: 'Apenas bipe' },
  { value: 'voice-code', label: 'Voz: código de barras' },
  { value: 'voice-name', label: 'Voz: categoria e nome' },
]

/** ok = peça adicionada; notFound = código não encontrado; failed = encontrada, mas não adicionada */
export type ScanOutcome = 'ok' | 'notFound' | 'failed'

const DEFAULT_MODE: ScanAudioMode = 'mute'
const VOICE_NOT_FOUND = 'Produto não encontrado'
const SPEECH_TIMEOUT_MS = 8000

function storageKey(userId: string | null | undefined): string {
  return `maleta-scan-audio:${userId || 'anon'}`
}

/** Lê a escolha salva do usuário; qualquer valor inválido volta para "Mudo". */
export function getScanAudioMode(userId: string | null | undefined): ScanAudioMode {
  try {
    const raw = window.localStorage.getItem(storageKey(userId))
    const found = SCAN_AUDIO_MODES.find((m) => m.value === raw)
    return found ? found.value : DEFAULT_MODE
  } catch {
    return DEFAULT_MODE
  }
}

export function saveScanAudioMode(userId: string | null | undefined, mode: ScanAudioMode): void {
  try {
    window.localStorage.setItem(storageKey(userId), mode)
  } catch {
    /* armazenamento indisponível — a escolha vale só nesta sessão */
  }
}

let audioCtx: AudioContext | null = null

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null
  if (!audioCtx) {
    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Ctor) return null
    try {
      audioCtx = new Ctor()
    } catch {
      return null
    }
  }
  if (audioCtx.state === 'suspended') void audioCtx.resume().catch(() => undefined)
  return audioCtx
}

function playTone(ctx: AudioContext, freq: number, startAt: number, duration: number): void {
  const osc = ctx.createOscillator()
  const gain = ctx.createGain()
  osc.type = 'sine'
  osc.frequency.setValueAtTime(freq, startAt)
  gain.gain.setValueAtTime(0.0001, startAt)
  gain.gain.exponentialRampToValueAtTime(0.25, startAt + 0.01)
  gain.gain.exponentialRampToValueAtTime(0.0001, startAt + duration)
  osc.connect(gain)
  gain.connect(ctx.destination)
  osc.start(startAt)
  osc.stop(startAt + duration + 0.02)
}

/**
 * Toca o bipe: certo = tom agudo curto; erro = dois tons graves.
 * Retorna a duração aproximada em ms para sequenciar a voz depois.
 */
function playBeep(kind: 'ok' | 'error'): number {
  const ctx = getAudioContext()
  if (!ctx) return 0
  const t = ctx.currentTime + 0.01
  if (kind === 'ok') {
    playTone(ctx, 2200, t, 0.12)
    return 130
  }
  // Erro chamativo: três pulsos alternados em tom alto e grave
  const seq = [880, 440, 880, 440, 880]
  seq.forEach((f, i) => playTone(ctx, f, t + i * 0.18, 0.16))
  return 900
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Fala o texto em pt-BR. Sem voz pt-BR instalada, usa a voz padrão do aparelho. */
export function speakText(text: string): Promise<void> {
  return new Promise((resolve) => {
    if (
      !text ||
      typeof window === 'undefined' ||
      !('speechSynthesis' in window) ||
      typeof SpeechSynthesisUtterance === 'undefined'
    ) {
      resolve()
      return
    }
    const synth = window.speechSynthesis
    const utt = new SpeechSynthesisUtterance(text)
    utt.lang = 'pt-BR'
    try {
      const voices = synth.getVoices()
      const ptBr = voices.filter((v) => v.lang.toLowerCase().replace('_', '-').startsWith('pt-br'))
      // Preferência: vozes femininas conhecidas pt-BR; depois qualquer pt-BR
      const preferred = ['luciana', 'francisca', 'maria', 'google português', 'google portugues']
      const voice =
        ptBr.find((v) => preferred.some((p) => v.name.toLowerCase().includes(p))) || ptBr[0]
      if (voice) utt.voice = voice
    } catch {
      /* sem lista de vozes — usa a padrão */
    }
    const timer = window.setTimeout(resolve, SPEECH_TIMEOUT_MS)
    const done = () => {
      window.clearTimeout(timer)
      resolve()
    }
    utt.onend = done
    utt.onerror = done
    try {
      synth.cancel()
      synth.speak(utt)
    } catch {
      done()
    }
  })
}

/** "Categoria, Nome do produto" (ex.: "Anel, Solitário Ouro 18k"); sem categoria, só o nome.
 * `category` (opcional) sobrepõe a resolução local: usada quando o produto veio SEM
 * expand de categorias (ex.: resolve-barcode) e os nomes foram buscados à parte. */
export function getSpokenCategoryAndName(
  p: Product,
  category?: { tipo: string; material: string } | null,
): string {
  const name = (p.nome_produto || p.description || '').trim()
  // Mesma resolução da página /estoque (Tipo; cai no Material se não houver Tipo)
  const { tipo, material } = category || resolveStockTypeMaterialNames(p)
  const categoryName = (tipo || material).trim()
  return categoryName ? `${categoryName}, ${name}` : name
}

const DIGIT_WORDS = [
  'zero',
  'um',
  'dois',
  'três',
  'quatro',
  'cinco',
  'seis',
  'sete',
  'oito',
  'nove',
]

/** Código falado dígito a dígito, sem zeros à esquerda (ex.: "1196" → "um, um, nove, seis"). */
export function speakableCode(code: string): string {
  const digits = (code || '').replace(/\D/g, '').replace(/^0+(?=\d)/, '')
  return digits
    .split('')
    .map((d) => DIGIT_WORDS[Number(d)])
    .join(', ')
}

/** Texto que a voz deve falar para o modo e resultado escolhidos (null = não fala).
 * `extraSuffix` (ex.: "repetido") entra no FINAL da frase, em qualquer modo com voz. */
export function getScanSpeechText(
  mode: ScanAudioMode,
  outcome: ScanOutcome,
  code: string,
  product?: Product | null,
  category?: { tipo: string; material: string } | null,
  extraSuffix?: string | null,
): string | null {
  let base: string | null = null
  if (mode === 'voice-code') {
    base = speakableCode(code) || null
  } else if (mode === 'voice-name') {
    if (outcome === 'notFound') {
      base = VOICE_NOT_FOUND
    } else if (outcome === 'ok' && product) {
      base = getSpokenCategoryAndName(product, category) || null
    }
  }
  if (!base) return null
  return extraSuffix ? `${base}, ${extraSuffix}` : base
}

/**
 * Dispara o feedback da leitura: bipe primeiro e, em seguida, a voz (se o modo tiver voz).
 */
export async function playScanFeedback(
  mode: ScanAudioMode,
  outcome: ScanOutcome,
  code: string,
  product?: Product | null,
  category?: { tipo: string; material: string } | null,
  extraSuffix?: string | null,
): Promise<void> {
  if (mode === 'mute') return
  const ms = playBeep(outcome === 'ok' ? 'ok' : 'error')
  const speech = getScanSpeechText(mode, outcome, code, product, category, extraSuffix)
  if (!speech) return
  if (ms > 0) await wait(ms + 80)
  await speakText(speech)
}
