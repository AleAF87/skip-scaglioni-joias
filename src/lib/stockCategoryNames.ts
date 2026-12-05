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
