import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { createTestDb, type TestDb } from './helpers/pglite'
import { mergeLegacyContributions, refreshRecordUrls, type MergeReport } from '@/lib/ops/csc-repair'
import { recordUrl } from '@/lib/import/sources/csc'
import { SourceLink } from '@/components/documents/SourceLink'

let db: TestDb
let donor: string, recipient: string, other: string
const ids: Record<string, string> = {}
let report: MergeReport

const row = (id: string | number, name: string, date: string, amount: number | string) =>
  ({ _id: id, 'Contributor Name': name, 'Candidate Name': 'Case, Ed', 'Reg No': 'CC1', Date: date, Amount: amount })

async function doc(key: string, source: string, rid: string, raw: Record<string, unknown>, from: string | null) {
  const d = await db.one<{ id: string }>(
    `insert into document(source, source_record_id, doc_type, url, raw, checksum) values ($1,$2,'contribution',$3,$4,$5) returning id`,
    [source, rid, source === 'csc' ? 'https://hicscdata.hawaii.gov/d/jexd-xbcg' : null, JSON.stringify(raw), key])
  await db.query(
    `insert into edge(type, from_id, to_id, from_name_raw, to_name_raw, amount, document_id, match_status) values ('contributed_to',$1,$2,$3,'Case, Ed',$4,$5,$6)`,
    [from, recipient, raw['Contributor Name'], raw.Amount, d!.id, from ? 'matched' : 'review'])
  ids[key] = d!.id
}

beforeAll(async () => {
  db = await createTestDb()
  const ent = async (name: string) => (await db.one<{ id: string }>(`insert into entity(kind, name) values ('person', $1) returning id`, [name]))!.id
  donor = await ent('Lee Lord'); recipient = await ent('Ed Case'); other = await ent('Other Donor')
  // Record 1: three legacy copies, one official row with no donor match.
  for (const n of [1, 2, 3]) await doc(`old1-${n}`, 'hawaii_csc', `contribution:1${n}`, row(1, 'Lord, Lee ', '2012-08-11T10:17:40', 60.38), donor)
  await doc('off1', 'csc', 'jexd-xbcg:row-1', row('row-1', 'Lord, Lee', '2012-08-11T10:17:40.000', '60.38'), null)
  // Record 2: donor respelled by the Commission; the official edge already has its own match, which stays.
  await doc('old2', 'hawaii_csc', 'contribution:2', row(2, 'Smyth, Jo', '2013-01-01T00:00:01', 10), donor)
  await doc('off2', 'csc', 'jexd-xbcg:row-2', row('row-2', 'Smith, Jo', '2013-01-01T00:00:01.000', '10'), other)
  // Record 3: two copies, nothing official.
  for (const n of [1, 2]) await doc(`old3-${n}`, 'hawaii_csc', `contribution:3${n}`, row(3, 'Gone, Al', '2014-01-01T00:00:00', 25), donor)
  // Record 4: the official row was matched to a similarly named company; the legacy match is right.
  await doc('old4', 'hawaii_csc', 'contribution:4', row(4, 'Willow Plaza LLC', '2015-01-01T00:00:00', 5), donor)
  await doc('off4', 'csc', 'jexd-xbcg:row-4', row('row-4', 'Willow Plaza LLC', '2015-01-01T00:00:00.000', '5'), other)
  await db.query(`insert into summary(entity_id, body, cites, author, status, tier) values ($1, 'A [1] B [2]', $2::uuid[], 't', 'draft', 'paid')`, [donor, [ids['old1-2'], ids.off2]])
  report = await db.transaction(tx => mergeLegacyContributions(tx))
})
afterAll(async () => { await db.end() })

describe('mergeLegacyContributions', () => {
  it('reports what it did', () => {
    expect(report).toEqual({ legacyDocuments: 7, legacyRecords: 4, paired: 3, keptUnverified: 1, donorsMovedToOfficial: 1, donorsCorrected: 1, recipientsMovedToOfficial: 0, documentsRemoved: 6 })
  })
  it('leaves one edge per contribution and keeps the donor on the official record', async () => {
    const e = await db.many<{ document_id: string; from_id: string; match_status: string }>(`select document_id, from_id, match_status from edge order by start_date nulls last, amount desc`)
    expect(e).toHaveLength(4)
    expect(e.find(x => x.document_id === ids.off4)).toMatchObject({ from_id: donor })
    expect(e.find(x => x.document_id === ids.off1)).toMatchObject({ from_id: donor, match_status: 'matched' })
    expect(e.find(x => x.document_id === ids.off2)).toMatchObject({ from_id: other })
  })
  it('keeps a record with no official counterpart once, without a link', async () => {
    const d = await db.many<{ url: string | null }>(`select url from document where source = 'hawaii_csc'`)
    expect(d).toEqual([{ url: null }])
  })
  it('repoints citations without moving them', async () => {
    expect((await db.one<{ cites: string[] }>(`select cites from summary`))!.cites).toEqual([ids.off1, ids.off2])
  })
  it('changes nothing on a second run', async () => {
    const again = await db.transaction(tx => mergeLegacyContributions(tx))
    expect(again).toMatchObject({ legacyRecords: 1, paired: 0, documentsRemoved: 0, donorsMovedToOfficial: 0 })
  })
})

describe('refreshRecordUrls', () => {
  it('links records found in the live data and clears the rest', async () => {
    const good = recordUrl('jexd-xbcg', 'contribution', row('row-1', 'Lord, Lee', '2012-08-11T10:17:40.000', '60.38'))!
    const r = await refreshRecordUrls(db, new Map([['jexd-xbcg', new Set([good])]]), 1)
    expect(r).toEqual({ checked: 3, changed: 3, linked: 1, unverified: { 'jexd-xbcg': 2 } })
    expect(await db.one(`select url from document where id = $1`, [ids.off1])).toEqual({ url: good })
    expect(await db.one(`select url from document where id = $1`, [ids.off2])).toEqual({ url: null })
  })
})

describe('SourceLink', () => {
  it('links a verifiable record and flags one without a link', () => {
    expect(SourceLink({ url: 'https://x.test/1', source: 'csc' }).props.href).toBe('https://x.test/1')
    expect(JSON.stringify(SourceLink({ url: null, source: 'hawaii_csc' }))).toContain('(unverified)')
  })
})
