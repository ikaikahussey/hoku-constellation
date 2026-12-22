/**
 * Checks what a cited sentence says against the facts it cites. The citation validator proves that a
 * sentence has a source; this proves that the amounts, dates, names and counts in it come from that
 * source, and rejects claims a selection of facts cannot support ("only", "largest", "no records").
 * Purely textual: it can reject a good sentence (which is then retried), and it does not judge wording.
 */
import type { Fact } from './citations'

type CheckedFact = Pick<Fact, 'documentId' | 'text' | 'date' | 'kind' | 'amount' | 'names' | 'from' | 'to'>

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']
const MONTH = '(January|February|March|April|May|June|July|August|September|October|November|December)'
const COUNT_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve']

const EXCLUSIVE = /\b(only|sole|solely|exclusively|no other|largest|biggest|highest|greatest|smallest|lowest|most|first|top|leading|total(?:ing|ed|s)?|combined)\b/i
const ABSENCE = /\b(the (?:provided |available |cited )?facts|provided facts|facts provided|no (?:information|records?|evidence|data|mention)|(?:do|does|did) not (?:document|show|contain|include|mention|indicate|list|provide)|not (?:documented|specified|provided|available|listed))\b/i

const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[ʻ‘’`]/g, "'").replace(/\s+/g, ' ')

/** Replace every known name with a placeholder, longest first; returns the names found. */
function maskNames(text: string, names: string[]): { rest: string; found: string[] } {
  let rest = fold(text)
  const found: string[] = []
  for (const n of [...new Set(names)].sort((a, b) => b.length - a.length)) {
    const needle = fold(n).trim()
    if (needle.length < 3) continue
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'giu')
    if (re.test(rest)) { found.push(n); re.lastIndex = 0; rest = rest.replace(re, '\u0001') }
  }
  return { rest, found }
}

function amountsIn(text: string): number[] {
  return [...text.matchAll(/\$\s?([\d,]+(?:\.\d+)?)(?:\s*(million|billion))?/gi)]
    .map(m => Number(m[1].replace(/,/g, '')) * (m[2] ? (m[2].toLowerCase() === 'million' ? 1e6 : 1e9) : 1))
}

export function checkClaims(sentences: Array<{ text: string; documentIds: string[] }>, facts: CheckedFact[], entityName: string): string[] {
  const errors: string[] = []
  const namesOf = (f: CheckedFact) => f.names ?? []
  const allNames = facts.flatMap(namesOf)
  const key = (n: string) => fold(n).toLowerCase().trim()
  const self = new Set([key(entityName)])

  sentences.forEach((s, i) => {
    const n = `sentence ${i + 1}`
    const cited = facts.filter(f => s.documentIds.includes(f.documentId))
    const { rest, found } = maskNames(s.text, [...allNames, entityName])

    const exclusive = EXCLUSIVE.exec(rest)
    if (exclusive) errors.push(`${n} says "${exclusive[0]}", a claim about completeness or rank that the facts cannot support; reword without it`)
    const absent = ABSENCE.exec(rest)
    if (absent) errors.push(`${n} says "${absent[0]}"; write only about what the facts contain`)

    const amounts = cited.map(f => f.amount).filter((a): a is number => a != null)
    const stated = amountsIn(rest)
    for (const a of stated) {
      if (!amounts.some(x => Math.abs(x - a) < 0.005 || (a >= 1e6 && Math.abs(x - a) / x < 0.005) || Math.round(x) === a)) {
        errors.push(`${n} states $${a.toLocaleString('en-US')}, which none of its cited facts gives`)
      }
    }
    if (amounts.length && amounts.length === cited.length && !stated.length) errors.push(`${n} cites transactions but gives no dollar amount`)

    const dates = cited.map(f => f.date ?? '').filter(Boolean)
    let undated = rest
    for (const m of rest.matchAll(new RegExp(`\\b${MONTH}\\s+(?:(\\d{1,2}),?\\s+)?(\\d{4})\\b`, 'gi'))) {
      const month = `${m[3]}-${String(MONTHS.indexOf(m[1].toLowerCase()) + 1).padStart(2, '0')}`
      const want = m[2] ? `${month}-${m[2].padStart(2, '0')}` : month
      if (!dates.some(d => d.startsWith(want))) errors.push(`${n} says "${m[0]}", which is not the date of any fact it cites`)
      undated = undated.replace(m[0], '')
    }
    const citedText = cited.map(f => f.text).join(' ')
    for (const m of undated.replace(/\$[\d,.]+/g, '').matchAll(/\b(?:19|20)\d{2}\b/g)) {
      if (!dates.some(d => d.startsWith(m[0])) && !citedText.includes(m[0])) errors.push(`${n} says "${m[0]}", a year none of its cited facts has`)
    }

    const citedNames = new Set(cited.flatMap(namesOf).map(key))
    for (const name of found) {
      if (!self.has(key(name)) && !citedNames.has(key(name))) errors.push(`${n} names ${name} but does not cite a fact about them`)
    }
    // A capitalized phrase that is neither a known name nor in the cited text was not supplied.
    const haystack = key(`${citedText} ${entityName}`)
    for (const m of rest.matchAll(/\p{Lu}[\p{L}'-]+(?:\s+(?:(?:of|and|for|the)\s+)?\p{Lu}[\p{L}'-]+)+/gu)) {
      const phrase = m[0].replace(new RegExp(`^(?:In|On|By|The|From|Between|Since|And|During|Through)\\s+|\\b${MONTH}\\b`, 'g'), '').trim()
      if (/\s/.test(phrase) && !haystack.includes(key(phrase))) errors.push(`${n} names "${phrase}", which its cited facts do not mention`)
    }

    const counted = /\b(\d{1,3}|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+(?:[\w-]+\s+){0,2}?(contributions?|donations?|contracts?|grants?|loans?|payments?|expenditures?|donors?|contributors?|recipients?|candidates?|committees?|clients?|organizations?|entities|businesses|companies|articles?)\b/gi
    for (const m of rest.replace(/\$\s?[\d,]+(?:\.\d+)?/g, '$').matchAll(counted)) {
      const w = COUNT_WORDS.indexOf(m[1].toLowerCase())
      const value = w >= 0 ? w : Number(m[1])
      const sides = [new Set(cited.map(f => f.from)).size, new Set(cited.map(f => f.to)).size]
      if (value !== cited.length && !sides.includes(value)) errors.push(`${n} counts "${m[0]}" but cites ${cited.length} fact(s)`)
    }

    // Wording that changes who acted or what the record is.
    if (cited.length && cited.every(f => /'s campaign\b/.test(f.text)) && !/\bcampaigns?\b/i.test(rest)) errors.push(`${n} must name the campaign as the party, as its cited facts do`)
    if (cited.some(f => f.kind === 'lobbied_for') && !/\bregist/i.test(rest)) errors.push(`${n} must say "registered as a lobbyist for"; the record is a registration`)

    if (cited.some(f => /\bgoods or services\b/.test(f.text)) && !/\b(goods|services|in-kind|non-?monetary)\b/i.test(rest)) errors.push(`${n} must say the contribution was goods or services, not money`)

    // One fact, active voice: the actor must come before the party acted on.
    const [f] = cited
    if (cited.length === 1 && f.from && f.to && key(f.from) !== key(f.to) && ['contributed_to', 'spent_with', 'loaned_to', 'lobbied_for', 'awarded_contract', 'awarded_grant'].includes(f.kind ?? '')
      && !/\b(was|were|received|from|by)\b/i.test(rest)) {
      const t = key(s.text), a = t.indexOf(key(f.from)), b = t.indexOf(key(f.to))
      if (a >= 0 && b >= 0 && a > b) errors.push(`${n} reverses who acted: ${f.text}`)
    }
  })

  const money = facts.filter(f => f.amount != null)
  if (money.length) {
    const max = Math.max(...money.map(f => f.amount!))
    const lead = money.filter(f => f.amount === max)
    if (!lead.some(f => sentences.some(s => s.documentIds.includes(f.documentId)))) errors.push(`the summary leaves out this transaction, which it must include: ${lead[0].text}`)
  }
  return errors
}
