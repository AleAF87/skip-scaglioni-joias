import { useEffect, useRef } from 'react'

/**
 * Capturador global de leitor USB de código de barras — padrão único do sistema.
 *
 * O leitor físico "digita" o código em rajada (teclas com <120ms entre si) e
 * finaliza com Enter. Este hook escuta o teclado DA PÁGINA INTEIRA (listener
 * global em window, SEMPRE ativo enquanto a página montada — nunca é desligado
 * por foco, clique ou limpeza de campo):
 * - lê SEM precisar clicar/focar no campo (inclusive após limpar o campo pelo "x");
 * - quando um campo de texto está focado, intercepta a rajada e o Enter: o código
 *   nunca fica preso no primeiro dígito e chega COMPLETO via onScan;
 * - o handler da página substitui o valor anterior do campo pelo código novo;
 * - rajada nova (pausa longa) descarta o buffer anterior: nunca acumula leituras;
 * - digitação humana (teclas lentas) nunca é interceptada nem alimenta o buffer;
 * - modais: o capturador segue ATIVO (leitura fora de campo de texto); digitação
 *   humana em campo de texto dentro de modal nunca alimenta o buffer.
 *
 * O listener NUNCA é remontado entre renders: onScan fica em ref (latest-ref) —
 * só `enabled`/`minLength`/`burstGapMs` mudando remonta. O callback passado pode
 * ser uma função inline qualquer sem quebrar a rajada.
 *
 * Instrumentação: cada evento relevante registra console.log com prefixo
 * [scanner] — tecla recebida, início/fim de rajada, código montado, callback
 * chamado e estado do listener (montado/desmontado).
 */
const SCANNER_LOG = '[scanner]'

export function useBarcodeUsbScanner(
  onScan: (code: string) => void | Promise<unknown>,
  options?: { enabled?: boolean; minLength?: number; burstGapMs?: number },
) {
  const enabled = options?.enabled ?? true
  const minLength = options?.minLength ?? 3
  const burstGapMs = options?.burstGapMs ?? 120

  // latest-ref: o handler mais recente é sempre o chamado, sem remontar o listener
  const onScanRef = useRef(onScan)
  onScanRef.current = onScan

  useEffect(() => {
    if (!enabled) {
      console.log(`${SCANNER_LOG} listener desativado (enabled=false) nesta página/estado`)
      return
    }

    let buffer = ''
    let lastKeyTime = 0
    let burstActive = false

    console.log(`${SCANNER_LOG} listener global ATIVO (montado nesta página)`)

    const onKeyDown = (e: KeyboardEvent) => {
      const now = Date.now()
      const gap = now - lastKeyTime
      lastKeyTime = now

      // Teclas modificadoras/navegação pura não interessam ao leitor
      if (e.key !== 'Enter' && (e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey)) return

      const target = e.target as HTMLElement | null
      const isTextField = !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')

      // Digitação HUMANA em campo de texto (teclas lentas): nunca alimenta o buffer
      if (isTextField && gap > burstGapMs * 3 && buffer.length === 0) {
        return
      }

      if (e.key === 'Enter') {
        // Enter chega dentro da rajada (leitor) → finaliza o código montado
        if (buffer.length >= minLength) {
          e.preventDefault()
          const code = buffer
          buffer = ''
          burstActive = false
          console.log(
            `${SCANNER_LOG} código montado: "${code}" → chamando callback (campo focado: ${isTextField})`,
          )
          void onScanRef.current(code)
        } else {
          // Enter humano (sem rajada antes): deixa o comportamento nativo do campo
          burstActive = false
          console.log(
            `${SCANNER_LOG} Enter sem código no buffer (len=${buffer.length}) — comportamento nativo do campo`,
          )
        }
        return
      }

      // Digitação humana em campo de texto DENTRO de modal: nunca alimenta o buffer
      if (isTextField && target!.closest('[role="dialog"]')) {
        buffer = ''
        return
      }

      if (!burstActive) {
        burstActive = true
        if (buffer.length > 0) {
          console.log(`${SCANNER_LOG} início de rajada: buffer anterior descartado ("${buffer}")`)
        } else {
          console.log(`${SCANNER_LOG} início de rajada`)
        }
        buffer = ''
      }

      buffer += e.key
      if (isTextField) {
        // Campo focado: o código chega COMPLETO via onScan — o campo não
        // recebe dígito por dígito (nunca fica preso no primeiro caractere).
        e.preventDefault()
      }
      console.log(`${SCANNER_LOG} tecla "${e.key}" (gap ${gap}ms) → buffer: "${buffer}"`)
    }

    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      console.log(`${SCANNER_LOG} listener global DESMONTADO (página/estado mudou)`)
    }
  }, [enabled, minLength, burstGapMs])
}
