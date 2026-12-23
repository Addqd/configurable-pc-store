import { useTranslation } from 'react-i18next'
import { MarkdownContent } from './MarkdownContent'
import { pruneDuplicateTables } from './markdownTables'
import { BUILDER_SLOTS, type BuildProposalModel, type Slot } from './types'
import { useFormatPrice } from '../../utils/useFormatPrice'

interface AIBuildCardProps {
  proposal: BuildProposalModel
}

/**
 * The proposed configuration, always visibly expanded: all eight slots with
 * their real products and prices. Compatibility, response text, product cards
 * and the apply action are rendered by the message shell in the shared order.
 */
export function AIBuildCard({ proposal }: AIBuildCardProps) {
  const { t } = useTranslation()
  const formatPrice = useFormatPrice()
  const bySlot = new Map(proposal.items.map((item) => [item.slot, item]))
  const knownProductNames = proposal.items
    .map((item) => item.product?.name)
    .filter((name): name is string => Boolean(name))
  const reasonContent = pruneDuplicateTables(proposal.reason, knownProductNames)
  const slotLabel = (slot: Slot) => t(`ai_chat.slots.${slot}`, { defaultValue: slot })

  return (
    <article className="pc-ai-build" data-testid="ai-build-proposal">
      <header className="pc-ai-build__header">
        <h3 className="pc-ai-build__title">{proposal.title || t('ai_chat.build.title')}</h3>
        {reasonContent && (
          <MarkdownContent content={reasonContent} className="pc-ai-build__markdown" />
        )}
      </header>

      <ul className="pc-ai-build__items">
        {BUILDER_SLOTS.map((slot) => {
          const entry = bySlot.get(slot)
          const product = entry?.product ?? null
          const productId = entry?.productId ?? product?.productId ?? null
          const occupied = productId !== null
          return (
            <li key={slot} className="pc-ai-build__item" data-empty={occupied ? 'false' : 'true'}>
              <span className="pc-ai-build__item-slot">{slotLabel(slot)}</span>
              <span className="pc-ai-build__item-name" title={product?.name}>
                {product
                  ? product.name
                  : occupied
                    ? t('ai_chat.build.productUnavailable')
                    : t('ai_chat.build.slotEmpty')}
              </span>
              <span className="pc-ai-build__item-price">
                {product ? formatPrice(product.priceRub) : '—'}
              </span>
            </li>
          )
        })}
      </ul>

      <div className="pc-ai-build__total">
        <span>{t('ai_chat.build.total')}</span>
        <strong>{formatPrice(proposal.totalPriceRub)}</strong>
      </div>
    </article>
  )
}
