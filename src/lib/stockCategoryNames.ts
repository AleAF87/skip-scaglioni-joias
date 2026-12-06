import pb from '@/lib/pocketbase/client'
import { Product } from '@/types'

/**
 * Nomes de Tipo e Material de um produto para a tabela do /estoque (v0.0.354):
 * a fonte PRIMÁRIA são os links de categoria (product_category_links →
 * product_categories) — categorias do grupo "metal" alimentam a coluna
 * MATERIAL, todas as outras alimentam a coluna TIPO. Os campos legados
 * type/material do registro são apenas FALLBACK para produtos antigos sem
 * links (ex.: produto 1196). Válido para toda a listagem.
 */
export function resolveStockTypeMaterialNames(p: Product | null | undefined): {
  tipo: string
  material: string
} {
  if (!p) return { tipo: '', material: '' }

  // Links de categoria vindos do expand do PocketBase
  const links =
    p.expand?.['product_category_links(product)'] ||
    ((p as unknown as { expand?: Record<string, unknown> }).expand?.['product_category_links'] as
      | { category?: string; expand?: { category?: { name?: string; group?: string } } }[]
      | undefined)

  const tipoLinks: string[] = []
  const materialLinks: string[] = []
  for (const link of links || []) {
    const cat = link?.expand?.category
    if (!cat?.name) continue
    if (cat.group === 'metal') materialLinks.push(cat.name)
    else tipoLinks.push(cat.name)
  }

  return {
    tipo: tipoLinks[0] || p.expand?.type?.name || '',
    material: materialLinks.join(', ') || p.expand?.material?.name || '',
  }
}

/**
 * Busca os nomes de Tipo/Material no backend para um produto que chega SEM
 * expand de categorias (ex.: produto do resolve-barcode na maleta).
 * Usa o MESMO critério da página /estoque: links do grupo "metal" são
 * Material, os demais são Tipo; fallback legado nos campos type/material.
 */
export async function fetchStockTypeMaterialNames(
  productId: string,
): Promise<{ tipo: string; material: string }> {
  try {
    const links = await pb.collection('product_category_links').getFullList({
      filter: `product = '${productId.replace(/'/g, "\\'")}'`,
      expand: 'category',
    })
    const tipoLinks: string[] = []
    const materialLinks: string[] = []
    for (const link of links || []) {
      const cat = link.expand?.category as { name?: string; group?: string } | undefined
      if (!cat?.name) continue
      if (cat.group === 'metal') materialLinks.push(cat.name)
      else tipoLinks.push(cat.name)
    }
    if (tipoLinks.length === 0 && materialLinks.length === 0) {
      // Fallback legado: precisa do registro do produto (campos type/material)
      const prod = await pb.collection('products').getOne<Product>(productId, {
        expand: 'type,material',
      })
      return { tipo: prod.expand?.type?.name || '', material: prod.expand?.material?.name || '' }
    }
    return { tipo: tipoLinks[0] || '', material: materialLinks.join(', ') }
  } catch {
    return { tipo: '', material: '' }
  }
}
