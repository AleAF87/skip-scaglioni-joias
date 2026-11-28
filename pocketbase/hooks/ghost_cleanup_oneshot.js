// ONE-SHOT cron job — APAGAR ESTE ARQUIVO após a execução (v0.0.297).
// Executa UMA ÚNICA VEZ (job agendado para ~2 min após o deploy) a limpeza
// das 16 variações fantasma da importação Tecson em product_variations:
// quantity=0, sem codigo_barras, criadas em 2026-11-27 00:24:23, que bloqueiam
// o scanner na montagem da maleta (/revendedoras/entrega).
//
// Sem dependência de chamada HTTP autenticada (o usuário não tem credenciais
// de superuser do PocketBase). Roda com $app direto.
//
// Segurança:
//  - lista FECHADA dos 16 ids; nenhum outro registro é tocado;
//  - confere in-loco que cada registro ainda é a variação fantasma
//    (quantity=0 e codigo_barras vazio) antes de apagar — registro que não
//    confere é PRESERVADO;
//  - roda em transação única: ou apaga tudo que confere, ou nada.
//
// JSVM (Skip Cloud): sem import/export, sem require, sem spread de objeto.

routerAdd('POST', '/backend/v1/internal/ghost-cleanup-trigger', (e) => {
  // Rota dummy para forçar o deploy do arquivo; nada exposto aqui.
  return e.json(200, { ok: true })
})

cronAdd('ghost_variations_cleanup_oneshot', '5 14 28 11 *', () => {
  // Lista fechada dos 16 ids fantasma (verificados por db_query: todos com
  // quantity=0, codigo_barras vazio, created 2026-11-27 00:24:23).
  const GHOST_IDS = [
    'tym5x6n4vgx5l00',
    'ikdgbjinow9bws2',
    '5ior86rzq244fhn',
    '7c4l0xe4gz7ptdw',
    'emyone1h2qrfwe5',
    'sh19c99gmtx9cyx',
    '7lzz6l5bdy6if4j',
    '5ap8w4sj44fzdyo',
    '59lzofiqk5guwwo',
    '69vxv4apsi40z36',
    'x334hunfi7acbf0',
    '6013ntrv36qypp7',
    'u1e4qwr1wefpe0t',
    'jnca26dik818jht',
    '1y2wpj5p2zmrz82',
    'a6uolu6m8n3y2vc',
  ]

  const response = {
    deleted: [],
    skipped: [],
    missing: [],
  }

  try {
    $app.runInTransaction((txApp) => {
      for (let i = 0; i < GHOST_IDS.length; i++) {
        const id = GHOST_IDS[i]
        let rec = null
        try {
          rec = txApp.findRecordById('product_variations', id)
        } catch (_) {
          response.missing.push(id)
          continue
        }
        // Só apaga se o registro ainda é a variação fantasma esperada.
        const qty = rec.getInt('quantity') || 0
        const bc = String(rec.getString('codigo_barras') || '')
        if (qty !== 0 || bc !== '') {
          response.skipped.push({
            id: id,
            reason:
              'registro não confere com o perfil fantasma (quantity/codigo_barras) — PRESERVADO',
          })
          continue
        }
        txApp.delete(rec)
        response.deleted.push(id)
      }
    })
    console.log(
      'ghost_variations_cleanup_oneshot:',
      response.deleted.length,
      'apagadas,',
      response.skipped.length,
      'preservadas,',
      response.missing.length,
      'inexistentes',
    )
    console.log('ghost_variations_cleanup_oneshot deleted:', response.deleted.join(','))
    if (response.skipped.length > 0) {
      console.log('ghost_variations_cleanup_oneshot skipped:', JSON.stringify(response.skipped))
    }
  } catch (err) {
    console.log('ghost_variations_cleanup_oneshot erro:', err.message || String(err))
  }
})
