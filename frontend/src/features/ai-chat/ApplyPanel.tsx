import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate } from 'react-router'
import { ConfirmDialog } from './AIChatDialogs'
import { useAIChatStore } from './aiChatStore'
import { applyTarget, targetHasChanges, type ApplyOutcome, type ApplyTarget } from './applyProposal'
import { useValidateProposal } from './useValidateProposal'
import type { Slot } from './types'

/** Configurator route shown after a successful application. */
export const BUILDER_ROUTE = '/builder'

interface ApplyPanelProps {
  /** Built lazily from the current draft, so conflicts are checked at click time. */
  makeTarget: () => ApplyTarget
  /** Localization key of the primary button: «Применить конфигурацию» / «Применить изменения». */
  labelKey: string
}

export function ApplyPanel({ makeTarget, labelKey }: ApplyPanelProps) {
  const { t } = useTranslation()
  const validate = useValidateProposal()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const closeChat = useAIChatStore((state) => state.close)
  const markProposalApplied = useAIChatStore((state) => state.markProposalApplied)
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<ApplyOutcome | null>(null)
  const [pending, setPending] = useState<ApplyTarget | null>(null)
  /** Synchronous guard: rapid repeated clicks can never start two applications. */
  const busyRef = useRef(false)

  const run = async (requireConfirmation: boolean, frozen?: ApplyTarget | null) => {
    if (busyRef.current) return
    const target = frozen ?? makeTarget()
    // A proposal/changeset that changes nothing is never applied and never navigates.
    if (
      !frozen &&
      !target.stale &&
      !target.unauthorized &&
      !target.malformed &&
      !targetHasChanges(target)
    ) {
      setPending(null)
      setOutcome({ status: 'unchanged' })
      return
    }
    if (!requireConfirmation) setPending(null)
    busyRef.current = true
    setBusy(true)
    try {
      const result = await applyTarget(target, {
        validate: (request) => validate.mutateAsync(request),
        requireConfirmation,
      })
      if (result.status === 'needs_confirmation') {
        // Freeze the exact validated target and difference shown to the user.
        setPending(result.target)
        setOutcome(result)
        return
      }
      setPending(null)
      setOutcome(result)
      if (result.status === 'applied') {
        // Only a real, backend-validated application closes the chat and reveals
        // the updated configuration in the configurator. Already being on the
        // configurator needs no navigation (and no duplicate history entry).
        markProposalApplied(target.proposalId)
        closeChat()
        if (pathname !== BUILDER_ROUTE) navigate(BUILDER_ROUTE)
      }
    } catch {
      setPending(null)
      setOutcome({
        status: 'failed',
        errorKind: 'validation_service',
        errorKey: 'ai_chat.apply.errors.validationService',
      })
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const slotLabel = (slot: Slot) => t(`ai_chat.slots.${slot}`, { defaultValue: slot })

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

      <ConfirmDialog
        open={Boolean(pending && outcome?.status === 'needs_confirmation')}
        title={t('ai_chat.apply.confirmTitle')}
        description={t('ai_chat.apply.confirmNote')}
        cancelLabel={t('ai_chat.apply.cancel')}
        confirmLabel={busy ? t('ai_chat.apply.applying') : t(labelKey)}
        tone="primary"
        busy={busy}
        wide
        onCancel={() => {
          setPending(null)
          setOutcome(null)
        }}
        onConfirm={() => void run(false, pending)}
      >
        {pending && (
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
                    : conflict.newProduct?.name ?? t('ai_chat.build.productUnavailable')}
                </span>
              </li>
            ))}
          </ul>
        )}
      </ConfirmDialog>

      {outcome?.status === 'applied' && (
        <p className="pc-ai-apply__note" data-tone="success" role="status">
          {t('ai_chat.apply.applied')}
        </p>
      )}
      {outcome?.status === 'unchanged' && (
        <p className="pc-ai-apply__note" data-tone="muted" role="status">
          {t('ai_chat.apply.noChanges')}
        </p>
      )}
      {outcome?.status === 'stale' && (
        <p className="pc-ai-apply__note" data-tone="error" role="status">
          {t('ai_chat.apply.stale')}
        </p>
      )}
      {outcome?.status === 'invalid' && (
        <div className="pc-ai-apply__note" data-tone="error" role="status">
          <p>{t(`ai_chat.apply.codes.${outcome.code}`, { defaultValue: t('ai_chat.apply.invalid') })}</p>
          {outcome.reasons.length > 0 && (
            <ul className="pc-ai-apply__reasons">
              {outcome.reasons.map((reason) => (
                <li key={reason}>
                  {t(`ai_chat.apply.reasons.${reasonKey(reason)}`, {
                    defaultValue: t(`ai_chat.apply.codes.${outcome.code}`, {
                      defaultValue: t('ai_chat.apply.invalid'),
                    }),
                  })}
                </li>
              ))}
            </ul>
          )}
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
    case 'changed_draft':
      return 'changedDraft'
    case 'no_changes':
      return 'noChanges'
    case 'incompatible_configuration':
      return 'incompatible'
    case 'price_changed':
      return 'priceChanged'
    case 'budget_exceeded':
      return 'budgetExceeded'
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
    case 'duplicate_product':
      return 'duplicateProduct'
    case 'unauthorized_operation':
    case 'unauthorized_removal':
      return 'unauthorized'
    case 'unexpected_slot':
      return 'unexpectedSlot'
    case 'empty_selection':
      return 'emptySelection'
    default:
      return 'generic'
  }
}
