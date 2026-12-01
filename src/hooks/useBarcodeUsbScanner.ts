import { useEffect, useRef } from 'react'

/**
 * Capturador global de leitor USB de código de barras — padrão único do sistema.
 *
 * O leitor físico "digita" o código em rajada (< 250ms entre teclas) e finaliza
 * com Enter. Este hook escuta o teclado DA PÁGINA INTEIRA (listener global em
 * window, sempre ativo enquanto a página montada — nunca é desligado por foco,
 * clique ou limpeza de campo):
 * - lê SEM precisar clicar/focar no campo (inclusive após limpar o campo pelo "x");
 * - com um campo de texto focado, a rajada é redirecionada para o buffer interno
 *   (o campo NÃO acumula dígito por dígito) e o Enter finaliza a leitura;
 * - o handler da página substitui o valor anterior do campo pelo código novo;
 * - rajada nova (pausa longa) descarta o buffer anterior: nunca acumula leituras;
 * - Enter HUMANO (sem rajada antes) tem comportamento nativo (form submit etc.);
 * - digitação humana em campo de texto nunca alimenta o buffer.
 *
 * O listener NUNCA é remontado entre renders: onScan fica em ref (latest-ref) —
 * só `enabled`/`minLength` mudando remonta. O callback passado pode ser uma
 * função inline qualquer sem quebrar a rajada.
 */
const BURST_MAX_GAP_MS = 250

export function useBarcodeUsbScanner(
  onScan: (code: string) => void | Promise<unknown>,
  options?: { enabled?: boolean; minLength?: number },
) {
  const enabled = options?.enabled ?? true
  const minLength = options?.minLength ?? 3

  // latest-ref: o handler mais recente é sempre o chamado, sem remontar o listener
  const onScanRef = useRef(onScan)
  onScanRef.current = onScan

  // O buffer vive em ref: o listener não é remontado a cada dígito
  const codeRef = useRef('')
  const lastKeyTimeRef = useRef(0)

  useEffect(() => {
    if (!enabled) return

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      const isTextField = !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')
      const isEnter = e.key === 'Enter'

      // Teclas modificadoras/navegação pura não interessam ao leitor
      if (
        (isTextField || e.key === 'Enter') &&
        (isTextField || Date.now() - lastKeyTimeRef.current < BURST_MAX_GAP_MS || codeRef.current)
      ) {
        return
      }

      lastKeyTimeRef.current = Date.now()

      if (isEnter) {
        // Enter fecha a leitura em andamento (ou age nativo, sem buffer)
        if (codeRef.current.length >= minLength) {
          e.preventDefault()
          const code = codeRef.current
          codeRef.current = ''
          void onScanRef.current(code)
        }
        return
      }

      if (e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey) return

      // Início de rajada nova (pausa longa): descarta o buffer anterior
      if (Date.now() - lastKeyTimeRef.current > BURST_MAX_GAP_MS && codeRef.current) {
        codeRef.current = ''
      }

      codeRef.current += e.key
      // Campo focado: o código chega COMPLETO via onScan — o campo não recebe
      // dígito por dígito (nunca fica preso no primeiro caractere)
      if (isTextField) e.preventDefault()
    }

    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [enabled, minLength])
}
