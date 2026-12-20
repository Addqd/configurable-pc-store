import type { DemoBuild, DemoProduct } from './types'

/**
 * Demonstrational content of the Phase-1 mock adapter.
 *
 * Nothing here is a catalog fact: the product names are fictional and carry an
 * explicit "Demo" prefix, the prices are illustrative RUB amounts. No mock item has
 * a product URL, so no link into `/products/:slug` can be fabricated for it.
 */

/** Which demonstration answer a prompt produces. */
export type DemoScenario = 'gaming-build' | 'cpu-gpu-comparison' | 'quiet-workstation'

const COMPARISON_MARKERS = [
  'важнее',
  'или видеокарт',
  'или процессор',
  'сравн',
  'matters more',
  'more important',
  'cpu or gpu',
  'gpu or cpu',
  'compare',
  'versus',
]
const WORKSTATION_MARKERS = ['тих', 'quiet', 'работ', 'work', 'офис', 'office', 'silent']
const GAMING_MARKERS = ['игров', 'gaming', '1440', '4k', '1080', 'пк', 'pc', 'сборк', 'build']

/**
 * Deterministic mapping from a prompt to one of the three demonstration answers.
 *
 * It is a fixed keyword rule, not a classifier: the same prompt always produces the
 * same scenario, and the comparison check runs first so "процессор или видеокарта"
 * never falls through to the build answer.
 */
export function selectDemoScenario(prompt: string): DemoScenario {
  const text = prompt.toLowerCase()
  const includesAny = (markers: readonly string[]) => markers.some((marker) => text.includes(marker))
  if (includesAny(COMPARISON_MARKERS)) return 'cpu-gpu-comparison'
  if (includesAny(WORKSTATION_MARKERS)) return 'quiet-workstation'
  if (includesAny(GAMING_MARKERS)) return 'gaming-build'
  return 'gaming-build'
}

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

/** Two positions that illustrate the comparison answer — never a validated build. */
export const DEMO_COMPARISON_PRODUCTS: readonly DemoProduct[] = [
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
]

export const DEMO_WORKSTATION_PRODUCTS: readonly DemoProduct[] = [
  {
    id: 'demo-cpu-x16',
    name: 'Demo CPU X16-7950',
    categoryKey: 'ai_chat.categories.cpu',
    specs: ['16C/32T', '170 W'],
    priceRub: 44990,
  },
  {
    id: 'demo-ram-64',
    name: 'Demo RAM 64 GB DDR5-5600',
    categoryKey: 'ai_chat.categories.ram',
    specs: ['2 × 32 GB', 'CL36'],
    priceRub: 21990,
  },
  {
    id: 'demo-ssd-2tb',
    name: 'Demo SSD 2 TB NVMe Gen4',
    categoryKey: 'ai_chat.categories.ssd',
    specs: ['7000 MB/s', 'TLC'],
    priceRub: 12990,
  },
]

export const DEMO_WORKSTATION_BUILD: DemoBuild = {
  id: 'demo-build-workstation',
  titleKey: 'ai_chat.build.titleWorkstation',
  slots: [
    { id: 'cpu', labelKey: 'ai_chat.build.slot.cpu', valueKey: 'ai_chat.build.value.selected', tone: 'default' },
    { id: 'memory', labelKey: 'ai_chat.categories.ram', valueKey: 'ai_chat.build.value.selectedFeminine', tone: 'default' },
    { id: 'compat', labelKey: 'ai_chat.build.slot.compatibility', valueKey: 'ai_chat.build.value.checked', tone: 'success' },
  ],
  items: [
    { id: 'demo-cpu-x16', roleKey: 'ai_chat.categories.cpu', name: 'Demo CPU X16-7950', priceRub: 44990 },
    { id: 'demo-cooler-dual', roleKey: 'ai_chat.categories.cooler', name: 'Demo Cooler Dual-Tower 2×140', priceRub: 6490 },
    { id: 'demo-ram-64', roleKey: 'ai_chat.categories.ram', name: 'Demo RAM 64 GB DDR5-5600', priceRub: 21990 },
    { id: 'demo-ssd-2tb', roleKey: 'ai_chat.categories.ssd', name: 'Demo SSD 2 TB NVMe Gen4', priceRub: 12990 },
    { id: 'demo-psu-550', roleKey: 'ai_chat.categories.psu', name: 'Demo PSU 550 W Gold', priceRub: 7490 },
  ],
  totalRub: 93950,
}

/**
 * Demonstration answers per scenario and language. They are mock content produced by
 * the mock agent (not UI chrome), and every one of them describes itself as an
 * example rather than a verified result.
 */
export const DEMO_ANSWER_TEXT: Readonly<Record<DemoScenario, Readonly<Record<string, string>>>> = {
  'gaming-build': {
    ru: 'Подобрала комплектующие в рамках бюджета, проверила совместимость и оценила возможные компромиссы. Перед применением потребуется подтвердить выбранные позиции.',
    en: 'Selected components within the budget, checked compatibility and weighed the trade-offs. Applying the suggestion requires confirming the chosen parts.',
  },
  'cpu-gpu-comparison': {
    ru: 'Это демонстрационное сравнение, а не подбор сборки. В играх на 1440p видеокарта обычно сильнее влияет на среднюю частоту кадров, а процессор — на минимальный FPS и ровность фреймтайма. Готовая конфигурация здесь не подбиралась.',
    en: 'This is a demonstration comparison, not a build. At 1440p in games the graphics card usually drives the average frame rate, while the processor matters for the 1% low and frame-time consistency. No configuration was selected here.',
  },
  'quiet-workstation': {
    ru: 'Демонстрационный пример тихой рабочей сборки: акцент на низкий уровень шума, большой объём памяти и запас по энергопотреблению. Готовая игровая сборка здесь не предлагается.',
    en: 'A demonstration example of a quiet workstation build: it focuses on low noise, a large amount of memory and power headroom. No gaming configuration is proposed here.',
  },
}
