/**
 * AG-UI text message boundary handling.
 *
 * One assistant run can legitimately emit several `TEXT_MESSAGE_*` messages
 * with different `messageId`s (for example a short line produced before a tool
 * call and the final answer produced afterwards). The presentation layer owns a
 * single assistant message per run, so independent AG-UI messages must never be
 * concatenated glyph-to-glyph: when a new `messageId` starts after previous
 * content, a paragraph break is inserted. Whitespace inside the delivered deltas
 * is preserved verbatim.
 */

const PARAGRAPH_BREAK = '\n\n'

export class TextMessageAssembler {
  private messageId: string | null = null
  private emitted = false
  private tail = ''

  /**
   * Accepts one text delta of a message and returns what should be appended to
   * the single UI message (the delta itself, or a separator followed by it).
   */
  accept(messageId: string | undefined, delta: string): string {
    if (!delta) return ''
    let prefix = ''
    if (
      messageId &&
      this.messageId !== null &&
      messageId !== this.messageId &&
      this.emitted &&
      !this.tail.endsWith('\n')
    ) {
      prefix = PARAGRAPH_BREAK
    }
    if (messageId) this.messageId = messageId
    this.emitted = true
    this.tail = (this.tail + prefix + delta).slice(-2)
    return prefix + delta
  }

  reset(): void {
    this.messageId = null
    this.emitted = false
    this.tail = ''
  }
}
