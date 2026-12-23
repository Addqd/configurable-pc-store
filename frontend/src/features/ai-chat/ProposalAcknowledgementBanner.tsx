import { useTranslation } from 'react-i18next'
import { useFormatPrice } from '../../utils/useFormatPrice'
import { useAIChatStore } from './aiChatStore'
import { confirmProposalApplied } from './useValidateProposal'

/**
 * Visible notification for a proposal application whose server acknowledgement
 * is still pending.
 *
 * The local configuration mutation already succeeded and the customer is on the
 * destination page. This banner lives in the global assistant host, so it
 * survives closing the chat panel and navigating to the configurator. Retrying
 * resends only the stored acknowledgement report — the local mutation is never
 * repeated — and the store's synchronous retry claim prevents duplicate
 * concurrent requests.
 */
function acknowledgementMessageKey(priceChanged: boolean, code: string): string {
  if (priceChanged) return 'ai_chat.apply.confirmationPriceChanged'
  switch (code) {
    case 'unauthorized':
      return 'ai_chat.apply.confirmationUnauthorized'
    case 'stale_validation':
    case 'proposal_expired':
    case 'draft_mismatch':
    case 'signature_mismatch':
    case 'revision_mismatch':
      return 'ai_chat.apply.confirmationStale'
    case 'network':
      return 'ai_chat.apply.confirmationNetwork'
    case 'server_error':
      return 'ai_chat.apply.confirmationServerError'
    default:
      return 'ai_chat.apply.confirmationPending'
  }
}

/** Codes for which a retry can never succeed without applying the proposal again. */
function isTerminal(code: string): boolean {
  return (
    code === 'proposal_expired' ||
    code === 'stale_validation' ||
    code === 'draft_mismatch' ||
    code === 'signature_mismatch' ||
    code === 'revision_mismatch'
  )
}

export function ProposalAcknowledgementBanner() {
  const { t } = useTranslation()
  const formatPrice = useFormatPrice()
  const pending = useAIChatStore((state) => state.pendingAcknowledgement)
  const beginRetry = useAIChatStore((state) => state.beginAcknowledgementRetry)
  const settle = useAIChatStore((state) => state.settleAcknowledgementRetry)

  if (!pending) return null

  const terminal = isTerminal(pending.code)
  const priceChanged = pending.priceChanged && pending.updatedTotalRub !== null
  const messageKey = acknowledgementMessageKey(priceChanged, pending.code)

  const retry = async () => {
    // Synchronous claim: rapid repeated clicks can never start two requests.
    const ack = beginRetry()
    if (!ack) return
    try {
      const response = await confirmProposalApplied({
        ...ack.request,
        confirmationToken: ack.confirmationToken ?? ack.request.confirmationToken ?? null,
      })
      if (response.applied) {
        settle(null)
        return
      }
      settle({
        code: response.code ?? 'not_applied',
        priceChanged: response.priceChanged,
        updatedTotalRub: response.totalPriceRub,
        confirmationToken: response.confirmationToken ?? null,
      })
    } catch (error) {
      const status = (error as { status?: unknown } | null)?.status
      settle({
        code:
          status === 401 || status === 403
            ? 'unauthorized'
            : typeof status === 'number' && status !== 0
              ? 'server_error'
              : 'network',
      })
    }
  }

  return (
    <div
      className="pc-ai-ack"
      role="alert"
      data-tone="error"
      data-testid="proposal-ack-banner"
      data-code={pending.code}
    >
      <div className="pc-ai-ack__body">
        <p className="pc-ai-ack__title">{t('ai_chat.apply.confirmationTitle')}</p>
        <p className="pc-ai-ack__message">
          {t(messageKey, {
            price: priceChanged ? formatPrice(pending.updatedTotalRub as number) : '',
          })}
        </p>
      </div>
      <div className="pc-ai-ack__actions">
        {!terminal && (
          <button
            type="button"
            className="pc-ai-button"
            onClick={() => void retry()}
            disabled={pending.retrying}
          >
            {pending.retrying
              ? t('ai_chat.apply.confirming')
              : t('ai_chat.apply.confirmationRetry')}
          </button>
        )}
        <button
          type="button"
          className="pc-ai-button pc-ai-button--ghost"
          onClick={() => settle(null)}
        >
          {t('ai_chat.apply.confirmationDismiss')}
        </button>
      </div>
    </div>
  )
}
