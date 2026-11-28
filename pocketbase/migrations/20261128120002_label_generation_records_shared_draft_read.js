migrate(
  (app) => {
    // Rascunho de etiquetas: leitura compartilhada (v0.0.308).
    //
    // A página de geração de etiquetas passou a carregar o rascunho só por
    // botão, e outro usuário pode ASSUMIR o rascunho existente (as alterações
    // dele são regravadas com owner = ele mesmo; o rascunho original permanece).
    // Para isso, qualquer usuário autenticado precisa LISTAR/VER os registros
    // de rascunho (kind='draft') dos demais. Gravação continua restrita:
    // create exige owner = auth; update/delete continuam owner-ou-admin, então
    // ninguém altera nem apaga o rascunho do operador original.
    const col = app.findCollectionByNameOrId('label_generation_records')
    col.listRule = '@request.auth.id != ""'
    col.viewRule = '@request.auth.id != ""'
    app.save(col)
  },
  (app) => {
    // Reverte para o modelo anterior: só o dono (ou admin) enxerga o registro.
    const ownerOrAdmin =
      '@request.auth.id != "" && (owner = @request.auth.id || @request.auth.role = "admin" || @request.auth.role = "superadmin")'
    const col = app.findCollectionByNameOrId('label_generation_records')
    col.listRule = ownerOrAdmin
    col.viewRule = ownerOrAdmin
    app.save(col)
  },
)
