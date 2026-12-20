import type { DemoBuild, DemoProduct } from './types'

/**
 * Demonstrational content of the Phase-1 mock adapter.
 *
 * Nothing here is a catalog fact: the product names are fictional and carry an
 * explicit "Demo" prefix, the prices are illustrative RUB amounts, and the
 * components render them behind a demo badge. No mock item has a product URL, so
 * no link into `/products/:slug` can be fabricated for it.
 */

export const DEMO_PRODUCTS: readonly DemoProduct[] = [
  {
    id: 'demo-cpu-x8',
    name: 'Demo CPU X8-7800X3D',
    categoryKey: 'ai_chat.categories.cpu',
    specs: ['8C/16T', '96 MB'],
    priceRub: 34990,
  },
  {
    id: 'demo-gpu-rtxd',
    name: 'Demo GPU RTX-D 4070 Super',
    categoryKey: 'ai_chat.categories.gpu',
    specs: ['12 GB GDDR6X', 'DLSS 3'],
    priceRub: 74990,
  },
  {
    id: 'demo-ram-32',
    name: 'Demo RAM 32 GB DDR5-6000',
    categoryKey: 'ai_chat.categories.ram',
    specs: ['2 × 16 GB', 'CL30'],
    priceRub: 12490,
  },
]

export const DEMO_BUILD: DemoBuild = {
  id: 'demo-build-1440p',
  titleKey: 'ai_chat.build.title',
  slots: [
    { id: 'cpu', labelKey: 'ai_chat.build.slot.cpu', valueKey: 'ai_chat.build.value.selected', tone: 'default' },
    { id: 'gpu', labelKey: 'ai_chat.build.slot.gpu', valueKey: 'ai_chat.build.value.selectedFeminine', tone: 'default' },
    { id: 'compat', labelKey: 'ai_chat.build.slot.compatibility', valueKey: 'ai_chat.build.value.checked', tone: 'success' },
  ],
  items: [
    { id: 'demo-cpu-x8', roleKey: 'ai_chat.categories.cpu', name: 'Demo CPU X8-7800X3D', priceRub: 34990 },
    { id: 'demo-gpu-rtxd', roleKey: 'ai_chat.categories.gpu', name: 'Demo GPU RTX-D 4070 Super', priceRub: 74990 },
    { id: 'demo-mb-b650', roleKey: 'ai_chat.categories.motherboard', name: 'Demo MB B650-D', priceRub: 12990 },
    { id: 'demo-ram-32', roleKey: 'ai_chat.categories.ram', name: 'Demo RAM 32 GB DDR5-6000', priceRub: 12490 },
    { id: 'demo-psu-850', roleKey: 'ai_chat.categories.psu', name: 'Demo PSU 850 W Gold', priceRub: 8990 },
  ],
  totalRub: 144450,
}
