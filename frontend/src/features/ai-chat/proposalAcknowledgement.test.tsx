import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router'
import { i18n } from '../../i18n'
import { PCBuilderAIHost } from './PCBuilderAIHost'
import {
  AI_CHAT_STORAGE_KEY,
  resetAIChatStore,
  useAIChatStore,
  type PendingProposalAcknowledgement,
} from './aiChatStore'
import { resetAttachmentRegistry } from './attachments'
import { clearUndoSnapshots } from './undoProposal'
import { useAccountStore } from '../../stores/accountStore'
import { selectionSignature, useBuilderStore } from '../../stores/builderStore'

/**
 * Pending server acknowledgement of an applied proposal:
 *  - lives in the application-level store, so it survives closing the chat and
 *    navigating to the configurator;
 *  - is memory-only (never persisted, never in the conversation snapshot);
 *  - is cleared on ownership change / conversation reset;
 *  - is visible on the destination page with an accessible retry that never
 *    repeats the local mutation and never starts two concurrent requests.
 */

const pending: PendingProposalAcknowledgement = {
  proposalId: 'prp_ack_1',
  code: 'network',
  priceChanged: false,
  updatedTotalRub: null,
  confirmationToken: 'cnf_secret_token',
  request: {
    proposalId: 'prp_ack_1',
    confirmationToken: 'cnf_secret_token',
    draftId: 'draft-1',
    draftRevision: 3,
    signature: 'cpu:1|gpu:2',
  },
  draftId: 'draft-1',
  retrying: false,
}

function resolveApplied() {
  return new Response(JSON.stringify({ applied: true }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function renderHost(initialPath = '/builder') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialPath]}>
        <Routes>
          <Route path="*" element={<PCBuilderAIHost />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

let fetchMock: ReturnType<typeof vi.fn>

beforeEach(async () => {
  await i18n.changeLanguage('ru')
  sessionStorage.clear()
  clearUndoSnapshots()
  resetAttachmentRegistry()
  resetAIChatStore()
  useBuilderStore.getState().clearAll()
  useAccountStore.setState({ accounts: {}, activeAccountId: null, sessionPhase: 'guest' })
  useAIChatStore.getState().hydrateFor('guest', null)
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  sessionStorage.clear()
  clearUndoSnapshots()
  resetAIChatStore()
  useBuilderStore.getState().clearAll()
})

describe('pending proposal acknowledgement state', () => {
  it('survives closing the chat and stays memory-only', () => {
    useAIChatStore.setState({ mode: 'compact' })
    useAIChatStore.getState().setPendingAcknowledgement(pending)
    useAIChatStore.getState().close()
    useAIChatStore.getState().setDraft('черновик')

    expect(useAIChatStore.getState().mode).toBe('closed')
    const still = useAIChatStore.getState().pendingAcknowledgement
    expect(still?.proposalId).toBe('prp_ack_1')
    expect(still?.confirmationToken).toBe('cnf_secret_token')

    // The persisted conversation snapshot never contains the token.
    const raw = sessionStorage.getItem(AI_CHAT_STORAGE_KEY) ?? ''
    expect(raw).not.toContain('cnf_secret_token')
    expect(raw).not.toContain('prp_ack_1')
  })

  it('clears on ownership change and on conversation reset', () => {
    useAIChatStore.getState().setPendingAcknowledgement(pending)
    useAIChatStore.getState().hydrateFor('guest', null)
    // Same verified owner: the pending record is kept across re-hydration.
    expect(useAIChatStore.getState().pendingAcknowledgement?.proposalId).toBe('prp_ack_1')

    useAIChatStore.getState().hydrateFor('authenticated', '42')
    expect(useAIChatStore.getState().pendingAcknowledgement).toBeNull()

    useAIChatStore.getState().setPendingAcknowledgement(pending)
    useAIChatStore.getState().clearConversation()
    expect(useAIChatStore.getState().pendingAcknowledgement).toBeNull()
  })

  it('prevents concurrent duplicate retries synchronously', () => {
    useAIChatStore.getState().setPendingAcknowledgement(pending)
    const first = useAIChatStore.getState().beginAcknowledgementRetry()
    const second = useAIChatStore.getState().beginAcknowledgementRetry()
    expect(first?.retrying).toBe(true)
    expect(second).toBeNull()
    useAIChatStore.getState().settleAcknowledgementRetry({ code: 'server_error' })
    expect(useAIChatStore.getState().pendingAcknowledgement?.retrying).toBe(false)
  })
})

describe('acknowledgement banner on the destination page', () => {
  it('shows a localized retry action and does not repeat the local mutation', async () => {
    useAIChatStore.getState().setPendingAcknowledgement(pending)
    const signatureBefore = selectionSignature(useBuilderStore.getState().selections)
    fetchMock.mockImplementation(() => Promise.resolve(resolveApplied()))
    renderHost('/builder')

    const banner = screen.getByTestId('proposal-ack-banner')
    expect(banner.getAttribute('role')).toBe('alert')
    expect(banner.textContent).toContain('Подтверждение предложения')
    expect(banner.textContent).toContain('Не удалось связаться с сервером')

    const retry = screen.getByRole('button', { name: 'Повторить подтверждение' })
    // Rapid double click: only one request may be sent.
    fireEvent.click(retry)
    fireEvent.click(retry)

    await waitFor(() =>
      expect(useAIChatStore.getState().pendingAcknowledgement).toBeNull(),
    )
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/v1/ai/proposals/applied')
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toEqual({
      proposal_id: 'prp_ack_1',
      confirmation_token: 'cnf_secret_token',
      draft_id: 'draft-1',
      draft_revision: 3,
      signature: 'cpu:1|gpu:2',
    })
    // No local mutation was repeated by the retry.
    expect(selectionSignature(useBuilderStore.getState().selections)).toBe(signatureBefore)
    expect(screen.queryByTestId('proposal-ack-banner')).toBeNull()
  })

  it('keeps the notification visible when the retry is unauthorized', async () => {
    useAIChatStore.getState().setPendingAcknowledgement(pending)
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ detail: 'unauthorized' }), { status: 401 }),
    )
    renderHost('/builder')
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Повторить подтверждение' }))
    })
    await waitFor(() => {
      const banner = screen.getByTestId('proposal-ack-banner')
      expect(banner.getAttribute('data-code')).toBe('unauthorized')
      expect(banner.textContent).toContain('Недостаточно прав для подтверждения')
    })
  })

  it('offers no retry for an expired confirmation and can be dismissed', async () => {
    useAIChatStore.getState().setPendingAcknowledgement({
      ...pending,
      code: 'proposal_expired',
    })
    renderHost('/builder')
    const banner = screen.getByTestId('proposal-ack-banner')
    expect(banner.textContent).toContain('Подтверждение устарело')
    expect(screen.queryByRole('button', { name: 'Повторить подтверждение' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Скрыть' }))
    expect(useAIChatStore.getState().pendingAcknowledgement).toBeNull()
    expect(screen.queryByTestId('proposal-ack-banner')).toBeNull()
  })
})
