import { describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { i18n } from '../../../i18n'
import { AdminChangePanel } from './AdminChangePanel'
import type { BaoProposalView } from './adminApi'

void i18n

const base: BaoProposalView = {
  kind: 'proposal',
  block_id: 'proposal_1',
  proposal_id: 'bao_1',
  revision: 1,
  state: 'ready',
  operation: 'product.update',
  target: { kind: 'product', title: 'SSD Samsung 990 PRO 1 ТБ', product_id: 42, review_id: null, product_ids: [42] },
  changes: [
    { field: 'price', label: 'Цена', before: '12990.00', after: '11990.00', unit: '₽' },
    { field: 'stock_quantity', label: 'Остаток', before: 10, after: 15, unit: null },
  ],
  allowed_actions: ['apply', 'discard'],
  note: null,
  expires_at: null,
  result_product_id: null,
  result_review_id: null,
  applied_count: null,
  conflict_count: null,
}

describe('AdminChangePanel', () => {
  it('shows before → after values and the apply action for a ready proposal', () => {
    const onApply = vi.fn()
    render(
      <AdminChangePanel proposal={base} pending={false} onApply={onApply} onUndo={vi.fn()} onDiscard={vi.fn()} />,
    )
    expect(screen.getByText('SSD Samsung 990 PRO 1 ТБ')).toBeTruthy()
    expect(screen.getByText('12990.00')).toBeTruthy()
    expect(screen.getByText(/11990.00/)).toBeTruthy()
    const apply = screen.getByRole('button', { name: 'Применить изменения' })
    fireEvent.click(apply)
    expect(onApply).toHaveBeenCalledWith('bao_1')
    cleanup()
  })

  it('offers undo after a confirmed application and disables it while pending', () => {
    const onUndo = vi.fn()
    render(
      <AdminChangePanel
        proposal={{ ...base, state: 'applied', allowed_actions: ['undo'] }}
        pending
        onApply={vi.fn()}
        onUndo={onUndo}
        onDiscard={vi.fn()}
      />,
    )
    const undo = screen.getByRole('button', { name: 'Отменить изменения' }) as HTMLButtonElement
    expect(undo.disabled).toBe(true)
    expect(screen.queryByRole('button', { name: 'Применить изменения' })).toBeNull()
    cleanup()
  })

  it('never offers apply for a conflict with a third-party value', () => {
    render(
      <AdminChangePanel
        proposal={{ ...base, state: 'conflict', allowed_actions: ['discard'] }}
        pending={false}
        onApply={vi.fn()}
        onUndo={vi.fn()}
        onDiscard={vi.fn()}
      />,
    )
    expect(screen.queryByRole('button', { name: 'Применить изменения' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Снять предложение' })).toBeTruthy()
    expect(screen.getByText('Конфликт с текущими данными')).toBeTruthy()
    cleanup()
  })

  it('labels a creation proposal with the plain apply action', () => {
    render(
      <AdminChangePanel
        proposal={{ ...base, operation: 'product.create', target: { ...base.target, title: 'Новый товар' } }}
        pending={false}
        onApply={vi.fn()}
        onUndo={vi.fn()}
        onDiscard={vi.fn()}
      />,
    )
    expect(screen.getByRole('button', { name: 'Применить' })).toBeTruthy()
    cleanup()
  })
})
