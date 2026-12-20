import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ApplyPanel } from './ApplyPanel'
import { CompatibilitySummary } from './CompatibilitySummary'
import { MarkdownContent } from './MarkdownContent'
import { targetFromProposal } from './applyProposal'
import { BUILDER_SLOTS, type BuildProposalModel, type Slot } from './types'
import { useFormatPrice } from '../../utils/useFormatPrice'

interface AIBuildCardProps {
  proposal: BuildProposalModel
  /** Streamed assistant explanation shown inside the card. */
  text?: string
  /** Nested agent activity block, rendered at the bottom of the card. */
  children?: ReactNode
}

/**
 * The proposed configuration, always visibly expanded: all eight slots with
 * their real products and prices, the exact backend verdict (or an explicit
 * "not checked" note), and a deterministic apply action requiring confirmation
 * before any populated slot is overwritten.
 */
export function AIBuildCard({ proposal, text, children }: AIBuildCardProps) {
  const { t } = useTranslation()
  const formatPrice = useFormatPrice()
  const bySlot = new Map(proposal.items.map((item) => [item.slot, item]))
  const hasAnyProduct = proposal.items.some(
    (item) => (item.productId ?? item.product?.productId ?? null) !== null,
  )
  const explanation = text?.trim() ?? ''
  const showExplanation = explanation.length > 0 && explanation !== proposal.reason.trim()

  const slotLabel = (slot: Slot) => t(`builder.components.${slot}`, { defaultValue: slot })

  return (
    <article className="pc-ai-build" data-testid="ai-build-proposal">
      <header className="pc-ai-build__header">
        <h3 className="pc-ai-build__title">{proposal.title || t('ai_chat.build.title')}</h3>
        {proposal.reason && <MarkdownContent content={proposal.reason} className="pc-ai-build__markdown" />}
        {showExplanation && <MarkdownContent content={explanation} className="pc-ai-build__markdown" />}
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

      {proposal.compatibility ? (
        <CompatibilitySummary report={proposal.compatibility} />
      ) : (
        <p className="pc-ai-compat__unchecked" data-status="unknown">
          {t('ai_chat.compat.unchecked')}
        </p>
      )}

      {hasAnyProduct && (
        <ApplyPanel
          makeTarget={() => targetFromProposal(proposal)}
          labelKey="ai_chat.apply.configuration"
        />
      )}

      {children}
    </article>
  )
}
