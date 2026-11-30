import { describe, expect, it } from 'vitest'
import { reviewUpdateMessageKeys, userUpdateMessageKeys } from './notificationMessages'

/**
 * One submission, one confirmation.
 *
 * These decisions are what keeps a save that touches several aspects of a review
 * or a user from producing a notification per field.
 */
describe('reviewUpdateMessageKeys', () => {
  it('reports a plain update once when several aspects change together', () => {
    const keys = reviewUpdateMessageKeys({
      content: true, publication: true, reply: true, replyRemoved: false, published: false,
    })
    expect(keys.success).toBe('notifications.admin.review_updated')
    expect(keys.error).toBe('notifications.admin.review_update_failed')
  })

  it('reports a publication change on its own', () => {
    expect(reviewUpdateMessageKeys({
      content: false, publication: true, reply: false, replyRemoved: false, published: true,
    }).success).toBe('notifications.admin.review_published')
    expect(reviewUpdateMessageKeys({
      content: false, publication: true, reply: false, replyRemoved: false, published: false,
    }).success).toBe('notifications.admin.review_hidden')
  })

  it('reports a store reply change on its own, including its removal', () => {
    expect(reviewUpdateMessageKeys({
      content: false, publication: false, reply: true, replyRemoved: false, published: true,
    }).success).toBe('notifications.admin.reply_saved')
    const removed = reviewUpdateMessageKeys({
      content: false, publication: false, reply: true, replyRemoved: true, published: true,
    })
    expect(removed.success).toBe('notifications.admin.reply_removed')
    expect(removed.error).toBe('notifications.admin.reply_remove_failed')
  })

  it('falls back to a plain update when nothing detectable changed', () => {
    expect(reviewUpdateMessageKeys({
      content: false, publication: false, reply: false, replyRemoved: false, published: true,
    }).success).toBe('notifications.admin.review_updated')
  })
})

describe('userUpdateMessageKeys', () => {
  it('reports one status change as block or unblock', () => {
    expect(userUpdateMessageKeys({ status: 'blocked', blocked_reason: 'spam' }).success)
      .toBe('notifications.admin.user_blocked')
    expect(userUpdateMessageKeys({ status: 'active' }).success)
      .toBe('notifications.admin.user_unblocked')
  })

  it('reports a role change on its own', () => {
    expect(userUpdateMessageKeys({ role: 'admin' }).success).toBe('notifications.admin.role_changed')
  })

  it('reports a combined save once, using the status as the most visible outcome', () => {
    const keys = userUpdateMessageKeys({ role: 'admin', status: 'blocked', blocked_reason: 'spam' })
    expect(keys.success).toBe('notifications.admin.user_blocked')
    expect(keys.error).toBe('notifications.admin.user_block_failed')
  })

  it('falls back to a plain update for a reason-only change', () => {
    expect(userUpdateMessageKeys({ blocked_reason: 'spam' }).success).toBe('notifications.admin.user_updated')
  })
})
