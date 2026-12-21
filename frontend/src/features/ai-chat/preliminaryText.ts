/**
 * Semantic separation of intermediate model planning text from final user output.
 *
 * While the orchestrator has not called any specialist tool yet, streamed model
 * text is preliminary planning (for example English reasoning before a delegation)
 * and is BUFFERED — it never crosses the presentation boundary and therefore can
 * never become visible or need retraction.
 *
 * * First delegation tool call: the buffer is discarded silently.
 * * Run finishes without any tool call: the buffered text is the final answer
 *   and is released once (the visual reveal layer still animates it naturally).
 * * After the first delegation, text is emitted live as the final answer stream.
 */
export class PreliminaryTextGate {
  private toolCalled = false
  private buffer: string[] = []
  private preToolMessageIds = new Set<string>()
  private activeMessageId: string | undefined

  messageStart(messageId: string | undefined): void {
    this.activeMessageId = messageId
    if (!this.toolCalled && messageId) this.preToolMessageIds.add(messageId)
  }

  messageEnd(messageId?: string): void {
    if (!messageId || this.activeMessageId === messageId) {
      this.activeMessageId = undefined
    }
  }

  /**
   * Consume one streamed delta. Returns the text that may be emitted right now:
   * empty while the output is still preliminary, otherwise the delta itself.
   */
  consumeDelta(messageId: string | undefined, delta: string): string {
    if (this.toolCalled) return delta
    this.buffer.push(delta)
    const id = messageId ?? this.activeMessageId
    if (id) this.preToolMessageIds.add(id)
    return ''
  }

  /**
   * First delegation tool call started. Buffered preliminary text is discarded
   * (never emitted), so no already visible text has to be retracted.
   */
  toolCallStarted(): boolean {
    if (this.toolCalled) return false
    this.toolCalled = true
    const had = this.buffer.length > 0
    this.buffer = []
    return had
  }

  /** Run finished without a delegation: the buffer is the final answer. */
  flushAtFinish(): string {
    if (this.toolCalled) return ''
    const text = this.buffer.join('')
    this.buffer = []
    return text
  }

  isDiscarded(messageId: string | undefined): boolean {
    if (!this.toolCalled) return false
    const id = messageId ?? this.activeMessageId
    return Boolean(id && this.preToolMessageIds.has(id))
  }

  /** True while preliminary text is buffered (never displayed). */
  get hadPreliminaryText(): boolean {
    return this.buffer.length > 0
  }

  get hasToolCall(): boolean {
    return this.toolCalled
  }
}
