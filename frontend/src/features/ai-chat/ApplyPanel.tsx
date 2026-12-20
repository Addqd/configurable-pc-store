import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { applyTarget, type ApplyOutcome, type ApplyTarget } from './applyProposal'
import { useValidateProposal } from './useValidateProposal'
import type { Slot } from './types'

interface ApplyPanelProps {
  /** Built lazily from the current draft, so conflicts are checked at click time. */
  makeTarget: () => ApplyTarget
  /** Localization key of the primary button: «Применить конфигурацию» / «Применить изменения». */
  labelKey: string
}

export function ApplyPanel({ makeTarget, labelKey }: ApplyPanelProps) {
  const { t } = useTranslation()
  const validate = useValidateProposal()
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<ApplyOutcome | null>(null)
  const [pending, setPending] = useState<ApplyTarget | null>(null)

  const run = async (requireConfirmation: boolean) => {
    if (busy) return
    const target = makeTarget()
    setBusy(true)
    try {
      const result = await applyTarget(target, {
        validate: (request) => validate.mutateAsync(request),
        requireConfirmation,
      })
      if (result.status === 'needs_confirmation') {
        setPending(target)
        setOutcome(result)
      } else {
        setPending(null)
        setOutcome(result)
      }
    } catch {
      setPending(null)
      setOutcome({ status: 'failed', errorKey: 'ai_chat.apply.errors.validationUnavailable' })
    } finally {
      setBusy(false)
    }
  }

  const slotLabel = (slot: Slot) => t(`builder.components.${slot}`, { defaultValue: slot })

  return (
    <div className="pc-ai-apply">
      <button
        type="button"
        className="pc-ai-button"
        onClick={() => void run(true)}
        disabled={busy}
      >
        {busy ? t('ai_chat.apply.applying') : t(labelKey)}
      </button>

      {pending && outcome?.status === 'needs_confirmation' && (
        <div className="pc-ai-apply__confirm" role="alertdialog" aria-label={t('ai_chat.apply.confirmTitle')}>
          <p className="pc-ai-apply__confirm-title">{t('ai_chat.apply.confirmTitle')}</p>
          <ul className="pc-ai-apply__conflicts">
            {pending.conflicts.map((conflict) => (
              <li key={conflict.slot} className="pc-ai-apply__conflict">
                <span className="pc-ai-apply__conflict-slot">{slotLabel(conflict.slot)}</span>
                <span className="pc-ai-apply__conflict-old">
                  {conflict.oldProduct?.name ?? t('ai_chat.apply.emptySlot')}
                </span>
                <span aria-hidden="true">→</span>
                <span className="pc-ai-apply__conflict-new">
                  {conflict.operation === 'remove'
                    ? t('ai_chat.apply.removed')
                    : conflict.newProduct?.name ?? t('ai_chat.apply.newValue')}
                </span>
              </li>
            ))}
          </ul>
          <p className="pc-ai-apply__confirm-note">{t('ai_chat.apply.confirmNote')}</p>
          <div className="pc-ai-apply__confirm-actions">
            <button
              type="button"
              className="pc-ai-button pc-ai-button--ghost"
              onClick={() => {
                setPending(null)
                setOutcome(null)
              }}
              disabled={busy}
            >
              {t('ai_chat.apply.cancel')}
            </button>
            <button
              type="button"
              className="pc-ai-button"
              onClick={() => void run(false)}
              disabled={busy}
            >
              {busy ? t('ai_chat.apply.applying') : t(labelKey)}
            </button>
          </div>
        </div>
      )}

      {outcome?.status === 'applied' && (
        <p className="pc-ai-apply__note" data-tone="success" role="status">
          {t('ai_chat.apply.applied')}
        </p>
      )}
      {outcome?.status === 'stale' && (
        <p className="pc-ai-apply__note" data-tone="error" role="status">
          {t('ai_chat.apply.stale')}
        </p>
      )}
      {outcome?.status === 'invalid' && (
        <div className="pc-ai-apply__note" data-tone="error" role="status">
          <p>{t('ai_chat.apply.invalid')}</p>
          <ul className="pc-ai-apply__reasons">
            {outcome.reasons.map((reason) => (
              <li key={reason}>{t(`ai_chat.apply.reasons.${reasonKey(reason)}`, { defaultValue: reason })}</li>
            ))}
          </ul>
        </div>
      )}
      {outcome?.status === 'failed' && (
        <p className="pc-ai-apply__note" data-tone="error" role="status">
          {t(outcome.errorKey)}
        </p>
      )}
    </div>
  )
}

function reasonKey(reason: string): string {
  const code = reason.split(':')[0]
  switch (code) {
    case 'stale_baseline':
      return 'staleBaseline'
    case 'incompatible_configuration':
      return 'incompatible'
    case 'price_changed':
      return 'priceChanged'
    case 'unavailable_product':
      return 'unavailableProduct'
    case 'inactive_product':
      return 'inactiveProduct'
    case 'out_of_stock':
      return 'outOfStock'
    case 'slot_mismatch':
      return 'slotMismatch'
    case 'duplicate_slot':
      return 'duplicateSlot'
    default:
      return 'generic'
  }
}
