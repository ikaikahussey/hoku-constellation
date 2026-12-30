import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { createTestDb, type TestDb } from './helpers/pglite'
import { TOPICS, getTopic, topicRegex } from '@/lib/topics/topics'
import { latestSession, listNewsStories, topicActors, topicArticleIds, topicBills, topicCounts, topicLegislators, topicMoney, topicSessions } from '@/lib/db/queries'

let db: TestDb
const housing = getTopic('housing')!
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

beforeAll(async () => {
  db = await createTestDb()
  await db.exec(`
    insert into entity (id, kind, name, identifiers, attributes) values
      ('${id(1)}', 'person', 'Ana Lead', '{}', '{"slug":"ana-lead"}'),
      ('${id(2)}', 'person', 'Ben Second', '{}', '{"slug":"ben-second"}'),
      ('${id(3)}', 'org', 'Honolulu Civil Beat', '{}', '{"slug":"civil-beat"}'),
      ('${id(11)}', 'bill', 'HB1 (2026)', '{"measure":"2026:HB1"}', '{"measure_number":"HB1","measure_type":"HB","session":"2026","title":"RELATING TO HOUSING.","current_status":"Act 012, on 05/01/2026"}'),
      ('${id(12)}', 'bill', 'HB2 (2026)', '{"measure":"2026:HB2"}', '{"measure_number":"HB2","measure_type":"HB","session":"2026","title":"RELATING TO BED BUGS.","description":"Requires landlords to act.","current_status":"Referred to CPC."}'),
      ('${id(13)}', 'bill', 'HB3 (2026)', '{"measure":"2026:HB3"}', '{"measure_number":"HB3","measure_type":"HB","session":"2026","title":"RELATING TO PARENTS.","description":"Concerns parental consent.","current_status":"Referred to JHA."}'),
      ('${id(14)}', 'bill', 'GM4 (2026)', '{"measure":"2026:GM4"}', '{"measure_number":"GM4","measure_type":"GM","session":"2026","title":"Submitting the housing report."}'),
      ('${id(16)}', 'bill', 'SCR6 (2026)', '{"measure":"2026:SCR6"}', '{"measure_number":"SCR6","measure_type":"SCR","session":"2026","title":"URGING A BAN ON THE SALE OR RENTAL OF BODYBOARDS."}'),
      ('${id(15)}', 'bill', 'SB5 (2025)', '{"measure":"2025:SB5"}', '{"measure_number":"SB5","measure_type":"SB","session":"2025","title":"RELATING TO RENTAL HOUSING."}');
    insert into document (id, source, source_record_id, doc_type, title, doc_date, checksum, raw) values
      ('${id(21)}', 'capitol_measures', '2026:HB1', 'measure', 'HB1', '2026-01-20', repeat('a', 64), '{"statusHistory":[{"date":"2026-01-20","text":"x"},{"date":"2026-05-01","text":"y"}]}'),
      ('${id(22)}', 'capitol_measures', '2026:HB2', 'measure', 'HB2', '2026-01-21', repeat('b', 64), '{"statusHistory":[{"date":"2026-06-01","text":"y"}]}'),
      ('${id(31)}', 'news', 'n1', 'article', 'Affordable housing plan advances', '2026-12-20', repeat('c', 64), '{"outlet":"civil_beat","outlet_name":"Honolulu Civil Beat"}'),
      ('${id(32)}', 'news', 'n2', 'article', 'Affordable housing in Georgia', '2026-12-20', repeat('d', 64), '{"outlet":"kitv","outlet_name":"KITV"}'),
      ('${id(33)}', 'news', 'n3', 'article', 'Letter: Affordable housing now', '2026-12-20', repeat('e', 64), '{"outlet":"kitv","outlet_name":"KITV"}'),
      ('${id(34)}', 'news', 'n4', 'article', 'Surf contest', '2026-12-20', repeat('f', 64), '{"outlet":"kitv","outlet_name":"KITV"}'),
      ('${id(41)}', 'csc', 'c1', 'contribution', 'c', '2024-01-01', repeat('1', 64), '{}'),
      ('${id(42)}', 'csc', 'c2', 'contribution', 'c', '2018-01-01', repeat('2', 64), '{}');
    insert into edge (document_id, type, from_id, to_id, from_name_raw, to_name_raw, role, amount, start_date, match_status) values
      ('${id(21)}', 'sponsored', '${id(1)}', '${id(11)}', 'LEAD', 'HB1', 'introducer', null, null, 'matched'),
      ('${id(21)}', 'sponsored', '${id(2)}', '${id(11)}', 'SECOND', 'HB1', 'co-introducer', null, null, 'matched'),
      ('${id(22)}', 'sponsored', '${id(2)}', '${id(12)}', 'SECOND', 'HB2', 'co-introducer', null, null, 'matched'),
      ('${id(31)}', 'mentioned_in', '${id(1)}', null, 'Ana Lead', null, 'subject', null, null, 'matched'),
      ('${id(31)}', 'mentioned_in', '${id(3)}', null, 'Honolulu Civil Beat', null, 'mention', null, null, 'matched'),
      ('${id(32)}', 'mentioned_in', null, null, 'Someone', null, 'mention', null, null, 'unmatched'),
      ('${id(33)}', 'mentioned_in', '${id(1)}', null, 'Ana Lead', null, 'mention', null, null, 'matched'),
      ('${id(34)}', 'mentioned_in', '${id(2)}', null, 'Ben Second', null, 'mention', null, null, 'matched'),
      ('${id(41)}', 'contributed_to', '${id(2)}', '${id(1)}', 'b', 'a', null, 500, '2024-01-01', 'matched'),
      ('${id(42)}', 'contributed_to', '${id(2)}', '${id(1)}', 'b', 'a', null, 900, '2018-01-01', 'matched');
  `)
})
afterAll(async () => { await db.end() })

describe('topic list', () => {
  it('has unique slugs and patterns Postgres accepts', async () => {
    expect(new Set(TOPICS.map(t => t.slug)).size).toBe(TOPICS.length)
    for (const t of TOPICS) {
      const r = await db.one<{ a: boolean; b: boolean }>(`select '' ~* $1 a, '' ~* $2 b`, [topicRegex(t.billTitle), topicRegex(t.phrases)])
      expect(r, t.slug).toEqual({ a: false, b: false })
    }
  })
})

describe('topic queries', () => {
  it('finds bills by title or description, whole words only, without governor’s messages or loose resolution titles', async () => {
    expect(await topicSessions(db, housing)).toEqual([{ session: '2026', bills: 2, laws: 1 }, { session: '2025', bills: 1, laws: 0 }])
    const bills = await topicBills(db, housing, '2026')
    expect(bills.map(b => [b.measure, b.last_action, b.became_law])).toEqual([['HB2', '2026-06-01', false], ['HB1', '2026-05-01', true]])
    expect((await topicBills(db, housing, '2026', { lawsOnly: true })).map(b => b.measure)).toEqual(['HB1'])
  })
  it('ranks introducers by measures led, then total', async () => {
    expect((await topicLegislators(db, housing, '2026')).map(l => [l.name, l.lead, l.total])).toEqual([['Ana Lead', 1, 1], ['Ben Second', 0, 2]])
  })
  it('keeps news that names a tracked entity, and drops letters and the outlet itself', async () => {
    const ids = await topicArticleIds(db, housing, '2026-07-01')
    expect(ids).toEqual([id(31)])
    expect((await topicActors(db, ids)).map(a => a.name)).toEqual(['Ana Lead'])
    expect((await listNewsStories(db, { articleIds: ids })).rows.map(s => s.headline)).toEqual(['Affordable housing plan advances'])
    expect(await topicActors(db, [])).toEqual([])
  })
  it('sums contributions both ways since the date', async () => {
    const m = await topicMoney(db, [id(1), id(2)], '2022-01-01')
    expect(m.get(id(1))).toEqual({ given: 0, received: 500 })
    expect(m.get(id(2))).toEqual({ given: 500, received: 0 })
  })
  it('counts every topic for the index', async () => {
    const session = await latestSession(db)
    expect(session).toBe('2026')
    const counts = await topicCounts(db, session, new Date('2026-12-30T00:00:00Z'))
    expect(counts).toHaveLength(TOPICS.length)
    expect(counts.find(c => c.slug === 'housing')).toEqual({ slug: 'housing', bills: 2, articles: 1 })
    expect(counts.find(c => c.slug === 'water')).toEqual({ slug: 'water', bills: 0, articles: 0 })
  })
})
