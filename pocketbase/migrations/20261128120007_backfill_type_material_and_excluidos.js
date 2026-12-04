/// <reference path="../../pb_data/types.d.ts" />
/**
 * 20261128120007 — Frente 1 + Frente 3 (exclusão segura):
 * 1. Cria a coleção "excluidos": arquivo morto de produtos excluídos, com TODOS
 *    os dados do produto em JSON + fotos (URLs) + vínculos de categoria.
 * 2. Backfill idempotente: recalcula type/material de todos os produtos a partir
 *    de product_category_links — PRIMEIRA categoria de cada grupo (pela ordem de
 *    criação dos vínculos = ordem de seleção). Grupo 'tipo' → campo type;
 *    grupo 'metal' → campo material. Categoria com grupo vazio NÃO deriva nada.
 *    is_principal continua marcando apenas a primeira geral (não é usado aqui).
 */
migrate(
  (app) => {
    // ===== 1. Coleção "excluidos" (idempotente) =====
    let excluidos = null
    try {
      excluidos = app.findCollectionByNameOrId('excluidos')
    } catch (e) {
      excluidos = null
    }
    if (!excluidos) {
      const collection = new Collection({
        type: 'base',
        name: 'excluidos',
        fields: [
          { name: 'product_id', type: 'text' },
          { name: 'code', type: 'text' },
          { name: 'nome', type: 'text' },
          { name: 'dados', type: 'json' },
          { name: 'fotos', type: 'json' },
          { name: 'categorias', type: 'json' },
          { name: 'excluido_por', type: 'text' },
        ],
      })
      app.save(collection)
    }

    // ===== 2. Backfill type/material pela primeira categoria de cada grupo =====
    function keyOf(text) {
      return String(text || '')
        .split('')
        .map(function (ch) {
          return ch
        })
        .join('')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '')
    }

    // Mapas nome-normalizado -> id das relações product_types / product_materials
    const typeIdByName = {}
    const types = app.findRecordsByFilter('product_types', '', '', 0, 0)
    for (const t of types) {
      typeIdByName[keyOf(t.getString('name'))] = t.getString('id')
    }
    const materialIdByName = {}
    const materials = app.findRecordsByFilter('product_materials', '', '', 0, 0)
    for (const m of materials) {
      materialIdByName[keyOf(m.getString('name'))] = m.getString('id')
    }

    // Mapa categoria -> grupo (grupo vazio = sem grupo, não deriva)
    const groupByCat = {}
    const cats = app.findRecordsByFilter('product_categories', '', '', 0, 0)
    for (const c of cats) {
      groupByCat[c.getString('id')] = String(c.getString('group') || '')
        .trim()
        .toLowerCase()
    }

    const products = app.findRecordsByFilter('products', '', '', 0, 0)
    for (const p of products) {
      const links = app.findRecordsByFilter(
        'product_category_links',
        'product = "' + p.getString('id') + '"',
        'created',
        0,
        0,
      )
      let typeName = ''
      let metalName = ''
      for (const l of links) {
        const catId = l.getString('category')
        const grupo = groupByCat[catId] || ''
        const cat = null
        let catName = ''
        try {
          const catRec = app.findRecordById('product_categories', catId)
          catName = catRec ? catRec.getString('name') : ''
        } catch (e) {
          catName = ''
        }
        if (grupo === 'tipo' && !typeName && catName) {
          typeName = catName
        } else if (grupo === 'metal' && !metalName && catName) {
          metalName = catName
        }
      }
      const newType = typeName ? typeIdByName[keyOf(typeName)] || '' : ''
      const newMaterial = metalName ? materialIdByName[keyOf(metalName)] || '' : ''
      const curType = p.getString('type')
      const curMaterial = p.getString('material')
      if (newType !== curType || newMaterial !== curMaterial) {
        p.set('type', newType)
        p.set('material', newMaterial)
        app.save(p)
      }
    }
  },
  (app) => {
    // Rollback: apenas marca type/material como estava — não há como restaurar
    // com segurança; operação é no-op (backfill é determinístico).
    return
  },
)
