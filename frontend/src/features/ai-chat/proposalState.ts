import { useBuilderStore } from '../../stores/builderStore'
import { useAIChatStore } from './aiChatStore'
import {
  BUILDER_SLOTS,
  type AuthorizedOperation,
  type BuildChangeSetModel,
  type BuildProposalModel,
  type Slot,
} from './types'
import {
  findAppliedProposal,
  hasForeignAppliedProposal,
  type AppliedProposalRecord,
} from './undoProposal'

/**
 * Reactive per-proposal application state derived from the actual current draft.
 *
 * The original proposal and its intended target are preserved independently from
 * the mutable draft. Every render recomputes the difference between the current
 * selections and the original authorized target, verifying owner + draft
 * identity before treating a match as an application.
 */
export type ProposalStatus =
  | 'available'
  | 'applied'
  | 'applied_missing'
  | 'applied_conflicts'
  | 'foreign'
  | 'expired'

export interface AuthorizedTarget {
  authorizedSlots: Slot[]
  intended: Partial<Record<Slot, number | null>>
  operation: AuthorizedOperation
}

export interface ProposalApplicationView {
  status: ProposalStatus
  record: AppliedProposalRecord | null
  missingSlots: Slot[]
  conflictSlots: Slot[]
  /** Slots that a restoration would restore/fill (missing + conflicting). */
  restorableSlots: Slot[]
  restorationNeedsConfirmation: boolean
  intended: Partial<Record<Slot, number | null>>
  authorizedSlots: Slot[]
}

function uniqueSlots(slots: Slot[]): Slot[] {
  return [...new Set(slots)]
}

/** Authorized slots + exact intended target values of a proposal. */
export function proposalAuthorizedTarget(proposal: BuildProposalModel): AuthorizedTarget {
  const operation: AuthorizedOperation = proposal.operation ?? 'review'
  const itemSlots = uniqueSlots(proposal.items.map((item) => item.slot))
  const allowed = proposal.allowedSlots ?? []
  const authorizedSlots =
    operation === 'new_build' || operation === 'rollback'
      ? allowed.length > 0
        ? allowed
        : itemSlots
      : allowed.length > 0
        ? allowed
        : itemSlots
  const intended: Partial<Record<Slot, number | null>> = {}
  for (const item of proposal.items) {
    if (!authorizedSlots.includes(item.slot)) continue
    const next = item.productId ?? item.product?.productId ?? null
    intended[item.slot] = next
  }
  return { authorizedSlots, intended, operation }
}

/** Authorized slots + exact intended target values of a change set. */
export function changesetAuthorizedTarget(changeset: BuildChangeSetModel): AuthorizedTarget {
  const operation: AuthorizedOperation = changeset.operation ?? 'review'
  const changeSlots = uniqueSlots(changeset.changes.map((change) => change.slot))
  const allowed = changeset.allowedSlots ?? []
  const authorizedSlots =
    operation === 'modify_slots' && allowed.length > 0 ? allowed : changeSlots
  const intended: Partial<Record<Slot, number | null>> = {}
  for (const change of changeset.changes) {
    if (!authorizedSlots.includes(change.slot)) continue
    intended[change.slot] = change.operation === 'remove' ? null : (change.newProductId ?? null)
  }
  return { authorizedSlots, intended, operation }
}

export interface DeriveProposalStateInput {
  proposalId: string
  authorizedSlots: Slot[]
  intended: Partial<Record<Slot, number | null>>
  draftId: string | null | undefined
  currentIds: Partial<Record<Slot, number | null>>
  expired?: boolean
}

export function deriveProposalState(input: DeriveProposalStateInput): ProposalApplicationView {
  const draftId = input.draftId ?? null
  const record = findAppliedProposal(input.proposalId, draftId)
  const authorizedSlots = uniqueSlots(
    (record?.authorizedSlots.length ? record.authorizedSlots : input.authorizedSlots).filter(
      (slot) => BUILDER_SLOTS.includes(slot),
    ),
  )
  const intended = record && Object.keys(record.intendedSlots).length > 0
    ? record.intendedSlots
    : input.intended

  if (input.expired) {
    return {
      status: 'expired',
      record,
      missingSlots: [],
      conflictSlots: [],
      restorableSlots: [],
      restorationNeedsConfirmation: false,
      intended,
      authorizedSlots,
    }
  }

  if (!record) {
    const foreign = hasForeignAppliedProposal(input.proposalId, draftId)
    return {
      status: foreign ? 'foreign' : 'available',
      record: null,
      missingSlots: [],
      conflictSlots: [],
      restorableSlots: [],
      restorationNeedsConfirmation: false,
      intended,
      authorizedSlots,
    }
  }

  // Same owner and same draft: recompute the fresh difference between the
  // current selections and the original authorized target.
  const missingSlots: Slot[] = []
  const conflictSlots: Slot[] = []
  for (const slot of authorizedSlots) {
    if (!(slot in intended)) continue
    const target = intended[slot] ?? null
    const current = input.currentIds[slot] ?? null
    if (target === null) {
      // An authorized removal is not re-applied automatically; manual edits in
      // that slot are never overwritten by restoration.
      continue
    }
    if (current === null) {
      missingSlots.push(slot)
    } else if (current !== target) {
      conflictSlots.push(slot)
    }
  }
  const restorableSlots = [...missingSlots, ...conflictSlots]
  let status: ProposalStatus
  if (restorableSlots.length === 0) {
    status = 'applied'
  } else if (conflictSlots.length > 0) {
    status = 'applied_conflicts'
  } else {
    status = 'applied_missing'
  }
  return {
    status,
    record,
    missingSlots,
    conflictSlots,
    restorableSlots,
    restorationNeedsConfirmation: conflictSlots.length > 0,
    intended,
    authorizedSlots,
  }
}

/** Reactive hook: recomputes whenever the configurator draft changes. */
export function useProposalApplicationState(
  proposalId: string,
  authorizedSlots: Slot[],
  intended: Partial<Record<Slot, number | null>>,
  expired = false,
): ProposalApplicationView {
  const draftId = useBuilderStore((state) => state.draftId)
  const selections = useBuilderStore((state) => state.selections)
  const currentIds: Partial<Record<Slot, number | null>> = {}
  for (const slot of BUILDER_SLOTS) {
    currentIds[slot] = selections[slot]?.id ?? null
  }
  // The chat store is read so owner/session hydration re-renders the view when
  // an account switch clears the applied records.
  useAIChatStore((state) => state.ownerAccountId)
  return deriveProposalState({
    proposalId,
    authorizedSlots,
    intended,
    draftId,
    currentIds,
    expired,
  })
}
