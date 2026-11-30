/**
 * Which single notification reports a completed administration submission.
 *
 * Both helpers answer the same question for a different entity: one submitted
 * form can change several aspects at once, and the approved behaviour is one
 * consolidated message per submission instead of a message per field. They stay
 * pure and outside the components so the decision can be tested directly.
 */

export type UserPatch = {
  role?: 'user' | 'admin' | null
  status?: 'active' | 'blocked' | null
  blocked_reason?: string | null
}

/**
 * One consolidated confirmation (and one error) per submitted user change.
 *
 * A status change is the most visible outcome of a save, so it wins over a role
 * change; a save that only carries another blocked reason is a plain update.
 */
export function userUpdateMessageKeys(data: UserPatch): { success: string; error: string } {
  if (data.status === 'blocked') return { success: 'notifications.admin.user_blocked', error: 'notifications.admin.user_block_failed' }
  if (data.status === 'active') return { success: 'notifications.admin.user_unblocked', error: 'notifications.admin.user_unblock_failed' }
  if (data.role) return { success: 'notifications.admin.role_changed', error: 'notifications.admin.role_change_failed' }
  return { success: 'notifications.admin.user_updated', error: 'notifications.admin.user_update_failed' }
}

export interface ReviewChanges {
  /** Author, rating or body were submitted differently. */
  content: boolean
  /** The publication switch was submitted differently. */
  publication: boolean
  /** The store reply was submitted differently. */
  reply: boolean
  /** The submitted reply is empty, i.e. an existing reply is removed. */
  replyRemoved: boolean
  /** The submitted publication state. */
  published: boolean
}

/**
 * One consolidated confirmation for one saved review.
 *
 * The submitted values are compared with the review that was on screen, so the
 * message names the change the administrator actually made. A save that touches
 * several aspects at once is reported once, as a plain review update.
 */
export function reviewUpdateMessageKeys(changes: ReviewChanges): { success: string; error: string } {
  const aspects = Number(changes.content) + Number(changes.publication) + Number(changes.reply)
  if (aspects === 1 && changes.publication) {
    return changes.published
      ? { success: 'notifications.admin.review_published', error: 'notifications.admin.review_publish_failed' }
      : { success: 'notifications.admin.review_hidden', error: 'notifications.admin.review_hide_failed' }
  }
  if (aspects === 1 && changes.reply) {
    return changes.replyRemoved
      ? { success: 'notifications.admin.reply_removed', error: 'notifications.admin.reply_remove_failed' }
      : { success: 'notifications.admin.reply_saved', error: 'notifications.admin.reply_save_failed' }
  }
  return { success: 'notifications.admin.review_updated', error: 'notifications.admin.review_update_failed' }
}
