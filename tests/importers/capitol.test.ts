import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { createTestDb, type TestDb } from '../helpers/pglite'
import * as measures from '@/lib/import/sources/capitol-measures'
import * as testimony from '@/lib/import/sources/capitol-testimony'
import { memberNames, resolveMember, rosterSurnames } from '@/lib/import/sources/capitol-roster'
import { _setRobotsForTests } from '@/lib/import/http'
import { runTwice, edgesFor } from './_harness'

const fx = (f: string) => readFileSync(new URL(`../../lib/import/sources/__fixtures__/${f}`, import.meta.url), 'utf8')
let db: TestDb
beforeAll(async () => { db = await createTestDb() })
afterAll(async () => { await db.end() })

describe('capitol_measures parser', () => {
  it('extracts measure codes from a session list page', () => {
    expect(measures.parseMeasureList(fx('capitol-list.html'))).toEqual(['SB1234', 'HB567'])
  })
  it('parses a measure page: title, introducers, status history, referral', () => {
    const m = measures.parseMeasurePage(fx('capitol-measure.html'), '2026', 'https://x/SB1234')!
    expect(m).toMatchObject({ measure: 'SB1234', session: '2026', chamber: 'S', measureType: 'SB', title: 'RELATING TO ENERGY.', currentReferral: 'EET, CPN', companion: 'HB567', introducedDate: '2026-01-17' })
    expect(m.introducers).toEqual(['WAKAI', 'LEE, C.', 'Nishihara'])
    expect(m.statusHistory.map(h => h.text)).toEqual(['Introduced.', 'Passed First Reading.', 'Referred to EET, CPN.']) // page lists newest first
    expect(m.currentStatus).toBe('Referred to EET, CPN.')
  })
  it('keeps empty fields empty instead of reading the next row', () => {
    const html = fx('capitol-measure.html').replace(/(introducerLabel_0">|companionLabel_0">)[\s\S]*?<\/span>/g, '$1</span>')
    expect(measures.parseMeasurePage(html, '2026', 'x')).toMatchObject({ introducers: [], companion: null })
  })
  it('rejects a page that is not a status page', () => {
    expect(measures.parseMeasurePage('<html><h1>Report Title</h1><p>HB1000 bill text</p></html>', '2026', 'x')).toBeNull()
  })
  it('names introducers only from the chamber roster of that session', () => {
    expect(memberNames('LEE, C.', 'S', '2027')).toContain('Chris Lee')
    expect(memberNames('LEE, M.', 'H', '2027')).toContain('Mike Lee')
    expect(memberNames('LEE, M.', 'S', '2027')).toEqual([])
    expect(memberNames('Kusch', 'H', '2026')).toEqual(['Matthias Kusch'])
    expect(memberNames('SAYAMA', 'H', '2026')).toEqual(['Jackson Sayama'])
    expect(memberNames('SAYAMA', 'H', '2027')).toEqual([])
    expect(memberNames('SAYAMA', 'S', '2027')).toEqual(['Jackson Sayama'])
    expect(memberNames('constructor', 'H', '2027')).toEqual([])
  })
  it('credits a bill only to members of the Legislature that considered it', () => {
    expect(memberNames('BELATTI', 'H', '2026')).toContain('Della Belatti')
    expect(memberNames('BELATTI', 'H', '2027')).toEqual([])
    expect(memberNames('AIU', 'H', '2026')).toEqual([]) // took office for 2027
    expect(memberNames('RHOADS', 'S', '2026')).toEqual(['Karl Rhoads'])
    expect(memberNames('RHOADS', 'S', '2027')).toEqual([])
    for (const s of ['2024', '2029', '']) expect(memberNames('NAKAMURA', 'H', s)).toEqual([])
    // Full chambers; 2025–2026 has extras from mid-term appointments: House 2 extra, Senate 1.
    expect([rosterSurnames('H', '2027').length, rosterSurnames('S', '2027').length]).toEqual([51, 25])
    expect([rosterSurnames('H', '2026').length, rosterSurnames('S', '2026').length]).toEqual([53, 26])
  })
})

describe('capitol_measures fetching', () => {
  const page = fx('capitol-measure.html')
  const withList = async (session: string, list: string[]) => {
    const d = await createTestDb()
    await d.query(`insert into import_cursor(source, metadata) values ('capitol_measures', jsonb_build_object('measure_list', $1::jsonb))`, [JSON.stringify({ session, at: new Date().toISOString(), measures: list })])
    return d
  }
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); _setRobotsForTests(measures.DATA_BASE, null) })
  const stub = (respond: (url: string) => Response) => {
    vi.stubEnv('HOKU_INGEST_CACHE', '0')
    _setRobotsForTests(measures.DATA_BASE, { allow: ['/'], disallow: [] })
    const urls: string[] = []
    vi.stubGlobal('fetch', async (u: string | URL) => { urls.push(String(u)); return respond(String(u)) })
    return urls
  }
  it('reads status pages from the data host and skips stored pages of a past session', async () => {
    const d = await withList('2020', ['SB1234'])
    const urls = stub(() => new Response(page))
    const opts = { params: { session: '2020' }, log: () => {} }
    expect(await measures.importBatch(d, 0, 25, opts)).toMatchObject({ documents: 1, errors: 0, done: true, nextOffset: 1 })
    expect(urls).toEqual(['https://data.capitol.hawaii.gov/session/measure_indiv.aspx?billtype=SB&billnumber=1234&year=2020'])
    await measures.importBatch(d, 0, 25, opts)
    expect(urls).toHaveLength(1)
    await d.end()
  })
  it('stops without moving on when the site refuses pages, but passes measures that have no page', async () => {
    const d = await withList('2020', ['HB1', 'HB2', 'HB3', 'HB4', 'HB5', 'HB6'])
    const opts = { params: { session: '2020' }, log: () => {} }
    const urls = stub(() => new Response('blocked', { status: 403 }))
    await expect(measures.importBatch(d, 0, 25, opts)).rejects.toThrow(/4 measure pages failed in a row/)
    expect(urls).toHaveLength(4)
    stub(() => new Response('<h2>Measure Not Found</h2>'))
    expect(await measures.importBatch(d, 0, 25, opts)).toMatchObject({ documents: 0, errors: 6, done: true, nextOffset: 6 })
    await d.end()
  }, 30_000)
})

describe('capitol_measures importer', () => {
  it('links introducers to officeholders, creates missing members, leaves unknown surnames for review; idempotent', async () => {
    await db.query(`insert into entity (kind, name, aliases, attributes) values
      ('person', 'Glenn Wakai', '{}', '{"slug":"glenn-wakai","entity_types":["person","elected_official"]}'),
      ('person', 'Miki Wakai', '{}', '{"slug":"miki-wakai","entity_types":["person","donor"]}')`)
    const m = measures.parseMeasurePage(fx('capitol-measure.html'), '2026', 'https://x/SB1234')!
    const r = await runTwice(db, measures, [m], { session: '2026' })
    expect(r.edges).toBe(3)
    expect(r.entitiesCreated).toBe(2) // the bill and Senator Lee
    const bill = await db.one<{ attributes: Record<string, unknown>; identifiers: Record<string, string> }>(`select attributes, identifiers from entity where kind = 'bill'`)
    expect(bill?.identifiers.measure).toBe('2026:SB1234')
    expect(bill?.attributes).toMatchObject({ measure_number: 'SB1234', session: '2026', current_status: 'Referred to EET, CPN.' })
    const edges = await edgesFor(db, 'capitol_measures')
    const wakai = await db.one<{ id: string }>(`select id from entity where name = 'Glenn Wakai'`)
    expect(edges.find(e => e.from_name_raw === 'WAKAI')).toMatchObject({ role: 'introducer', match_status: 'matched', from_id: wakai!.id })
    expect(edges.find(e => e.from_name_raw === 'LEE, C.')).toMatchObject({ role: 'co-introducer', match_status: 'matched' })
    expect(edges.find(e => e.from_name_raw === 'Nishihara')).toMatchObject({ match_status: 'review', from_id: null })
  })
  it('sends a donor who shares a member’s name to review instead of linking or duplicating', async () => {
    await db.query(`insert into entity (kind, name, aliases, attributes) values ('person', 'Daisy Hartsfield', '{}', '{"slug":"daisy-hartsfield","entity_types":["person","donor"]}')`)
    expect(await resolveMember(db, 'HARTSFIELD', 'H', '2027')).toMatchObject({ entityId: null, status: 'review', created: false })
  })
  it('links a member who is so far only a registered candidate, ahead of a same-named donor', async () => {
    await db.query(`insert into entity (kind, name, aliases, attributes) values
      ('person', 'Mae Patricia La Chica', '{}', '{"slug":"mae-patricia-la-chica","entity_types":["person","candidate"]}'),
      ('person', 'Trish La Chica', '{}', '{"slug":"trish-la-chica","entity_types":["person","donor"]}')`)
    const id = (await db.one<{ id: string }>(`select id from entity where name = 'Mae Patricia La Chica'`))!.id
    expect(await resolveMember(db, 'LA CHICA', 'H', '2027')).toMatchObject({ entityId: id, status: 'matched' })
    expect(memberNames('GEDEON', 'H', '2026')).toEqual(['Joe Gedeon'])
    expect(memberNames('GEDEON', 'H', '2027')).toEqual([])
  })
  it('completes stored bills once a member becomes known, and leaves unknown surnames alone', async () => {
    const d = await createTestDb()
    const run = (records: measures.MeasureParsed[]) => measures.importBatch(d, 0, 10, { pageSource: async () => ({ records, done: true }) as never, log: () => {} })
    await d.query(`insert into entity (kind, name, aliases, attributes) values ('person', 'Daisy Hartsfield', '{}', '{"slug":"daisy-hartsfield","entity_types":["person","donor"]}')`)
    const m = { ...measures.parseMeasurePage(fx('capitol-measure.html'), '2026', 'x')!, measure: 'HB9', measureType: 'HB', chamber: 'H' as const, introducers: ['HARTSFIELD', 'NOBODY'] }
    await run([m])
    const status = async () => Object.fromEntries((await d.many<{ r: string; s: string; f: string | null }>(`select from_name_raw r, match_status s, from_id f from edge`)).map(e => [e.r, [e.s, !!e.f]]))
    expect(await status()).toEqual({ HARTSFIELD: ['review', false], NOBODY: ['review', false] })
    await d.query(`update entity set attributes = jsonb_set(attributes, '{entity_types}', '["person","candidate"]') where name = 'Daisy Hartsfield'`)
    await run([])
    expect(await status()).toEqual({ HARTSFIELD: ['matched', true], NOBODY: ['review', false] })
    await d.end()
  })
  it('re-import with changed status updates the bill without duplicating', async () => {
    const m = measures.parseMeasurePage(fx('capitol-measure.html'), '2026', 'https://x/SB1234')!
    m.statusHistory.push({ date: '2026-02-10', chamber: 'S', text: 'Passed Second Reading.' })
    m.currentStatus = 'Passed Second Reading.'
    await measures.importBatch(db, 0, 10, { pageSource: async () => ({ records: [m], done: true }) as never, params: { session: '2026' } })
    const bills = await db.many<{ attributes: Record<string, unknown> }>(`select attributes from entity where kind = 'bill'`)
    expect(bills).toHaveLength(1)
    expect(bills[0].attributes.current_status).toBe('Passed Second Reading.')
    expect(await db.many(`select 1 from document where source = 'capitol_measures'`)).toHaveLength(1) // same source_record_id → updated in place
  })
})

describe('capitol_testimony parser', () => {
  it('splits a packet into testifiers with position and organization', () => {
    const t = testimony.parseTestifiers(fx('testimony-packet.txt'))
    const by = Object.fromEntries(t.map(x => [x.name, x]))
    expect(Object.keys(by).sort()).toEqual(['Jim Kelly', 'Melissa Miyashiro', 'Keoni Alana', 'Micah Munekata'].sort())
    expect(by['Jim Kelly']).toMatchObject({ org: 'Hawaiian Electric Company, Inc.', position: 'support', isOrg: false })
    expect(by['Melissa Miyashiro']).toMatchObject({ org: 'Blue Planet Foundation', position: 'support' })
    expect(by['Keoni Alana']).toMatchObject({ org: null, position: 'oppose', isOrg: false })
    expect(by['Micah Munekata']).toMatchObject({ org: 'Ulupono Initiative', position: 'comment' })
  })
  it('extracts packet links with committee and hearing date', () => {
    const links = testimony.parseTestimonyLinks(`<a href="/sessions/session2026/Testimony/SB1234_TESTIMONY_EET_02-04-26_.PDF">Testimony</a><a href="/x.pdf">other</a>`)
    expect(links).toEqual([{ url: 'https://data.capitol.hawaii.gov/sessions/session2026/Testimony/SB1234_TESTIMONY_EET_02-04-26_.PDF', committee: 'EET', hearingDate: '2026-02-04' }])
  })
})

describe('capitol_testimony importer', () => {
  it('writes testified_on edges per testifier and reuses the bill entity', async () => {
    await db.query(`insert into entity (kind, name, aliases) values ('org', 'Blue Planet Foundation', '{}')`)
    const packet: testimony.TestimonyPacket = {
      measure: 'SB1234', session: '2026', committee: 'EET', hearingDate: '2026-02-04', url: 'https://data.capitol.hawaii.gov/sessions/session2026/Testimony/SB1234_TESTIMONY_EET_02-04-26_.PDF',
      testifiers: testimony.parseTestifiers(fx('testimony-packet.txt')), text: fx('testimony-packet.txt'),
    }
    const r = await runTwice(db, testimony, [packet], { session: '2026' })
    expect(r.entitiesCreated).toBe(0) // bill already exists from the measures run
    const edges = await edgesFor(db, 'capitol_testimony')
    expect(edges).toHaveLength(7) // 4 testifiers + 3 organizations
    expect(edges.find(e => e.from_name_raw === 'Blue Planet Foundation')).toMatchObject({ role: 'support', match_status: 'matched' })
    expect(edges.find(e => e.from_name_raw === 'Jim Kelly')?.attributes.organization).toBe('Hawaiian Electric Company, Inc.')
    expect(edges.find(e => e.from_name_raw === 'Keoni Alana')).toMatchObject({ role: 'oppose', match_status: 'review' })
    expect(await db.many(`select 1 from entity where kind = 'bill'`)).toHaveLength(1)
  })
})
