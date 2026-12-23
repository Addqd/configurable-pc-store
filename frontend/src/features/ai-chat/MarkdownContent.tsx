import { Fragment, type ReactNode } from 'react'
import { findTableBlocks, tableToFallbackRows, type MarkdownTableBlock } from './markdownTables'

/**
 * Safe, dependency-free Markdown renderer for model output.
 *
 * It never uses `dangerouslySetInnerHTML`: every fragment becomes React text or
 * an allowlisted element, so raw HTML/script in model text is displayed as plain
 * text. Supported syntax: paragraphs, line breaks, bold, italic, headings (#-####),
 * ordered/unordered lists, inline code, fenced code blocks and safe links.
 *
 * Markdown pipe tables are not part of that subset: any real table structure is
 * defensively converted into a compact label/value list (separator rows removed,
 * names, prices and units preserved) instead of showing raw table syntax.
 */

type InlineRule = {
  regex: RegExp
  render: (match: RegExpExecArray, key: string, depth: number) => ReactNode
}

const LINK_RE = /\[([^\]]+)\]\(([^)\s]+)\)/
const BOLD_STAR_RE = /\*\*(.+?)\*\*/
const BOLD_UNDER_RE = /(?<![A-Za-z0-9_])__(.+?)__(?![A-Za-z0-9_])/
const ITALIC_STAR_RE = /(?<!\*)\*(?!\*)([^*\n]+?)\*(?!\*)/
const ITALIC_UNDER_RE = /(?<![A-Za-z0-9_])_(?!_)([^_\n]+?)_(?![A-Za-z0-9_])/

function safeHref(raw: string): string | null {
  const value = raw.trim()
  if (!value) return null
  // Control characters, whitespace or protocol-relative URLs are rejected.
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0
    if (code <= 0x1f || code === 0x7f || /\s/.test(char)) return null
  }
  if (value.startsWith('//')) return null
  if (value.startsWith('/') || value.startsWith('#')) return value
  if (/^(https?:\/\/|mailto:)/i.test(value)) return value
  return null
}

function renderInline(text: string, keyPrefix: string, depth = 0): ReactNode[] {
  if (!text) return []
  if (depth > 4) return [text]

  const nodes: ReactNode[] = []
  // Code spans are handled first so emphasis/link syntax inside them stays literal.
  const codeParts = text.split(/(`[^`\n]+`)/g)
  codeParts.forEach((part, codeIndex) => {
    if (!part) return
    if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
      nodes.push(
        <code key={`${keyPrefix}-code-${codeIndex}`} className="pc-ai-md__inline-code">
          {part.slice(1, -1)}
        </code>,
      )
      return
    }
    nodes.push(...renderEmphasisAndLinks(part, `${keyPrefix}-t${codeIndex}`, depth))
  })
  return nodes
}

function renderEmphasisAndLinks(text: string, keyPrefix: string, depth: number): ReactNode[] {
  const rules: InlineRule[] = [
    {
      regex: LINK_RE,
      render: (match, key, currentDepth) => {
        const label = match[1]
        const href = safeHref(match[2])
        if (!href) {
          return <Fragment key={key}>{renderEmphasisAndLinks(label, `${key}-l`, currentDepth + 1)}</Fragment>
        }
        const external = /^https?:\/\//i.test(href)
        return (
          <a
            key={key}
            href={href}
            className="pc-ai-md__link"
            {...(external ? { target: '_blank', rel: 'noopener noreferrer nofollow' } : {})}
          >
            {renderEmphasisAndLinks(label, `${key}-l`, currentDepth + 1)}
          </a>
        )
      },
    },
    {
      regex: BOLD_STAR_RE,
      render: (match, key, currentDepth) => (
        <strong key={key}>{renderInline(match[1], `${key}-b`, currentDepth + 1)}</strong>
      ),
    },
    {
      regex: BOLD_UNDER_RE,
      render: (match, key, currentDepth) => (
        <strong key={key}>{renderInline(match[1], `${key}-bu`, currentDepth + 1)}</strong>
      ),
    },
    {
      regex: ITALIC_STAR_RE,
      render: (match, key, currentDepth) => (
        <em key={key}>{renderInline(match[1], `${key}-i`, currentDepth + 1)}</em>
      ),
    },
    {
      regex: ITALIC_UNDER_RE,
      render: (match, key, currentDepth) => (
        <em key={key}>{renderInline(match[1], `${key}-iu`, currentDepth + 1)}</em>
      ),
    },
  ]

  const nodes: ReactNode[] = []
  let cursor = 0
  let counter = 0
  while (cursor < text.length) {
    let best: { rule: InlineRule; match: RegExpExecArray } | null = null
    for (const rule of rules) {
      rule.regex.lastIndex = 0
      const slice = text.slice(cursor)
      const match = rule.regex.exec(slice)
      if (match && (best === null || match.index < best.match.index)) {
        best = { rule, match }
      }
    }
    if (!best || best.match.index === undefined) {
      nodes.push(text.slice(cursor))
      break
    }
    const match = best.match
    if (match.index > 0) {
      nodes.push(text.slice(cursor, cursor + match.index))
    }
    const key = `${keyPrefix}-${counter++}`
    nodes.push(best.rule.render(match, key, depth))
    cursor += match.index + match[0].length
    if (match[0].length === 0) {
      nodes.push(text.slice(cursor))
      break
    }
  }
  return nodes
}

const HEADING_RE = /^(#{1,4})\s+(.+?)\s*#*\s*$/
const UNORDERED_RE = /^\s*[-*+]\s+(.+)$/
const ORDERED_RE = /^\s*(\d+)[.)]\s+(.+)$/
const FENCE_RE = /^\s*```/

function startsBlock(line: string): boolean {
  return (
    FENCE_RE.test(line) ||
    HEADING_RE.test(line) ||
    UNORDERED_RE.test(line) ||
    ORDERED_RE.test(line)
  )
}

function renderParagraph(lines: string[], key: string): ReactNode {
  return (
    <p key={key} className="pc-ai-md__p">
      {lines.map((line, index) => (
        <Fragment key={`${key}-l${index}`}>
          {index > 0 && <br />}
          {renderInline(line, `${key}-l${index}`)}
        </Fragment>
      ))}
    </p>
  )
}

function parseMarkdownBlocks(content: string): ReactNode[] {
  const lines = content.replace(/\r\n?/g, '\n').split('\n')
  const blocks: ReactNode[] = []
  const tableByStart = new Map<number, MarkdownTableBlock>()
  for (const table of findTableBlocks(lines)) tableByStart.set(table.start, table)
  let i = 0
  let blockKey = 0

  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) {
      i += 1
      continue
    }

    const table = tableByStart.get(i)
    if (table) {
      const rows = tableToFallbackRows(table)
      if (rows.length > 0) {
        const key = `table-${blockKey++}`
        blocks.push(
          <div key={key} className="pc-ai-md__table">
            {rows.map((row, index) => (
              <div key={`${key}-r${index}`} className="pc-ai-md__table-row">
                {row.label && (
                  <span className="pc-ai-md__table-term">
                    {renderInline(row.label, `${key}-l${index}`)}
                  </span>
                )}
                {row.value && (
                  <span className="pc-ai-md__table-value">
                    {renderInline(row.value, `${key}-v${index}`)}
                  </span>
                )}
              </div>
            ))}
          </div>,
        )
      }
      i = table.end
      continue
    }

    if (FENCE_RE.test(line)) {
      const language = line.trim().slice(3).trim()
      const codeLines: string[] = []
      i += 1
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
        codeLines.push(lines[i])
        i += 1
      }
      if (i < lines.length) i += 1
      blocks.push(
        <pre key={`code-${blockKey++}`} className="pc-ai-md__code" data-language={language || undefined}>
          <code>{codeLines.join('\n')}</code>
        </pre>,
      )
      continue
    }

    const heading = HEADING_RE.exec(line)
    if (heading) {
      const level = Math.min(4, heading[1].length)
      const key = `h-${blockKey++}`
      const children = renderInline(heading[2], key)
      if (level === 1) blocks.push(<h1 key={key} className="pc-ai-md__h1">{children}</h1>)
      else if (level === 2) blocks.push(<h2 key={key} className="pc-ai-md__h2">{children}</h2>)
      else if (level === 3) blocks.push(<h3 key={key} className="pc-ai-md__h3">{children}</h3>)
      else blocks.push(<h4 key={key} className="pc-ai-md__h4">{children}</h4>)
      i += 1
      continue
    }

    if (UNORDERED_RE.test(line)) {
      const items: string[] = []
      while (i < lines.length) {
        const match = UNORDERED_RE.exec(lines[i])
        if (!match) break
        items.push(match[1])
        i += 1
      }
      blocks.push(
        <ul key={`ul-${blockKey++}`} className="pc-ai-md__ul">
          {items.map((item, index) => (
            <li key={`li-${index}`}>{renderInline(item, `ul-${blockKey}-${index}`)}</li>
          ))}
        </ul>,
      )
      continue
    }

    if (ORDERED_RE.test(line)) {
      const items: string[] = []
      let start: number | undefined
      while (i < lines.length) {
        const match = ORDERED_RE.exec(lines[i])
        if (!match) break
        if (start === undefined) start = Number(match[1])
        items.push(match[2])
        i += 1
      }
      blocks.push(
        <ol
          key={`ol-${blockKey++}`}
          className="pc-ai-md__ol"
          start={start && start !== 1 ? start : undefined}
        >
          {items.map((item, index) => (
            <li key={`li-${index}`}>{renderInline(item, `ol-${blockKey}-${index}`)}</li>
          ))}
        </ol>,
      )
      continue
    }

    const paragraph: string[] = []
    while (i < lines.length && lines[i].trim() && !startsBlock(lines[i])) {
      paragraph.push(lines[i])
      i += 1
    }
    if (paragraph.length === 0) {
      // A paragraph line that also matches a block marker (should not happen)
      // is consumed as text so the parser always makes progress.
      paragraph.push(line)
      i += 1
    }
    blocks.push(renderParagraph(paragraph, `p-${blockKey++}`))
  }
  return blocks
}

export function MarkdownContent({
  content,
  className = '',
}: {
  content: string
  className?: string
}) {
  if (!content || !content.trim()) return null
  return (
    <div className={`pc-ai-md ${className}`.trim()}>
      {parseMarkdownBlocks(content)}
    </div>
  )
}
