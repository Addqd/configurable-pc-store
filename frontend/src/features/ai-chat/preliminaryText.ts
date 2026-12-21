/**
 * Deterministic suppression of preliminary planning text before tool calls.
 *
 * The final answer must start in the customer's language from the first visible
 * character; any text the model emitted before calling a specialist tool is
 * preliminary planning and is retracted when the first delegation starts. A
 * run that never calls a tool keeps its streamed text as the final answer.
 */
export class PreliminaryTextGate {
  private seenToolCall = false
  private emittedMessageIds = new Set<string>()
  private discardedMessageIds = new Set<string>()
  private activeMessageId: string | undefined

  messageStart(messageId: string | undefined): void {
    this.activeMessageId = messageId
  }

  messageEnd(messageId?: string): void {
    if (!messageId || this.activeMessageId === messageId) {
      this.activeMessageId = undefined
    }
  }

  /**
   * First delegation tool call started. Returns true when previously emitted
   * text must be retracted (a `text_reset` event).
   */
  toolCallStarted(): boolean {
    if (this.seenToolCall) return false
    this.seenToolCall = true
    if (this.activeMessageId) this.discardedMessageIds.add(this.activeMessageId)
    for (const id of this.emittedMessageIds) this.discardedMessageIds.add(id)
    return this.emittedMessageIds.size > 0
  }

  isDiscarded(messageId: string | undefined): boolean {
    if (!messageId) return false
    if (this.discardedMessageIds.has(messageId)) return true
    // An unidentified delta after a discarded active message is also discarded.
    return this.seenToolCall && this.activeMessageId !== undefined &&
      this.discardedMessageIds.has(this.activeMessageId)
  }

  noteEmitted(messageId: string | undefined): void {
    if (messageId && !this.isDiscarded(messageId)) {
      this.emittedMessageIds.add(messageId)
    }
  }

  get hadPreliminaryText(): boolean {
    return this.emittedMessageIds.size > 0
  }
}
