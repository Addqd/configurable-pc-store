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

/**
 * Reports a completed builder-store mutation for the validated proposal.
 * Called only AFTER the local builder store actually changed: validation alone
 * never marks a proposal as applied. The registry answers with `price_changed`
 * when the catalogue moved on, which the UI shows instead of pretending success.
 */
export function useConfirmProposalApplied() {
  return useMutation<{ applied: boolean; price_changed?: boolean }, Error, ProposalAppliedRequest>({
    mutationKey: ['ai', 'proposal-applied'],
    retry: false,
    mutationFn: (request) =>
      apiFetch<{ applied: boolean; price_changed?: boolean }>(
        '/api/v1/ai/proposals/applied',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(request),
        },
      ),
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
