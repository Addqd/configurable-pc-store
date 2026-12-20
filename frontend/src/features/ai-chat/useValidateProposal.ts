import { useMutation } from '@tanstack/react-query'
import { apiFetch } from '../../api/transport'
import {
  proposalValidationResponseSchema,
  type ProposalValidationRequestModel,
  type ProposalValidationResponseModel,
} from './contracts'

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
