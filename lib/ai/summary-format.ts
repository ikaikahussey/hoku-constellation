/**
 * Stored format for cited entity summaries.
 *
 * `summary.body` keeps one marker group after each sentence, numbered into `summary.cites`
 * (1-based): "Jane Doe contributed $500 to X in May 2024. [1] She lobbied for Y. [2][3]"
 * so every sentence can be traced to the source document(s) that support it.
 * Bodies without markers (older summaries) render as plain text.
 */

export interface CitedSentenceOut { text: string; documentIds: string[] }

export interface SummaryBodySegment { text: string; refs: number[] }

/** Serialize validated sentences into a marker body plus the ordered list of cited document ids. */
export function toCitedBody(sentences: CitedSentenceOut[]): { body: string; cites: string[] } {
  const cites: string[] = []
  const index = new Map<string, number>()
  const parts = sentences.map(s => {
    const refs = [...new Set(s.documentIds)].map(id => {
      if (!index.has(id)) { cites.push(id); index.set(id, cites.length) }
      return index.get(id)!
    })
    const text = s.text.trim().replace(/\[\d+\]/g, '')
    return refs.length ? `${text} ${refs.map(n => `[${n}]`).join('')}` : text
  })
  return { body: parts.join(' '), cites }
}

const GROUP = /((?:\s*\[\d+\])+)/g

/** Split a marker body back into sentences with their 1-based reference numbers. */
export function parseCitedBody(body: string): SummaryBodySegment[] {
  const out: SummaryBodySegment[] = []
  let last = 0
  for (const m of body.matchAll(GROUP)) {
    const text = body.slice(last, m.index).trim()
    const refs = [...m[1].matchAll(/\[(\d+)\]/g)].map(r => Number(r[1]))
    if (text) out.push({ text, refs })
    else if (out.length) out[out.length - 1].refs.push(...refs)
    last = m.index! + m[0].length
  }
  const tail = body.slice(last).trim()
  if (tail) out.push({ text: tail, refs: [] })
  return out
}

/** True when the body carries citation markers. */
export function hasCitationMarkers(body: string): boolean {
  return /\[\d+\]/.test(body)
}
