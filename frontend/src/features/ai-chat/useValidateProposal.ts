import { useMutation } from '@tanstack/react-query'
import { apiFetch } from '../../api/transport'
import {
  proposalValidationResponseSchema,
  type ProposalValidationRequestModel,
  type ProposalValidationResponseModel,
} from './contracts'

export interface ProposalAppliedRequest {
  proposalId: string
  confirmationToken?: string | null
  draftId?: string | null
  draftRevision?: number | null
  signature?: string | null
}

/** Exact backend wire contract (`extra="forbid"`, snake_case). */
export interface ProposalAppliedWireRequest {
  proposal_id: string
  confirmation_token?: string | null
  draft_id?: string | null
  draft_revision?: number | null
  signature?: string | null
}

/** Exact backend response contract for `POST /api/v1/ai/proposals/applied`. */
export interface ProposalAppliedWireResponse {
  applied: boolean
  code?: string | null
  total_price_rub?: number | string | null
  confirmation_token?: string | null
}

export interface ProposalAppliedResponseModel {
  applied: boolean
  code: string | null
  priceChanged: boolean
  totalPriceRub: number | null
  confirmationToken: string | null
}

/**
 * Serializes the frontend-named report into the strict backend contract.
 * The backend rejects unknown fields, so every identifier must be mapped to
 * its exact snake_case wire name here — the only place camelCase crosses over.
 */
export function serializeProposalAppliedRequest(
  request: ProposalAppliedRequest,
): ProposalAppliedWireRequest {
  const wire: ProposalAppliedWireRequest = { proposal_id: request.proposalId }
  if (request.confirmationToken !== undefined) {
    wire.confirmation_token = request.confirmationToken
  }
  if (request.draftId !== undefined) wire.draft_id = request.draftId
  if (request.draftRevision !== undefined) wire.draft_revision = request.draftRevision
  if (request.signature !== undefined) wire.signature = request.signature
  return wire
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return null
}

/** Normalizes the backend acknowledgement without trusting unverified fields. */
export function parseProposalAppliedResponse(
  raw: ProposalAppliedWireResponse | null | undefined,
): ProposalAppliedResponseModel {
  const applied = raw?.applied === true
  const code = typeof raw?.code === 'string' ? raw.code : null
  return {
    applied,
    code,
    priceChanged: code === 'changed_price',
    totalPriceRub: toFiniteNumber(raw?.total_price_rub),
    confirmationToken:
      typeof raw?.confirmation_token === 'string' ? raw.confirmation_token : null,
  }
}

/**
 * Sends the acknowledgement over the exact backend wire contract. Exported
 * separately from the hook so tests can verify the real HTTP body.
 */
export async function confirmProposalApplied(
  request: ProposalAppliedRequest,
): Promise<ProposalAppliedResponseModel> {
  const raw = await apiFetch<ProposalAppliedWireResponse>('/api/v1/ai/proposals/applied', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(serializeProposalAppliedRequest(request)),
  })
  return parseProposalAppliedResponse(raw)
}

/**
 * Reports a completed builder-store mutation for the validated proposal.
 * Called only AFTER the local builder store actually changed: validation alone
 * never marks a proposal as applied. The response is inspected (including
 * `applied: false`), so an unsuccessful acknowledgement is never presented as
 * success.
 */
export function useConfirmProposalApplied() {
  return useMutation<ProposalAppliedResponseModel, Error, ProposalAppliedRequest>({
    mutationKey: ['ai', 'proposal-applied'],
    retry: false,
    mutationFn: confirmProposalApplied,
  })
}

/**
 * TanStack Query mutation for the deterministic read-only validation endpoint.
 * Applying a proposal always goes through this real backend call; the client
 * never trusts a model-provided eligibility flag.
 */
export function useValidateProposal() {
  return useMutation<ProposalValidationResponseModel, Error, ProposalValidationRequestModel>({
    mutationKey: ['ai', 'proposal-validation'],
    retry: false,
    mutationFn: (request) =>
      apiFetch<ProposalValidationResponseModel>('/api/v1/ai/proposals/validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
        schema: proposalValidationResponseSchema,
      }),
  })
}
