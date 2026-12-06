import { Product } from '@/types'
import { resolveStockTypeMaterialNames } from '@/lib/stockCategoryNames'
import { valorPorExtenso } from '@/lib/numberToWords'

/**
 * Retorno sonoro das leituras na montagem da maleta.
 * - Bipes gerados com Web Audio API (oscilador), sem arquivos externos.
 * - Voz com SpeechSynthesis em pt-BR; sem voz pt-BR cai para a voz padrão.
 * - A voz só fala depois do bipe terminar.
 * - Opções COMBINÁVEIS (switches): bipe, código, categoria/nome e valor.
 * - A lista de vozes é aquecida desde a montagem da página (voiceschanged +
 *   polling): na primeira fala da sessão a voz feminina pt-BR já está cacheada
 *   (sem isso, getVoices() volta vazio e o aparelho usa a voz padrão, masculina).
 */

/** Opções combináveis do retorno sonoro (todos podem ligar ao mesmo tempo). */
export interface ScanAudioFlags {
  beep: boolean
  code: boolean
  name: boolean
  value: boolean
}

/** Ordem EXIBIDA no seletor e SEGUIDA na fala: bipe → código → nome → valor. */
export const SCAN_AUDIO_TOGGLES: { key: keyof ScanAudioFlags; label: string }[] = [
  { key: 'beep', label: 'Bipe' },
  { key: 'code', label: 'Código de barras' },
  { key: 'name', label: 'Categoria e nome' },
  { key: 'value', label: 'Valor' },
]

/** ok = peça adicionada; notFound = código não encontrado; failed = encontrada, mas não adicionada */
export type ScanOutcome = 'ok' | 'notFound' | 'failed'

const DEFAULT_FLAGS: ScanAudioFlags = { beep: false, code: false, name: false, value: false }
const VOICE_NOT_FOUND = 'Produto não encontrado'
const SPEECH_TIMEOUT_MS = 8000
/** Velocidade da fala do código dígito a dígito (6 dígitos ≈ 3 segundos). */
export const CODE_SPEECH_RATE = 2.0

function storageKey(userId: string | null | undefined): string {
  return `maleta-scan-audio-flags:${userId || 'anon'}`
}

/** Chave LEGADA do modo único (Mudo/Apenas bipe/Voz:...), usada só na migração. */
function legacyStorageKey(userId: string | null | undefined): string {
  return `maleta-scan-audio:${userId || 'anon'}`
}

/** Modo único antigo → switches equivalentes (voz sempre vinha com bipe antes). */
function migrateLegacyMode(raw: string | null): ScanAudioFlags {
  switch (raw) {
    case 'beep':
      return { beep: true, code: false, name: false, value: false }
    case 'voice-code':
      return { beep: true, code: true, name: false, value: false }
    case 'voice-name':
      return { beep: true, code: false, name: true, value: false }
    default:
      return { ...DEFAULT_FLAGS }
  }
}

function sanitizeFlags(raw: unknown): ScanAudioFlags {
  const obj = (raw || {}) as Partial<Record<keyof ScanAudioFlags, unknown>>
  return {
    beep: obj.beep === true,
    code: obj.code === true,
    name: obj.name === true,
    value: obj.value === true,
  }
}

/** Lê os switches salvos do usuário; migra o modo único antigo na primeira carga. */
export function getScanAudioFlags(userId: string | null | undefined): ScanAudioFlags {
  try {
    const raw = window.localStorage.getItem(storageKey(userId))
    if (raw) return sanitizeFlags(JSON.parse(raw))
    // Migração: sem preferência nova, converte a escolha antiga (e a grava).
    const flags = migrateLegacyMode(window.localStorage.getItem(legacyStorageKey(userId)))
    window.localStorage.setItem(storageKey(userId), JSON.stringify(flags))
    return flags
  } catch {
    return { ...DEFAULT_FLAGS }
  }
}

export function saveScanAudioFlags(userId: string | null | undefined, flags: ScanAudioFlags): void {
  try {
    window.localStorage.setItem(storageKey(userId), JSON.stringify(flags))
  } catch {
    /* armazenamento indisponível — a escolha vale só nesta sessão */
  }
}

// ---------------------------------------------------------------------------
// Aquecimento da lista de vozes (evita a voz masculina padrão na 1ª leitura)
// ---------------------------------------------------------------------------

let cachedVoice: SpeechSynthesisVoice | null = null
let voicesResolved = false
let voicesWarmed = false

function pickPreferredPtBrVoice(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | null {
  const ptBr = voices.filter((v) => v.lang.toLowerCase().replace('_', '-').startsWith('pt-br'))
  if (ptBr.length === 0) return null
  // Preferência: vozes femininas conhecidas pt-BR; depois qualquer pt-BR
  const preferred = ['luciana', 'francisca', 'maria', 'google português', 'google portugues']
  return ptBr.find((v) => preferred.some((p) => v.name.toLowerCase().includes(p))) || ptBr[0]
}

/**
 * Aquece e cacheia a voz feminina pt-BR: chamar na MONTAGEM da página.
 * Em Chrome/Safari/Android getVoices() volta vazia na primeira chamada da
 * sessão — ouvimos `voiceschanged` e ainda fazemos um polling curto, porque
 * alguns navegadores nunca disparam o evento.
 */
export function initScanAudioVoices(): void {
  if (voicesWarmed) return
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return
  voicesWarmed = true
  const synth = window.speechSynthesis
  const resolve = () => {
    if (voicesResolved) return
    try {
      const voices = synth.getVoices()
      if (voices.length === 0) return
      cachedVoice = pickPreferredPtBrVoice(voices)
      voicesResolved = true
    } catch {
      /* sem lista de vozes — segue com a voz padrão na hora da fala */
    }
  }
  resolve()
  if (voicesResolved) return
  try {
    synth.addEventListener?.('voiceschanged', resolve, { once: true })
  } catch {
    /* navegadores sem addEventListener — o polling cobre */
  }
  // Polling: cobre navegadores que nunca disparam voiceschanged
  for (let i = 1; i <= 10; i++) window.setTimeout(resolve, i * 250)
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

/** Fala o texto em pt-BR com a voz FEMININA cacheada (rate opcional, padrão 1). */
export function speakText(text: string, opts?: { rate?: number }): Promise<void> {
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
    utt.rate = opts?.rate && opts.rate > 0 ? opts.rate : 1
    try {
      // Voz cacheada no aquecimento; sem cache (nunca aquecido), tenta agora.
      const voice = cachedVoice ?? pickPreferredPtBrVoice(synth.getVoices())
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

/** Remove "reais/real" e "centavos/centavo" do extenso (a fala do Valor não diz a moeda). */
function stripCurrencyWords(text: string): string {
  return text
    .replace(/\s+de\s+(reais|real)$/i, '')
    .replace(/\s+(reais|real|centavos|centavo)$/i, '')
    .trim()
}

/**
 * Preço falado SEM a palavra "reais": inteiro por extenso + " e " + centavos
 * por extenso. Ex.: 149.95 → "cento e quarenta e nove e noventa e cinco";
 * 120.00 → "cento e vinte". Retorna null quando não há valor para falar.
 */
export function speakablePrice(value: number | null | undefined): string | null {
  if (value === null || value === undefined || !isFinite(value) || value <= 0) return null
  const fixed = Math.round(value * 100) / 100
  const inteira = Math.floor(fixed)
  const centavos = Math.round((fixed - inteira) * 100)
  const partes: string[] = []
  if (inteira > 0) partes.push(stripCurrencyWords(valorPorExtenso(inteira)))
  if (centavos > 0) partes.push(stripCurrencyWords(valorPorExtenso(centavos / 100)))
  const spoken = partes.filter(Boolean).join(' e ').trim()
  return spoken || null
}

/** Um trecho falado: texto + velocidade (só o código usa rate 2.0). */
export interface ScanSpeechPart {
  text: string
  rate: number
}

/** Trechos a falar, NA ORDEM: código (rate 2.0) → categoria/nome → valor. */
export function getScanSpeechParts(
  flags: ScanAudioFlags,
  outcome: ScanOutcome,
  code: string,
  product?: Product | null,
  category?: { tipo: string; material: string } | null,
  extraSuffix?: string | null,
): ScanSpeechPart[] {
  const parts: ScanSpeechPart[] = []
  if (flags.code) {
    const spoken = speakableCode(code)
    if (spoken) parts.push({ text: spoken, rate: CODE_SPEECH_RATE })
  }
  if (flags.name) {
    if (outcome === 'notFound') {
      parts.push({ text: VOICE_NOT_FOUND, rate: 1 })
    } else if (outcome === 'ok' && product) {
      const spoken = getSpokenCategoryAndName(product, category)
      if (spoken) parts.push({ text: spoken, rate: 1 })
    }
  }
  if (flags.value && outcome === 'ok' && product) {
    const spoken = speakablePrice(product.selling_price)
    if (spoken) parts.push({ text: spoken, rate: 1 })
  }
  // Sufixo (ex.: "repetido") entra no FINAL da última frase falada
  if (extraSuffix && parts.length > 0) {
    const last = parts[parts.length - 1]
    parts[parts.length - 1] = { ...last, text: `${last.text}, ${extraSuffix}` }
  }
  return parts
}

function hasAnyFlag(flags: ScanAudioFlags): boolean {
  return flags.beep || flags.code || flags.name || flags.value
}

/**
 * Dispara o feedback da leitura: bipe primeiro (se ligado) e, em seguida, os
 * trechos de voz na ordem código → categoria/nome → valor. Tudo desligado =
 * silêncio total.
 */
export async function playScanFeedback(
  flags: ScanAudioFlags,
  outcome: ScanOutcome,
  code: string,
  product?: Product | null,
  category?: { tipo: string; material: string } | null,
  extraSuffix?: string | null,
): Promise<void> {
  if (!hasAnyFlag(flags)) return
  const ms = flags.beep ? playBeep(outcome === 'ok' ? 'ok' : 'error') : 0
  const parts = getScanSpeechParts(flags, outcome, code, product, category, extraSuffix)
  if (parts.length === 0) return
  if (ms > 0) await wait(ms + 80)
  for (const part of parts) {
    await speakText(part.text, { rate: part.rate })
  }
}

// ---------------------------------------------------------------------------
// Amostra do botão "testar som": mesma sequência do retorno real
// ---------------------------------------------------------------------------

const SAMPLE_CODE = '584975'
const SAMPLE_NAME = 'Anel, Solitário Ouro 18k'
const SAMPLE_PRICE = 149.95

/** Toca a amostra do que estiver ligado, na mesma ordem da fala real. */
export async function playScanSampleFeedback(flags: ScanAudioFlags): Promise<void> {
  if (!hasAnyFlag(flags)) return
  const ms = flags.beep ? playBeep('ok') : 0
  const parts: ScanSpeechPart[] = []
  if (flags.code) {
    const spoken = speakableCode(SAMPLE_CODE)
    if (spoken) parts.push({ text: spoken, rate: CODE_SPEECH_RATE })
  }
  if (flags.name) parts.push({ text: SAMPLE_NAME, rate: 1 })
  if (flags.value) {
    const spoken = speakablePrice(SAMPLE_PRICE)
    if (spoken) parts.push({ text: spoken, rate: 1 })
  }
  if (ms > 0) await wait(ms + 80)
  for (const part of parts) {
    await speakText(part.text, { rate: part.rate })
  }
}
