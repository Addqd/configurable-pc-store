import i18n from './index'
import {
  translateCharacteristicCategoricalValue,
  translateCharacteristicLabel,
  translateCharacteristicUnits,
} from './characteristics'

/** Localize catalogue reference labels at render time only.
 * Never mutate product.category, product.specs, cart snapshots, or saved builds, and
 * never rewrite source-owned text: product names, descriptions, review bodies, store
 * replies, usernames and build names are displayed exactly as they are stored.
 *
 * What this function localizes is the structured catalogue vocabulary: category and
 * product-type names, builder slot names, characteristic labels, units and the
 * recognized categorical characteristic values (`./characteristics` owns that
 * dictionary for every consumer). An unknown value is returned unchanged, never
 * replaced with an invented translation.
 */
const catalogNames: Record<string, string> = {
  'Готовые сборки': 'Prebuilt PCs', 'Видеокарты': 'Graphics cards',
  'Процессоры': 'Processors', 'Материнские платы': 'Motherboards',
  'Оперативная память': 'Memory', 'Накопители': 'Storage',
  'Блоки питания': 'Power supplies', 'Корпуса': 'Cases',
  'Охлаждение': 'Cooling', 'Периферия': 'Peripherals',
  'Мониторы': 'Monitors', 'Аксессуары': 'Accessories',
  // `hdd` is a separate category in the seeded catalog; without an entry its
  // name stayed Russian next to the localized characteristics of the card.
  'Жёсткие диски': 'Hard drives',
  'Сетевое оборудование': 'Networking', 'Софт и сервисы': 'Software & services',
  'Игровые ПК': 'Gaming PCs', 'Рабочие станции': 'Workstations',
  'Мини-ПК': 'Mini PCs', 'Игровая': 'Gaming',
  'Процессор': 'Processor', 'Материнская плата': 'Motherboard',
  'Видеокарта': 'Graphics card', 'Накопитель': 'Storage',
  'Блок питания': 'Power supply', 'Корпус': 'Case',
  'Производитель': 'Manufacturer',
  'Разработчик графического процессора': 'GPU chip manufacturer',
  'Тип видеопамяти': 'Video memory type', 'Разрядность шины памяти': 'Memory bus width',
  'Частота (согласно демо-данным)': 'Frequency (demo data)',
  'Технология масштабирования': 'Upscaling technology',
  'Сокет CPU и платы': 'CPU/motherboard socket',
  'Совместимость охлаждения': 'Cooler compatibility',
  'Форм-фактор корпуса и платы': 'Case/motherboard form factor',
  'Габариты видеокарты': 'GPU dimensions',
  'В каталоге нет данных о сокете': 'Socket data is unavailable',
  'В каталоге нет данных о типе памяти': 'Memory type data is unavailable',
  'Не указан форм-фактор': 'Form factor is unavailable',
  'Точный список сокетов кулера неизвестен': 'Supported cooler sockets are unknown',
  'Нет сопоставимых данных о длине GPU и допустимой длине в корпусе': 'Comparable GPU and case clearance data is unavailable',
  'Недостаточно данных о потреблении CPU/GPU или мощности БП': 'Insufficient CPU/GPU draw or PSU wattage data',
  'Нужен список поддерживаемых форм-факторов корпуса': 'Case-supported form factors must be confirmed',
}
export function catalogDisplay(value: string, language = i18n.resolvedLanguage): string {
  if (language !== 'en') return value
  // Labels, categorical values and units come from the shared characteristic
  // dictionary, so the storefront never keeps a second, drifting copy of them.
  let out = translateCharacteristicLabel(translateCharacteristicCategoricalValue(value), language)
  out = catalogNames[out] ?? out
  return translateCharacteristicUnits(out, language)
}
