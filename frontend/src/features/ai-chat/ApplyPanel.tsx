import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate } from 'react-router'
import { ConfirmDialog } from './AIChatDialogs'
import { useAIChatStore } from './aiChatStore'
import {
  applyTarget,
  buildRestoreTarget,
  targetHasChanges,
  targetFromChangeSet,
  targetFromProposal,
  type AppliedAcknowledgement,
  type ApplyOutcome,
  type ApplyTarget,
} from './applyProposal'
import {
  changesetAuthorizedTarget,
  proposalAuthorizedTarget,
  useProposalApplicationState,
} from './proposalState'
import { useConfirmProposalApplied, useValidateProposal } from './useValidateProposal'
import type { BuildChangeSetModel, BuildProposalModel, Slot } from './types'
import { useFormatPrice } from '../../utils/useFormatPrice'

/** Configurator route shown after a successful application. */
export const BUILDER_ROUTE = '/builder'

type ApplyPanelProps =
  | {
      kind: 'proposal'
      proposal: BuildProposalModel
      labelKey: string
    }
  | {
      kind: 'changeset'
      changeset: BuildChangeSetModel
      labelKey: string
    }

export function ApplyPanel(props: ApplyPanelProps) {
  const { t } = useTranslation()
  const formatPrice = useFormatPrice()
  const validate = useValidateProposal()
  const confirmApplied = useConfirmProposalApplied()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const closeChat = useAIChatStore((state) => state.close)
  const markProposalApplied = useAIChatStore((state) => state.markProposalApplied)
  const setDraft = useAIChatStore((state) => state.setDraft)
  const openChat = useAIChatStore((state) => state.open)
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<ApplyOutcome | null>(null)
  const [pending, setPending] = useState<ApplyTarget | null>(null)
  const [pendingUpdatedTotal, setPendingUpdatedTotal] = useState<number | null>(null)
  const [expiredLocal, setExpiredLocal] = useState(false)
  /** Local changes stay applied; only the server confirmation is pending. */
  const [ackFailure, setAckFailure] = useState<
    Extract<AppliedAcknowledgement, { status: 'failed' }> | null
  >(null)
  const [ackBusy, setAckBusy] = useState(false)
  /** Synchronous guard: rapid repeated clicks can never start two applications. */
  const busyRef = useRef(false)

  const isProposal = props.kind === 'proposal'
  const proposal = isProposal ? props.proposal : null
  const changeset = !isProposal ? props.changeset : null
  const proposalId = proposal?.proposalId ?? changeset?.proposalId ?? ''
  const authorized = proposal
    ? proposalAuthorizedTarget(proposal)
    : changeset
      ? changesetAuthorizedTarget(changeset)
      : { authorizedSlots: [], intended: {}, operation: 'review' as const }
  const view = useProposalApplicationState(
    proposalId,
    authorized.authorizedSlots,
    authorized.intended,
    expiredLocal,
  )
  const labelKey = props.labelKey

  const finishApplied = () => {
    markProposalApplied(proposalId)
    closeChat()
    if (pathname !== BUILDER_ROUTE) navigate(BUILDER_ROUTE)
  }

  const applyResult = (result: ApplyOutcome) => {
    if (result.status === 'needs_confirmation') {
      // Freeze the exact validated target and difference shown to the user.
      setPending(result.target)
      setPendingUpdatedTotal(result.updatedTotalRub ?? null)
      setOutcome(result)
      return
    }
    setPending(null)
    setPendingUpdatedTotal(null)
    if (result.status === 'invalid' && result.code === 'proposal_expired') {
      setExpiredLocal(true)
    }
    setOutcome(result)
    if (result.status === 'applied') {
      // A successful local mutation is kept even when the server
      // acknowledgement failed; the failure is shown truthfully with a retry.
      const ack = result.acknowledgement
      setAckFailure(ack && ack.status === 'failed' ? ack : null)
      finishApplied()
    } else {
      setAckFailure(null)
    }
  }

  const retryAcknowledgement = async () => {
    if (!ackFailure || ackBusy) return
    setAckBusy(true)
    try {
      const response = await confirmApplied.mutateAsync({
        ...ackFailure.request,
        confirmationToken:
          ackFailure.confirmationToken ?? ackFailure.request.confirmationToken ?? null,
      })
      if (response.applied) {
        setAckFailure(null)
      } else {
        setAckFailure({
          status: 'failed',
          code: response.code ?? 'not_applied',
          priceChanged: response.priceChanged,
          updatedTotalRub: response.totalPriceRub,
          confirmationToken: response.confirmationToken,
          request: ackFailure.request,
        })
      }
    } catch (error) {
      const status = (error as { status?: unknown } | null)?.status
      setAckFailure({
        ...ackFailure,
        code:
          status === 401 || status === 403
            ? 'unauthorized'
            : typeof status === 'number' && status !== 0
              ? 'server_error'
              : 'network',
      })
    } finally {
      setAckBusy(false)
    }
  }

  const run = async (requireConfirmation: boolean, frozen?: ApplyTarget | null) => {
    if (busyRef.current) return
    const target = frozen ?? (proposal ? targetFromProposal(proposal) : targetFromChangeSet(changeset!))
    // A proposal/changeset that changes nothing is never applied and never navigates.
    if (
      !frozen &&
      !target.restore &&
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
    setAckFailure(null)
    busyRef.current = true
    setBusy(true)
    try {
      const result = await applyTarget(target, {
        validate: (request) => validate.mutateAsync(request),
        confirmApplied: (request) => confirmApplied.mutateAsync(request),
        requireConfirmation,
      })
      applyResult(result)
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

  /** Controlled restoration of a verified previously applied proposal. */
  const runRestore = async () => {
    if (busyRef.current) return
    const source = proposal
      ? {
          proposalId: proposal.proposalId,
          operation: proposal.operation,
          allowedSlots: proposal.allowedSlots,
          removalAllowed: proposal.removalAllowed,
          applyMode: proposal.applyMode,
          editingBuildId: proposal.editingBuildId,
        }
      : {
          proposalId: changeset!.proposalId,
          operation: changeset!.operation,
          allowedSlots: changeset!.allowedSlots,
          removalAllowed: changeset!.removalAllowed,
          applyMode: changeset!.applyMode,
          editingBuildId: null,
        }
    // Conflicting replacements require explicit confirmation; missing components
    // are restored within the originally authorized slots only.
    const target = buildRestoreTarget(view, source, true)
    if (!target && view.conflictSlots.length === 0) {
      setOutcome({ status: 'unchanged' })
      return
    }
    if (!target) {
      setOutcome({ status: 'unchanged' })
      return
    }
    busyRef.current = true
    setBusy(true)
    try {
      const result = await applyTarget(target, {
        validate: (request) => validate.mutateAsync(request),
        confirmApplied: (request) => confirmApplied.mutateAsync(request),
        requireConfirmation: true,
      })
      applyResult(result)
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

  const productName = (productId: number): string | null => {
    if (proposal) {
      for (const item of proposal.items) {
        if (item.product?.productId === productId) return item.product.name
      }
    }
    if (changeset) {
      for (const change of changeset.changes) {
        if (change.newProduct?.productId === productId) return change.newProduct.name
        if (change.oldProduct?.productId === productId) return change.oldProduct.name
      }
    }
    return null
  }

  const pendingProductNames =
    outcome?.status === 'needs_confirmation' ? outcome.productNames ?? {} : {}
  const targetProductName = (conflict: {
    slot: Slot
    newProduct: { productId: number; name: string } | null
  }): string => {
    if (conflict.newProduct?.name) return conflict.newProduct.name
    const targetId = pending?.slots[conflict.slot] ?? null
    if (targetId !== null) {
      const validated = pendingProductNames[targetId]
      if (validated) return validated
      const known = productName(targetId)
      if (known) return known
    }
    return t('ai_chat.build.productUnavailable')
  }

  const unavailableReasons =
    outcome?.status === 'invalid' && outcome.code === 'unavailable_product'
      ? outcome.reasons
          .map((reason) => {
            const match = /^unavailable_product:(\d+)/.exec(reason)
            if (!match) return null
            const id = Number(match[1])
            const name = productName(id)
            return name
              ? t('ai_chat.apply.unavailableNamed', { name })
              : t('ai_chat.apply.codes.unavailable_product')
          })
          .filter((value): value is string => Boolean(value))
      : []

  const restoreLabel =
    view.restorableSlots.length === 1
      ? t('ai_chat.apply.restoreOne')
      : t('ai_chat.apply.restoreMany')

  const isRestoring =
    view.status === 'applied_missing' || view.status === 'applied_conflicts'

  // Confirmation dialog description for a price change is shown as extra rows.
  const expectedBefore = pending?.expectedTotalRub ?? pending?.totalPriceRub ?? null
  const priceChangedInDialog =
    pendingUpdatedTotal !== null &&
    expectedBefore !== null &&
    pendingUpdatedTotal !== expectedBefore

  return (
    <div className="pc-ai-apply" data-state={view.status}>
      {view.status === 'applied' && (
        <p className="pc-ai-apply__note" data-tone="success" role="status">
          {isProposal
            ? t('ai_chat.apply.alreadyAppliedConfiguration')
            : t('ai_chat.apply.alreadyAppliedChanges')}
        </p>
      )}

      {view.status === 'foreign' && (
        <p className="pc-ai-apply__note" data-tone="error" role="status">
          {t('ai_chat.apply.foreignDraft')}
        </p>
      )}

      {view.status === 'expired' && (
        <div className="pc-ai-apply__note" data-tone="error" role="status">
          <p>{t('ai_chat.apply.expired')}</p>
          <button
            type="button"
            className="pc-ai-button pc-ai-button--secondary"
            onClick={() => {
              setDraft(t('ai_chat.apply.regenerateRequest'))
              openChat()
            }}
          >
            {t('ai_chat.apply.regenerate')}
          </button>
        </div>
      )}

      {(view.status === 'available' || isRestoring) && (
        <button
          type="button"
          className="pc-ai-button"
          onClick={() => void (isRestoring ? runRestore() : run(true))}
          disabled={busy}
        >
          {busy
            ? t('ai_chat.apply.applying')
            : isRestoring
              ? restoreLabel
              : t(labelKey)}
        </button>
      )}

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
          setPendingUpdatedTotal(null)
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
                    : targetProductName(conflict)}
                </span>
              </li>
            ))}
            {priceChangedInDialog && (
              <li className="pc-ai-apply__conflict" data-kind="price">
                <span className="pc-ai-apply__conflict-slot">
                  {t('ai_chat.apply.priceChangeLabel')}
                </span>
                <span className="pc-ai-apply__conflict-old">
                  {formatPrice(expectedBefore as number)}
                </span>
                <span aria-hidden="true">→</span>
                <span className="pc-ai-apply__conflict-new">
                  {formatPrice(pendingUpdatedTotal as number)}
                </span>
              </li>
            )}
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
          {outcome.alreadyApplied
            ? isProposal
              ? t('ai_chat.apply.alreadyAppliedConfiguration')
              : t('ai_chat.apply.alreadyAppliedChanges')
            : t('ai_chat.apply.noChanges')}
        </p>
      )}
      {ackFailure && (
        <div className="pc-ai-apply__note" data-tone="error" role="alert">
          <p>
            {ackFailure.priceChanged && ackFailure.updatedTotalRub !== null
              ? t('ai_chat.apply.confirmationPriceChanged', {
                  price: formatPrice(ackFailure.updatedTotalRub),
                })
              : ackFailure.code === 'unauthorized'
                ? t('ai_chat.apply.confirmationUnauthorized')
                : ackFailure.code === 'stale_validation' ||
                    ackFailure.code === 'proposal_expired'
                  ? t('ai_chat.apply.confirmationStale')
                  : ackFailure.code === 'network'
                    ? t('ai_chat.apply.confirmationNetwork')
                    : t('ai_chat.apply.confirmationPending')}
          </p>
          <button
            type="button"
            className="pc-ai-button pc-ai-button--secondary"
            onClick={() => void retryAcknowledgement()}
            disabled={ackBusy}
          >
            {t('ai_chat.apply.confirmationRetry')}
          </button>
        </div>
      )}
      {outcome?.status === 'stale' && (
        <p className="pc-ai-apply__note" data-tone="error" role="status">
          {t('ai_chat.apply.stale')}
        </p>
      )}
      {outcome?.status === 'invalid' && (
        <div className="pc-ai-apply__note" data-tone="error" role="status">
          <p>
            {t(`ai_chat.apply.codes.${outcome.code}`, {
              defaultValue: t('ai_chat.apply.invalid'),
            })}
          </p>
          {unavailableReasons.length > 0 && (
            <ul className="pc-ai-apply__reasons">
              {unavailableReasons.map((line, index) => (
                <li key={`${line}-${index}`}>{line}</li>
              ))}
            </ul>
          )}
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
    case 'unauthorized_target':
      return 'unauthorized'
    case 'unexpected_slot':
      return 'unexpectedSlot'
    case 'empty_selection':
      return 'emptySelection'
    case 'proposal_unknown_or_expired':
      return 'expired'
    default:
      return 'generic'
  }
}
