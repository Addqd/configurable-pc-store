/**
 * Recognition and safe fallback of Markdown pipe tables in model output.
 *
 * The approved renderer supports paragraphs, headings, emphasis, lists, inline
 * code and safe links — not tables. Model compliance with the formatting policy
 * cannot be assumed, so any real table structure is converted into a compact
 * readable key/value list instead of exposing raw pipes and separator rows.
 *
 * Rules that keep ordinary text safe:
 *  - pipes inside inline code spans or escaped with `\|` never count as column
 *    separators;
 *  - a single line of prose with one pipe is not a table unless it is wrapped in
 *    outer pipes or sits next to a separator row / matching pipe rows;
 *  - fenced code blocks are owned by the Markdown parser and are never inspected.
 */

export interface MarkdownTableBlock {
  /** Index of the first line of the block in the line array. */
  start: number
  /** Index one past the last line of the block. */
  end: number
  header: string[]
  rows: string[][]
}

/** Splits a table line into cells, ignoring pipes inside inline code or escaped. */
export function splitTableRow(line: string): string[] {
  const trimmed = line.trim()
  const cells: string[] = []
  let current = ''
  let inCode = false
  for (let index = 0; index < trimmed.length; index += 1) {
    const char = trimmed[index]
    if (char === '\\' && trimmed[index + 1] === '|') {
      current += '|'
      index += 1
      continue
    }
    if (char === '`') {
      inCode = !inCode
      current += char
      continue
    }
    if (char === '|' && !inCode) {
      cells.push(current)
      current = ''
      continue
    }
    current += char
  }
  cells.push(current)
  if (trimmed.startsWith('|')) cells.shift()
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) cells.pop()
  return cells.map((cell) => cell.trim())
}

/** A Markdown table separator row: `|---|---|`, `--- | :---: | ---:`. */
export function isSeparatorRow(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed) return false
  if (!trimmed.includes('-')) return false
  const inner = trimmed.replace(/^\|/, '').replace(/\|$/, '')
  if (!inner.trim()) return false
  return inner
    .split('|')
    .every((cell) => /^\s*:?-{1,}:?\s*$/.test(cell))
}

interface LineInfo {
  hasOuterPipes: boolean
  cells: string[]
  pipeCount: number
  tableLike: boolean
}

function inspectLine(line: string): LineInfo {
  const trimmed = line.trim()
  const hasOuterPipes =
    (trimmed.startsWith('|') && trimmed.length > 1) ||
    (trimmed.endsWith('|') && !trimmed.endsWith('\\|') && trimmed.length > 1)
  const cells = splitTableRow(line)
  const nonEmpty = cells.filter((cell) => cell.length > 0)
  // A pipe outside inline code must exist, otherwise `splitTableRow` returns one cell.
  const pipeCount = cells.length > 1 ? cells.length - 1 : 0
  const tableLike = pipeCount > 0 && nonEmpty.length >= 2
  return { hasOuterPipes, cells, pipeCount, tableLike }
}

const HEADING_RE = /^#{1,6}\s+/
const FENCE_RE = /^\s*```/

/**
 * Finds table blocks in a list of non-fenced lines.
 *
 * `lines` are the raw document lines; fenced code regions are skipped entirely
 * by tracking the fence state here as well, so callers can pass the full text.
 */
export function findTableBlocks(lines: string[]): MarkdownTableBlock[] {
  const blocks: MarkdownTableBlock[] = []
  let index = 0
  let inFence = false
  while (index < lines.length) {
    const line = lines[index]
    if (FENCE_RE.test(line)) {
      inFence = !inFence
      index += 1
      continue
    }
    if (inFence || !line.trim()) {
      index += 1
      continue
    }
    const info = inspectLine(line)
    if (!info.tableLike) {
      index += 1
      continue
    }

    const next = index + 1 < lines.length ? lines[index + 1] : ''
    const hasSeparatorNext = isSeparatorRow(next)
    // A plain single line with a single pipe inside prose stays prose.
    const consecutivePipeRows =
      index + 1 < lines.length && inspectLine(next).tableLike && !HEADING_RE.test(next)
    if (!hasSeparatorNext && !info.hasOuterPipes && !consecutivePipeRows) {
      index += 1
      continue
    }

    const start = index
    let header: string[] = []
    const rows: string[][] = []
    if (hasSeparatorNext) {
      header = info.cells
      index += 2
    } else if (info.hasOuterPipes && !consecutivePipeRows) {
      // A single outer-piped row is still table syntax: keep it readable.
      rows.push(info.cells)
      index += 1
    }
    while (index < lines.length) {
      const current = lines[index]
      if (!current.trim() || FENCE_RE.test(current) || HEADING_RE.test(current)) break
      if (isSeparatorRow(current)) {
        index += 1
        continue
      }
      const rowInfo = inspectLine(current)
      if (!rowInfo.tableLike) break
      rows.push(rowInfo.cells)
      index += 1
    }
    if (header.length > 0 || rows.length > 0) {
      blocks.push({ start, end: index, header, rows })
    }
  }
  return blocks
}

export interface TableFallbackRow {
  label: string
  value: string
}

/**
 * Turns one detected table into compact label/value rows.
 *
 * Separator rows are already dropped. The header row is a column title, so it is
 * only used as a readable fallback when the table has no body rows yet
 * (incomplete streamed table). Columns after the first become the value joined
 * with an em dash, so names, prices and units are preserved verbatim.
 */
export function tableToFallbackRows(block: MarkdownTableBlock): TableFallbackRow[] {
  const result: TableFallbackRow[] = []
  if (block.rows.length === 0) {
    const parts = block.header.filter((cell) => cell.length > 0)
    if (parts.length > 0) {
      result.push({ label: '', value: parts.join(' — ') })
    }
    return result
  }
  for (const row of block.rows) {
    const cells = row.map((cell) => cell.trim())
    const nonEmpty = cells.filter((cell) => cell.length > 0)
    if (nonEmpty.length === 0) continue
    if (nonEmpty.length === 1) {
      result.push({ label: '', value: nonEmpty[0] })
      continue
    }
    const [label, ...rest] = nonEmpty
    result.push({ label, value: rest.join(' — ') })
  }
  return result
}

function normalizeName(value: string): string {
  return value
    .toLowerCase()
    .replace(/[\s\u00a0]+/g, ' ')
    .replace(/[.,;:()"'«»]/g, '')
    .trim()
}

/**
 * Removes a table block only when every row repeats a product already shown by
 * an authoritative structured card. A single row with unique information keeps
 * the whole table, so no unique content is ever dropped.
 */
export function pruneDuplicateTables(content: string, knownNames: readonly string[]): string {
  if (!content || knownNames.length === 0) return content
  const known = knownNames.map(normalizeName).filter((name) => name.length > 0)
  if (known.length === 0) return content
  const lines = content.replace(/\r\n?/g, '\n').split('\n')
  const blocks = findTableBlocks(lines)
  if (blocks.length === 0) return content
  const remove = new Set<number>()
  for (const block of blocks) {
    if (block.rows.length === 0) continue
    const rows = tableToFallbackRows(block)
    if (rows.length === 0) continue
    const everyRowDuplicate = rows.every((row) => {
      const haystack = normalizeName(`${row.label} ${row.value}`)
      if (!haystack) return true
      return known.some((name) => haystack.includes(name))
    })
    if (!everyRowDuplicate) continue
    for (let index = block.start; index < block.end; index += 1) remove.add(index)
  }
  if (remove.size === 0) return content
  return lines
    .filter((_, index) => !remove.has(index))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
