import { useEffect } from 'react'

/**
 * Capturador global de leitor USB de código de barras — padrão único do sistema,
 * extraído da página de montagem de maleta (ResellerDeliveryPage).
 *
 * O leitor físico "digita" o código em rajada (teclas com <120ms entre si) e
 * finaliza com Enter. Este hook escuta o teclado DA PÁGINA INTEIRA:
 * - lê SEM precisar clicar/focar no campo (comportamento 2);
 * - quando um campo já está focado, intercepta a rajada e o Enter: o campo nunca
 *   fica preso no primeiro dígito e o código chega COMPLETO via onScan (3);
 * - o handler da página decide o que fazer com o código (em geral limpa o valor
 *   anterior do campo e lança o novo — comportamento 1);
 * - rajada nova (pausa longa) descarta o buffer anterior: nunca acumula leituras;
 * - digitação humana (teclas lentas) não é interceptada;
 * - dentro de modais (role="dialog") os campos de texto não são interceptados,
 *   para não quebrar digitação em formulários de edição.
 */
export function useBarcodeUsbScanner(
  onScan: (code: string) => void | Promise<unknown>,
  options?: { enabled?: boolean; minLength?: number; burstGapMs?: number },
) {
  const enabled = options?.enabled ?? true
  const minLength = options?.minLength ?? 3
  const burstGapMs = options?.burstGapMs ?? 120

  useEffect(() => {
    if (!enabled) return

    let buffer = ''
    let lastKeyTime = 0

    const onKeyDown = (e: KeyboardEvent) => {
      const now = Date.now()
      const gap = now - lastKeyTime
      lastKeyTime = now

      if (e.key === 'Enter') {
        if (buffer.length >= minLength) {
          e.preventDefault()
          const code = buffer
          buffer = ''
          void onScan(code)
        }
        return
      }

      const target = e.target as HTMLElement | null
      const isTextField = !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')

      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        // Dentro de modal (formulário de edição): digitação humana em campo de
        // texto nunca alimenta o buffer — o leitor USB não é capturado aí.
        if (isTextField && target!.closest('[role="dialog"]')) {
          buffer = ''
          return
        }
        // Nova rajada: descarta o buffer anterior (nunca acumular leituras)
        buffer = gap > burstGapMs ? e.key : buffer + e.key
        if (buffer.length >= 2 && isTextField) {
          // Evita duplicar a leitura dentro do campo focado (o código chega
          // completo via onScan; o campo não recebe dígito por dígito).
          e.preventDefault()
        }
      }
    }

    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [onScan, enabled, minLength, burstGapMs])
}
