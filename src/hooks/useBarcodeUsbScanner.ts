import { useEffect, useRef } from 'react'

/**
 * Capturador global de leitor USB de código de barras — padrão único do sistema.
 *
 * O leitor físico "digita" o código em rajada (Δ de ~20–80ms entre teclas) e
 * ALGUNS modelos NÃO enviam Enter no final. Este hook aceita os dois formatos:
 * - Enter físico: termina a leitura na hora (terminador imediato);
 * - SEM Enter: a rajada termina pela PAUSA — ~175ms sem tecla nova consideram
 *   o código completo ("Enter virtual") e disparam onScan. Tecla chegando
 *   dentro da janela rearma o timer (código ainda incompleto).
 *
 * Distinção leitor × humano é por VELOCIDADE:
 * - teclas com Δ <= 120ms entre si formam rajada (ritmo do leitor);
 * - qualquer gap humano (> 120ms) quebra a rajada — digitação normal nunca é
 *   capturada, inclusive com o campo focado;
 * - comprimento mínimo (minLength) filtra ruído curto.
 *
 * Com um INPUT focado, a rajada é digitada normalmente no campo (o handler da
 * página substitui/limpa o valor ao processar — leitura nova substitui a
 * anterior); o hook não prende dígito e não interfere na digitação. Em
 * TEXTAREA (notas, observações…) nunca há leitura.
 *
 * O listener escuta a PÁGINA INTEIRA (window, capture), sempre ativo enquanto
 * a página está montada — nunca desligado por foco, clique ou limpeza de campo:
 * - lê SEM precisar clicar/focar no campo (inclusive após limpar pelo "x");
 * - rajada nova (tecla após pausa) descarta a anterior: nunca acumula leituras;
 * - Enter HUMANO sem rajada antes tem comportamento nativo (form submit etc.).
 *
 * O listener NUNCA é remontado entre renders: onScan fica em ref (latest-ref) —
 * só `enabled`/`minLength` mudando remonta. O callback passado pode ser uma
 * função inline qualquer sem quebrar a rajada.
 */
const READ_KEY_MAX_GAP_MS = 120 // Δ máx. entre teclas do leitor (medido: 20–80ms)
const BURST_END_PAUSE_MS = 175 // silêncio que encerra a rajada ("Enter virtual")

export function useBarcodeUsbScanner(
  onScan: (code: string) => void | Promise<unknown>,
  options?: { enabled?: boolean; minLength?: number },
) {
  const enabled = options?.enabled ?? true
  const minLength = options?.minLength ?? 3

  // latest-ref: o handler mais recente é sempre o chamado, sem remontar o listener
  const onScanRef = useRef(onScan)
  onScanRef.current = onScan

  // Rajada em andamento (teclas do leitor ou digitação muito rápida)
  const burstRef = useRef<{
    chars: string
    startedAt: number
    inField: boolean
  } | null>(null)
  const lastKeyTimeRef = useRef(0)
  const pauseTimerRef = useRef<number | null>(null)

  useEffect(() => {
    if (!enabled) return

    const clearPauseTimer = () => {
      if (pauseTimerRef.current !== null) {
        window.clearTimeout(pauseTimerRef.current)
        pauseTimerRef.current = null
      }
    }

    const resetBurst = (reason?: string) => {
      const burst = burstRef.current
      burstRef.current = null
      if (burst && reason && burst.chars.length >= 3) {
        console.info(`[scanner] rajada descartada (${reason}): "${burst.chars}"`)
      }
      return burst
    }

    // Fim da rajada por pausa — o "Enter virtual" para leitores sem Enter
    const finishBurstByPause = () => {
      pauseTimerRef.current = null
      const burst = resetBurst()
      if (!burst) return
      const elapsed = Date.now() - burst.startedAt
      if (burst.chars.length < minLength) {
        console.info(
          `[scanner] fim de rajada por pausa — muito curta (${burst.chars.length} < ${minLength}), descartada: "${burst.chars}"`,
        )
        return
      }
      console.info(
        `[scanner] fim de rajada por pausa (Enter virtual) — ${burst.chars.length} teclas em ${elapsed}ms${burst.inField ? ', campo focado' : ''}: "${burst.chars}"`,
      )
      void onScanRef.current(burst.chars)
    }

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      const isInput = target?.tagName === 'INPUT'
      const isTextarea = target?.tagName === 'TEXTAREA'
      const now = Date.now()

      // Enter físico: terminador imediato
      if (e.key === 'Enter') {
        const burst = resetBurst()
        const isScanBurst = !!burst && burst.chars.length >= minLength
        // Cancela o Enter virtual pendente: o Enter físico já fecha a leitura
        clearPauseTimer()
        if (isInput || isTextarea) {
          if (isScanBurst) {
            // Campo focado + rajada de leitor: processa a RAJADA (não o campo,
            // que pode ter valor antigo concatenado) — leitura nova substitui
            e.preventDefault()
            console.info(`[scanner] Enter físico (campo focado) — código: "${burst.chars}"`)
            void onScanRef.current(burst.chars)
          }
          // Sem rajada de leitor: Enter humano com comportamento nativo da página
          return
        }
        if (isScanBurst) {
          e.preventDefault()
          console.info(`[scanner] Enter físico — código completo: "${burst.chars}"`)
          void onScanRef.current(burst.chars)
        }
        return
      }

      // Teclas não imprimíveis (modificadoras, navegação, Backspace…) e tecla
      // segurada (repeat) são humanas: quebram qualquer rajada pendente
      if (e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey || e.repeat) {
        clearPauseTimer()
        resetBurst('tecla humana/não imprimível')
        return
      }

      // TEXTAREA (notas, observações…): digitação humana nunca é leitura
      if (isTextarea) {
        clearPauseTimer()
        resetBurst('textarea')
        return
      }

      const gap = now - lastKeyTimeRef.current
      lastKeyTimeRef.current = now

      const burst = burstRef.current
      if (!burst || gap > READ_KEY_MAX_GAP_MS) {
        // Rajada nova — ou gap humano (> 120ms) quebrou a rajada anterior
        if (burst && burst.chars.length >= 3) {
          console.info(`[scanner] rajada abortada (gap humano de ${gap}ms): "${burst.chars}"`)
        }
        clearPauseTimer()
        burstRef.current = {
          chars: e.key,
          startedAt: now,
          inField: !!isInput,
        }
        console.info(`[scanner] início de rajada${isInput ? ' (campo focado)' : ''}: "${e.key}"`)
      } else {
        // Tecla dentro do ritmo do leitor: continua a rajada
        burst.chars += e.key
        if (isInput) burst.inField = true
      }

      // (Re)arma o timer da pausa: silêncio de ~175ms fecha o código
      clearPauseTimer()
      pauseTimerRef.current = window.setTimeout(finishBurstByPause, BURST_END_PAUSE_MS)
    }

    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      clearPauseTimer()
    }
  }, [enabled, minLength])
}
