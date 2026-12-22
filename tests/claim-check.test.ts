import { describe, it, expect } from 'vitest'
import { checkClaims } from '@/lib/ai/claim-check'
import { splitSentences } from '@/lib/ai/citations'
import { edgeToFact, edgesToFacts } from '@/lib/ai/profile-facts'
import { selectFacts, summaryTask, SUMMARY_RULES } from '@/lib/ai/summary-batch'
import type { EdgeView } from '@/lib/analytics/types'

const f = (documentId: string, from: string, to: string, amount: number | null, date: string, kind = 'contributed_to') =>
  ({ documentId, from, to, amount, date, kind, names: [from, to], text: `${from} ${kind} ${to} ${amount ?? ''} (${date}).` })
const facts = [
  f('a', 'Example Coalition', 'Pat Alpha', 2000, '2025-11-03'),
  f('b', 'Example Coalition', 'Lee Beta', 500, '2025-10-02'),
  f('c', 'First Sample Bank', 'Example Coalition', 100, '2022-03-10'),
]
const check = (text: string, documentIds: string[], extra = true) =>
  checkClaims([{ text, documentIds }, ...(extra && !documentIds.includes('a') ? [{ text: 'Example Coalition contributed $2,000 to Pat Alpha in November 2025.', documentIds: ['a'] }] : [])], facts, 'Example Coalition')

describe('checkClaims', () => {
  it('accepts sentences that match their facts', () => {
    expect(check('Example Coalition contributed $2,000 to Pat Alpha on November 3, 2025.', ['a'])).toEqual([])
    expect(check('Example Coalition gave $2,000 to Pat Alpha in November 2025 and $500 to Lee Beta in October 2025.', ['a', 'b'])).toEqual([])
    expect(check('First Sample Bank contributed $100 to Example Coalition in March 2022.', ['c'])).toEqual([])
    expect(check('Example Coalition received $100 from First Sample Bank in 2022.', ['c'])).toEqual([])
  })
  it('rejects completeness, rank and absence claims, but not the same words inside a name', () => {
    expect(check('The facts show only that First Sample Bank contributed $100 in March 2022.', ['c']).join()).toMatch(/"only".*"The facts"/)
    expect(check('Example Coalition gave its largest contribution, $2,000, to Pat Alpha.', ['a']).join()).toMatch(/largest/)
    expect(check('Records do not document lobbying by Example Coalition, which gave $500 to Lee Beta.', ['b']).join()).toMatch(/do not document/)
  })
  it('rejects amounts, dates, names and counts the cited facts do not have', () => {
    expect(check('Example Coalition contributed $750 to Lee Beta.', ['b']).join()).toMatch(/\$750/)
    expect(check('Example Coalition contributed $500 to Lee Beta in May 2024.', ['b']).join()).toMatch(/May 2024/)
    expect(check('Example Coalition contributed $500 to Lee Beta in 2019.', ['b']).join()).toMatch(/2019/)
    expect(check('Example Coalition contributed $500 to Pat Alpha.', ['b'], false).join()).toMatch(/names Pat Alpha but does not cite/)
    expect(check('Example Coalition contributed $500 to Robin Gamma.', ['b']).join()).toMatch(/Robin Gamma/)
    expect(check('Example Coalition made five contributions, including $500 to Lee Beta.', ['b']).join()).toMatch(/counts/)
  })
  it('requires amounts for transactions and the highest transaction in the summary', () => {
    expect(check('Example Coalition contributed to Lee Beta.', ['b']).join()).toMatch(/no dollar amount/)
    expect(check('Example Coalition contributed $500 to Lee Beta.', ['b'], false).join()).toMatch(/leaves out.*Pat Alpha/)
  })
  it('rejects a reversed relationship', () => {
    expect(check('Lee Beta contributed $500 to Example Coalition.', ['b']).join()).toMatch(/reverses who acted/)
  })
})

describe('sentence splitting', () => {
  it('does not break on initials or company suffixes', () => {
    expect(splitSentences('Gordon M. Example lobbied for GLEN/MAR SAMPLE, INC. in 2019.')).toHaveLength(1)
    expect(splitSentences('A Corp. [D1] It gave money. [D2]')).toHaveLength(2)
    expect(splitSentences('One thing happened. Another followed.')).toHaveLength(2)
  })
})

describe('facts', () => {
  const edge = (o: Partial<EdgeView>) => ({ id: 'e', type: 'awarded_contract', document_id: 'd1', from_id: 'x', to_id: 'y', from_name: 'Dept', to_name: 'Acme', amount: '2382472.83', start_date: '2015-06-11', ...o }) as unknown as EdgeView
  it('writes amounts and dates in plain form, also when the driver returns a Date', () => {
    const text = 'Dept awarded a $2,382,472.83 contract to Acme (June 11, 2015).'
    expect(edgeToFact(edge({}), 'y')).toMatchObject({ text, date: '2015-06-11', amount: 2382472.83 })
    expect(edgeToFact(edge({ start_date: new Date(2015, 5, 11) as unknown as string }), 'y')).toMatchObject({ text, date: '2015-06-11' })
  })
  it('counts one public record imported twice as one fact', () => {
    expect(edgesToFacts([edge({ doc_url: 'https://x.test/1' }), edge({ document_id: 'd2', doc_url: 'https://x.test/1' })], 'y')).toHaveLength(1)
    expect(edgesToFacts([edge({ doc_url: null }), edge({ document_id: 'd2', doc_url: null })], 'y')).toHaveLength(2)
  })
  it('puts the highest amounts first and keeps room for facts without money', () => {
    const money = Array.from({ length: 80 }, (_, i) => ({ documentId: `m${i}`, text: '', kind: 'contributed_to', amount: i }))
    const roles = Array.from({ length: 40 }, (_, i) => ({ documentId: `r${i}`, text: '', kind: 'officer_of', amount: null }))
    const picked = selectFacts([...money, ...roles], 60)
    expect(picked).toHaveLength(60)
    expect(picked.filter(x => x.kind === 'officer_of')).toHaveLength(30)
    expect(picked.find(x => x.kind === 'contributed_to')!.amount).toBe(79)
  })
  it('asks only for topics the facts cover', () => {
    expect(summaryTask({ kind: 'org', name: 'Acme' }, facts)).toBe('Write a concise, neutral profile summary of the organization Acme. Cover political contributions.')
    expect(SUMMARY_RULES.join(' ')).toMatch(/Never mention missing information/)
  })
})
