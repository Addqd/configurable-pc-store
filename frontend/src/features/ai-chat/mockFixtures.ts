import type {
  BuildProposalModel,
  CompatibilityReportModel,
  ProductCardModel,
} from './types'

/**
 * Test-only fixtures of the deterministic mock adapter.
 *
 * These values are NEVER used by the production chat transport: the production
 * adapter is `aguiAdapter`, which reads real backend results. The mock adapter
 * exists solely to exercise UI states in unit tests without paid model calls.
 */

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

export function selectDemoScenario(prompt: string): DemoScenario {
  const text = prompt.toLowerCase()
  const includesAny = (markers: readonly string[]) => markers.some((marker) => text.includes(marker))
  if (includesAny(COMPARISON_MARKERS)) return 'cpu-gpu-comparison'
  if (includesAny(WORKSTATION_MARKERS)) return 'quiet-workstation'
  if (includesAny(GAMING_MARKERS)) return 'gaming-build'
  return 'gaming-build'
}

function product(overrides: Partial<ProductCardModel> & Pick<ProductCardModel, 'productId' | 'slug' | 'name' | 'categorySlug' | 'priceRub'>): ProductCardModel {
  return {
    categoryName: 'Категория',
    productTypeName: null,
    manufacturerName: 'TestBrand',
    imageUrl: `/media/${overrides.slug}.jpg`,
    shortSpecs: ['8 GB', 'Test spec'],
    isActive: true,
    availability: 'in_stock',
    stockQuantity: 5,
    productUrl: `/products/${overrides.slug}`,
    ...overrides,
  }
}

export const DEMO_PRODUCTS: readonly ProductCardModel[] = [
  product({
    productId: 9001,
    slug: 'test-cpu-x8',
    name: 'Test CPU X8-7800X3D',
    categorySlug: 'cpu',
    categoryName: 'Процессор',
    priceRub: 34990,
    shortSpecs: ['8 ядер', 'AM5'],
  }),
  product({
    productId: 9002,
    slug: 'test-gpu-4070',
    name: 'Test GPU RTX-D 4070 Super',
    categorySlug: 'gpu',
    categoryName: 'Видеокарта',
    priceRub: 74990,
    shortSpecs: ['12 ГБ GDDR6X'],
  }),
  product({
    productId: 9003,
    slug: 'test-ram-32',
    name: 'Test RAM 32 GB DDR5-6000',
    categorySlug: 'ram',
    categoryName: 'Оперативная память',
    priceRub: 12490,
    shortSpecs: ['2 × 16 ГБ', 'DDR5'],
  }),
]

export const DEMO_COMPARISON_PRODUCTS: readonly ProductCardModel[] = DEMO_PRODUCTS.slice(0, 2)

export const DEMO_WORKSTATION_PRODUCTS: readonly ProductCardModel[] = [
  product({
    productId: 9010,
    slug: 'test-cpu-x16',
    name: 'Test CPU X16-7950',
    categorySlug: 'cpu',
    categoryName: 'Процессор',
    priceRub: 44990,
    shortSpecs: ['16 ядер', '170 W'],
  }),
  product({
    productId: 9011,
    slug: 'test-ram-64',
    name: 'Test RAM 64 GB DDR5-5600',
    categorySlug: 'ram',
    categoryName: 'Оперативная память',
    priceRub: 21990,
    shortSpecs: ['2 × 32 ГБ', 'DDR5'],
  }),
  product({
    productId: 9012,
    slug: 'test-ssd-2tb',
    name: 'Test SSD 2 TB NVMe Gen4',
    categorySlug: 'storage',
    categoryName: 'Накопитель',
    priceRub: 12990,
    shortSpecs: ['2 ТБ', 'NVMe'],
  }),
]

const COMPATIBLE_REPORT: CompatibilityReportModel = {
  overallStatus: 'compatible',
  items: [],
  checkedProductIds: [9001, 9002, 9003],
  source: 'backend',
}

const EMPTY_SIGNATURE = 'cpu:-|mobo:-|gpu:-|ram:-|storage:-|psu:-|case:-|cooling:-'

export const DEMO_BUILD: BuildProposalModel = {
  proposalId: 'test-proposal-1440p',
  title: 'Предложенная конфигурация',
  reason: 'Подбор по требованиям на основе реальных позиций каталога.',
  items: [
    { slot: 'cpu', productId: 9001, product: DEMO_PRODUCTS[0] },
    { slot: 'mobo', productId: null, product: null },
    { slot: 'gpu', productId: 9002, product: DEMO_PRODUCTS[1] },
    { slot: 'ram', productId: 9003, product: DEMO_PRODUCTS[2] },
    { slot: 'storage', productId: null, product: null },
    { slot: 'psu', productId: null, product: null },
    { slot: 'case', productId: null, product: null },
    { slot: 'cooling', productId: null, product: null },
  ],
  missingSlots: ['mobo', 'storage', 'psu', 'case', 'cooling'],
  totalPriceRub: 122470,
  compatibility: COMPATIBLE_REPORT,
  baselineSignature: EMPTY_SIGNATURE,
  applyMode: 'fill_empty',
  editingBuildId: null,
}

export const DEMO_WORKSTATION_BUILD: BuildProposalModel = {
  proposalId: 'test-proposal-workstation',
  title: 'Предложенная конфигурация',
  reason: 'Тихая рабочая конфигурация на основе каталога.',
  items: [
    { slot: 'cpu', productId: 9010, product: DEMO_WORKSTATION_PRODUCTS[0] },
    { slot: 'mobo', productId: null, product: null },
    { slot: 'gpu', productId: null, product: null },
    { slot: 'ram', productId: 9011, product: DEMO_WORKSTATION_PRODUCTS[1] },
    { slot: 'storage', productId: 9012, product: DEMO_WORKSTATION_PRODUCTS[2] },
    { slot: 'psu', productId: null, product: null },
    { slot: 'case', productId: null, product: null },
    { slot: 'cooling', productId: null, product: null },
  ],
  missingSlots: ['mobo', 'gpu', 'psu', 'case', 'cooling'],
  totalPriceRub: 79970,
  compatibility: COMPATIBLE_REPORT,
  baselineSignature: EMPTY_SIGNATURE,
  applyMode: 'fill_empty',
  editingBuildId: null,
}

export const DEMO_ANSWER_TEXT: Readonly<Record<DemoScenario, Readonly<Record<string, string>>>> = {
  'gaming-build': {
    ru: 'Подобрала комплектующие в рамках бюджета и проверила совместимость. Перед применением потребуется подтвердить выбранные позиции.',
    en: 'Selected components within the budget and checked compatibility. Applying the suggestion requires confirming the chosen parts.',
  },
  'cpu-gpu-comparison': {
    ru: 'В играх на 1440p видеокарта обычно сильнее влияет на среднюю частоту кадров, а процессор — на минимальный FPS и ровность фреймтайма.',
    en: 'At 1440p in games the graphics card usually drives the average frame rate, while the processor matters for the 1% low and frame-time consistency.',
  },
  'quiet-workstation': {
    ru: 'Тихая рабочая сборка: акцент на большой объём памяти и запас по энергопотреблению.',
    en: 'A quiet workstation build: it focuses on a large amount of memory and power headroom.',
  },
}
