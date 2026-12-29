import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { createTestDb, type TestDb } from './helpers/pglite'
import { parseCscRecord } from '@/lib/import/sources/csc'
import { repairAwardRecipients, repairInKindFlags, repairLegacyLobbyistDates } from '@/lib/ops/match-repair'

let db: TestDb
const id: Record<string, string> = {}
let n = 0

const org = async (key: string, name: string, uei: string | null, mergedInto: string | null = null) => {
  id[key] = (await db.one<{ id: string }>(`insert into entity(kind, name, identifiers, merged_into_id, attributes) values ('org',$1,$2,$3,$4) returning id`,
    [name, JSON.stringify(uei ? { uei, ein: `ein-${key}` } : {}), mergedInto, JSON.stringify({ slug: key })]))!.id
}
const award = async (name: string, uei: string | null, to: string) => {
  const d = await db.one<{ id: string }>(`insert into document(source, doc_type, raw, checksum) values ('usaspending','contract',$1,$2) returning id`,
    [JSON.stringify({ 'Recipient UEI': uei, 'Recipient Name': name }), `mr${n++}`])
  await db.query(`insert into edge(type, from_id, to_id, to_name_raw, amount, document_id, match_status) values ('awarded_contract',$1,$2,$3,5,$4,'matched')`, [id.agency, to, name, d!.id])
}
const recipientOf = (name: string) => db.many<{ name: string; uei: string | null }>(
  `select distinct f.name, f.identifiers ->> 'uei' as uei from edge e join entity f on f.id = e.to_id where e.to_name_raw = $1`, [name])

beforeAll(async () => {
  db = await createTestDb()
  await org('agency', 'Department of Samples', null)
  // Alpha's profile took every award whose UEI digits are 57, and ended with Beta's UEI.
  await org('alpha', 'ALPHA ASSOCIATES, INC.', 'BB5BBBBBBBB7')
  await org('gamma', 'Gamma Supply LLC', null)
  await org('delta', 'Delta Corp', 'DD1')
  await org('oldEps', 'Epsilon Old Name', null, null)
  await org('eps', 'Epsilon', null)
  await db.query(`update entity set merged_into_id = $1 where id = $2`, [id.eps, id.oldEps])
  await org('other', 'Zeta', 'FROM-ELSEWHERE')
  await award('ALPHA ASSOCIATES, INC.', 'AA5AAAAAAAA7', id.alpha)
  await award('BETA MOVERS, INC', 'BB5BBBBBBBB7', id.alpha)
  await award('BETA MOVERS, INC', 'BB5BBBBBBBB7', id.alpha)
  await award('GAMMA SUPPLY, LLC', 'GG5GGGGGGGG7', id.alpha)
  await award('DELTA CORP', 'DD1', id.delta)
  await award('EPSILON OLD NAME', 'EE1', id.alpha)
  await award('ZETA', 'ZZ9', id.alpha)
  // One company, five UEIs, no profile yet: more than the slugs createEntity can try.
  for (const u of ['U1', 'U2', 'U2', 'U3', 'U4', 'U5']) await award('Sample University', u, id.alpha)
  await award('No Id Vendor', null, id.alpha)
  const l = await db.one<{ id: string }>(`insert into document(source, doc_type, doc_date, raw, checksum) values ('hawaii_ethics','filing','2015-01-01',$1,'lob') returning id`,
    [JSON.stringify({ 'Registration Date': '1/26/2015', 'Termination Date': '6/8/2015' })])
  await db.query(`insert into edge(type, from_name_raw, to_id, start_date, end_date, document_id, match_status) values ('lobbied_for','Example, Ann',$1,'2015-01-01','2016-12-31',$2,'review')`, [id.alpha, l!.id])
})
afterAll(async () => { await db.end() })

describe('repairAwardRecipients', () => {
  it('attaches every award to the company its record names', async () => {
    const r = await db.transaction(tx => repairAwardRecipients(tx))
    expect(r).toEqual({ awards: 13, recipients: 7, awardsMoved: 11, profilesCorrected: 1, profilesCreated: 3, ueisCorrected: 1 })
    expect(await recipientOf('ALPHA ASSOCIATES, INC.')).toEqual([{ name: 'ALPHA ASSOCIATES, INC.', uei: 'AA5AAAAAAAA7' }])
    expect(await recipientOf('BETA MOVERS, INC')).toEqual([{ name: 'BETA MOVERS, INC', uei: 'BB5BBBBBBBB7' }])
    expect(await recipientOf('GAMMA SUPPLY, LLC')).toEqual([{ name: 'Gamma Supply LLC', uei: 'GG5GGGGGGGG7' }])
    expect(await recipientOf('DELTA CORP')).toEqual([{ name: 'Delta Corp', uei: 'DD1' }])
    expect(await recipientOf('EPSILON OLD NAME')).toEqual([{ name: 'Epsilon', uei: 'EE1' }])
    expect(await recipientOf('Sample University')).toEqual([{ name: 'Sample University', uei: 'U2' }])
    expect(await recipientOf('ZETA')).toEqual([{ name: 'ZETA', uei: 'ZZ9' }])
  })
  it('keeps other identifiers and leaves awards without a UEI alone', async () => {
    expect((await db.one<{ identifiers: Record<string, string> }>(`select identifiers from entity where id = $1`, [id.alpha]))!.identifiers).toEqual({ ein: 'ein-alpha', uei: 'AA5AAAAAAAA7' })
    expect((await db.one<{ uei: string }>(`select identifiers ->> 'uei' as uei from entity where id = $1`, [id.other]))!.uei).toBe('FROM-ELSEWHERE')
    expect((await recipientOf('No Id Vendor'))[0].name).toBe('ALPHA ASSOCIATES, INC.')
  })
  it('changes nothing on a second run', async () => {
    expect(await db.transaction(tx => repairAwardRecipients(tx))).toMatchObject({ awardsMoved: 0, profilesCreated: 0, ueisCorrected: 0 })
  })
})

describe('repairLegacyLobbyistDates', () => {
  it('uses the dates in the source record, once', async () => {
    expect(await db.transaction(tx => repairLegacyLobbyistDates(tx))).toBe(1)
    expect(await db.one(`select e.start_date::text s, e.end_date::text t, d.doc_date::text dd from edge e join document d on d.id = e.document_id where e.type = 'lobbied_for'`))
      .toEqual({ s: '2015-01-26', t: '2015-06-08', dd: '2015-01-26' })
    expect(await db.transaction(tx => repairLegacyLobbyistDates(tx))).toBe(0)
  })
})

describe('repairInKindFlags', () => {
  it('marks gifts of goods or services, and new imports read the flag', async () => {
    const raw = (v: string) => ({ _id: v, 'Contributor Name': 'Farm LLC', 'Candidate Name': 'Alpha, Pat', Amount: '750', 'Non-Monetary (Yes or No)': v })
    for (const v of ['Y', 'N']) {
      const d = await db.one<{ id: string }>(`insert into document(source, doc_type, raw, checksum) values ('csc','contribution',$1,$2) returning id`, [JSON.stringify(raw(v)), `ik${v}`])
      await db.query(`insert into edge(type, from_name_raw, amount, attributes, document_id, match_status) values ('contributed_to',$1,750,'{"non_monetary":false,"office":"Mayor"}',$2,'review')`, [v, d!.id])
      expect(parseCscRecord('contribution', raw(v))!.attributes.non_monetary).toBe(v === 'Y')
    }
    expect(await db.transaction(tx => repairInKindFlags(tx))).toBe(1)
    expect((await db.one<{ attributes: unknown }>(`select attributes from edge where from_name_raw = 'Y'`))!.attributes).toEqual({ non_monetary: true, office: 'Mayor' })
    expect(await db.transaction(tx => repairInKindFlags(tx))).toBe(0)
  })
})
