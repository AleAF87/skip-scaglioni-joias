/**
 * Coleções return_sessions + return_event_log (v0.0.414).
 *
 * return_sessions — sessão de devolução em andamento, COMPARTILHADA entre
 * usuários (não é por usuário): revendedora, posições das peças (json), quem
 * abriu/atualizou e marcação de reabertura. Uma sessão 'open' por revendedora.
 *
 * return_event_log — histórico auditável: cada alteração de peça vira um
 * evento com ação, autor e timestamp DO SERVIDOR (created), em ordem
 * cronológica; eventos após reabertura ficam marcados (after_reopen).
 */
migrate(
  (app) => {
    const sessions = new Collection({
      name: 'return_sessions',
      type: 'base',
      listRule:
        "@request.auth.id != '' && (@request.auth.role = 'admin' || @request.auth.role = 'superadmin' || @request.auth.role = 'operator')",
      viewRule:
        "@request.auth.id != '' && (@request.auth.role = 'admin' || @request.auth.role = 'superadmin' || @request.auth.role = 'operator')",
      createRule: null,
      updateRule: null,
      deleteRule: null,
      fields: [
        {
          name: 'reseller',
          type: 'relation',
          required: true,
          collectionId: app.findCollectionByNameOrId('resellers').id,
          cascadeDelete: true,
          maxSelect: 1,
        },
        {
          name: 'status',
          type: 'select',
          required: true,
          values: ['open', 'finalized'],
          maxSelect: 1,
        },
        { name: 'pieces', type: 'json' },
        {
          name: 'delivery_ref',
          type: 'relation',
          required: false,
          collectionId: app.findCollectionByNameOrId('reseller_deliveries').id,
          maxSelect: 1,
        },
        { name: 'delivery_code', type: 'text' },
        {
          name: 'return_ref',
          type: 'relation',
          required: false,
          collectionId: app.findCollectionByNameOrId('reseller_returns').id,
          maxSelect: 1,
        },
        {
          name: 'opened_by',
          type: 'relation',
          required: false,
          collectionId: '_pb_users_auth_',
          cascadeDelete: true,
          maxSelect: 1,
        },
        {
          name: 'updated_by',
          type: 'relation',
          required: false,
          collectionId: '_pb_users_auth_',
          maxSelect: 1,
        },
        { name: 'opened_by_name', type: 'text' },
        { name: 'updated_by_name', type: 'text' },
        { name: 'reopened', type: 'bool' },
        { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
        { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
      ],
    })
    app.save(sessions)

    const eventLog = new Collection({
      name: 'return_event_log',
      type: 'base',
      listRule:
        "@request.auth.id != '' && (@request.auth.role = 'admin' || @request.auth.role = 'superadmin' || @request.auth.role = 'operator')",
      viewRule:
        "@request.auth.id != '' && (@request.auth.role = 'admin' || @request.auth.role = 'superadmin' || @request.auth.role = 'operator')",
      createRule: null,
      updateRule: null,
      deleteRule: null,
      fields: [
        {
          name: 'session',
          type: 'relation',
          required: true,
          collectionId: app.findCollectionByNameOrId('return_sessions').id,
          cascadeDelete: true,
          maxSelect: 1,
        },
        {
          name: 'reseller',
          type: 'relation',
          required: false,
          collectionId: app.findCollectionByNameOrId('resellers').id,
          maxSelect: 1,
        },
        { name: 'action', type: 'text', required: true },
        { name: 'product_id', type: 'text' },
        { name: 'product_code', type: 'text' },
        { name: 'product_name', type: 'text' },
        { name: 'from_bucket', type: 'text' },
        { name: 'to_bucket', type: 'text' },
        {
          name: 'actor',
          type: 'relation',
          required: false,
          collectionId: '_pb_users_auth_',
          maxSelect: 1,
        },
        { name: 'actor_name', type: 'text' },
        { name: 'detail', type: 'text' },
        { name: 'after_reopen', type: 'bool' },
        { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
      ],
    })
    app.save(eventLog)
  },
  (app) => {
    const log = app.findCollectionByNameOrId('return_event_log')
    app.delete(log)
    const sessions = app.findCollectionByNameOrId('return_sessions')
    app.delete(sessions)
  },
)
