/**
 * Hawaiʻi State Legislature — measures (bills, resolutions) with introducers and status.
 *
 * Source: data.capitol.hawaii.gov, the Legislature's data host.
 *   - `/sessions/session<YYYY>/bills/` lists every measure document of a session.
 *   - `/session/measure_indiv.aspx?billtype=HB&billnumber=1800&year=2026` is the status page: title,
 *     description, introducers, referral, status history. Past sessions redirect to an archive page with
 *     the same fields. (`bills/<MEASURE>_.HTM` is the bill's text and has no status.)
 * The same pages on www.capitol.hawaii.gov refuse automated requests, so that host is never fetched.
 *
 * Bills are authoritative entities (kind='bill', identifiers.measure = "<session>:<MEASURE>") and are
 * always created. Introducers are printed as surnames and resolve through capitol-roster.ts; the
 * 'sponsored' edge carries role = 'introducer' or 'co-introducer' (introducer order 1 vs >1).
 * Status history is kept oldest first in document.raw; alerts and briefings read the last line as current.
 */
import type { Db } from '@/lib/db/types'
import { fetchText } from '../http'
import { processRecord, emptyResult, resolveRef, type BatchResult, type EdgeInput } from '../pipeline'
import { cleanName, toIsoDate, normalizeMeasure } from '../normalize'
import { relinkIntroducers, resolveMember } from './capitol-roster'
import type { ImportOptions, SourcePage } from '../types'
import { load } from 'cheerio'

export const SOURCE_KEY = 'capitol_measures'
export const DATA_BASE = 'https://data.capitol.hawaii.gov'

export const currentSession = () => String(new Date().getFullYear())

export interface MeasureParsed {
  measure: string          // e.g. SB1234
  session: string          // e.g. 2026
  chamber: 'H' | 'S' | 'GM' | 'other'
  measureType: string      // HB, SB, HR, SR, HCR, SCR, GM
  title: string | null
  description: string | null
  introducers: string[]
  currentReferral: string | null
  currentStatus: string | null
  introducedDate: string | null
  statusHistory: Array<{ date: string | null; chamber: string | null; text: string }>
  companion: string | null
  url: string
}

const chamberFor = (type: string): MeasureParsed['chamber'] => type.startsWith('H') ? 'H' : type.startsWith('S') ? 'S' : type === 'GM' ? 'GM' : 'other'

/** Parse the legislature's list page for a session: returns measure codes in the page's order. */
export function parseMeasureList(html: string): string[] {
  const $ = load(html)
  const out = new Set<string>()
  $('a[href]').each((_, a) => {
    const href = $(a).attr('href') ?? ''
    const m = href.match(/(?:billtype=(HB|SB|HR|SR|HCR|SCR|GM)&billnumber=(\d+))|\/bills\/((?:HB|SB|HR|SR|HCR|SCR|GM)\d+)(?:_|\.htm)/i)
    if (m) out.add(normalizeMeasure(m[3] ?? `${m[1]}${m[2]}`))
  })
  return [...out]
}

/** Parse a measure detail page (works with the data.capitol.hawaii.gov .htm extract and the site's measure_indiv page). */
export function parseMeasurePage(html: string, session: string, url: string): MeasureParsed | null {
  const $ = load(html)
  const text = (sel: string) => cleanName($(sel).first().text())
  const measureRaw = text('#MainContent_LinkButtonMeasure, #ctl00_ContentPlaceHolderCol1_LabelMeasureNumber')
    ?? $('title').text().match(/Measure Status Details for ([A-Z]+\s?\d+)/i)?.[1].replace(/\s/g, '')
    ?? null
  if (!measureRaw) return null
  const measure = normalizeMeasure(measureRaw.replace(/\s.*$/, ''))
  const type = measure.match(/^[A-Z]+/)?.[0] ?? 'other'
  const labelled = (label: RegExp): string | null => {
    let found: string | null = null
    $('td, th, dt, span, b, strong, label').each((_, el) => {
      if (found) return
      if (label.test($(el).text().trim())) {
        const sib = $(el).next()
        const v = cleanName(sib.text()) ?? cleanName($(el).parent().next().text())
        if (v) found = v
      }
    })
    return found
  }
  // A field the page shows empty stays empty; the label search would pick up the next row.
  const field = (sel: string, label: RegExp) => $(sel).length ? text(sel) : labelled(label)
  const introducersRaw = field('[id^="MainContent_ListView1_introducerLabel"], #ctl00_ContentPlaceHolderCol1_ListViewIntroducer', /^Introducer\(s\)?:?$/i)
  // "LEE, M." is one member; protect the initial's comma before splitting the list.
  const introducers = (introducersRaw ?? '').replace(/\(.*?\)/g, '').replace(/,\s*([A-Z])\.(?=\s*(?:,|$))/g, '\u0000$1.')
    .split(/[,;]|\band\b/).map(s => cleanName(s.replace('\u0000', ', '))).filter((s): s is string => !!s && s.length > 2)
  const history: MeasureParsed['statusHistory'] = []
  $('table').each((_, table) => {
    const head = $(table).find('tr').first().text().toLowerCase()
    if (!/date/.test(head) || !/status/.test(head)) return
    $(table).find('tr').slice(1).each((_, tr) => {
      const cells = $(tr).find('td').toArray().map(td => $(td).text().replace(/\s+/g, ' ').trim())
      if (cells.length >= 2 && cells[cells.length - 1]) history.push({ date: toIsoDate(cells[0]), chamber: cells.length >= 3 ? cells[1] : null, text: cells[cells.length - 1] })
    })
  })
  // The site lists the newest line first; keep oldest first so the last line is the current status.
  const dated = history.filter(h => h.date)
  if (dated.length > 1 && dated[0].date! > dated[dated.length - 1].date!) history.reverse()
  history.sort((x, y) => (x.date && y.date ? x.date.localeCompare(y.date) : 0))
  const description = field('[id^="MainContent_ListView1_descriptionLabel"], #ctl00_ContentPlaceHolderCol1_LabelDescription', /^Description:?$/i)
  const title = field('[id^="MainContent_ListView1_measure_titleLabel"], #ctl00_ContentPlaceHolderCol1_LabelMeasureTitle', /^(Measure Title|Report Title):?$/i)
  return {
    measure, session, chamber: chamberFor(type), measureType: type, title, description, introducers,
    currentReferral: field('[id^="MainContent_ListView1_current_referralLabel"], #ctl00_ContentPlaceHolderCol1_LabelCurrentReferral', /^Current Referral:?$/i),
    currentStatus: history.length ? history[history.length - 1].text : labelled(/^Current Status:?$/i),
    introducedDate: history.find(h => /introduc|offered|received/i.test(h.text))?.date ?? history[0]?.date ?? null,
    statusHistory: history, companion: field('[id^="MainContent_ListView1_companionLabel"], #ctl00_ContentPlaceHolderCol1_LabelCompanion', /^Companion:?$/i), url,
  }
}

export const listUrl = (session: string) => `${DATA_BASE}/sessions/session${session}/bills/`

const LIST_TTL_MS = 24 * 60 * 60_000

/**
 * The session's measure list, cached for a day in the calling source's import_cursor.metadata.measure_list.
 * The list page is large and slow; cron batches are small, so fetching it per batch timed the batches out.
 */
export async function cachedMeasureList(db: Db, source: string, session: string): Promise<string[]> {
  const row = await db.one<{ list: { session: string; at: string; measures: string[] } | null }>(
    `select metadata->'measure_list' list from import_cursor where source = $1`, [source])
  const c = row?.list
  if (c && c.session === session && Array.isArray(c.measures) && c.measures.length && Date.now() - new Date(c.at).getTime() < LIST_TTL_MS) return c.measures
  const measures = parseMeasureList(await fetchText(listUrl(session), { timeoutMs: 90_000, retries: 2 }))
  await db.query(
    `insert into import_cursor(source, metadata) values ($1, jsonb_build_object('measure_list', $2::jsonb))
     on conflict (source) do update set metadata = coalesce(import_cursor.metadata, '{}'::jsonb) || jsonb_build_object('measure_list', $2::jsonb)`,
    [source, JSON.stringify({ session, at: new Date().toISOString(), measures })])
  return measures
}
export const siteMeasureUrl = (session: string, measure: string) => `${DATA_BASE}/session/measure_indiv.aspx?billtype=${measure.match(/^[A-Z]+/)?.[0]}&billnumber=${measure.replace(/^[A-Z]+/, '')}&year=${session}`

/** Stop a batch after this many page failures in a row: the source is down, and the cursor must not move past unread bills. */
export const MAX_CONSECUTIVE_FAILURES = 4

export async function importBatch(db: Db, offset: number, batchSize: number, opts: ImportOptions = {}): Promise<BatchResult> {
  const log = opts.log ?? (() => {})
  const params = opts.params ?? {}
  let session = params.session ?? currentSession()
  const result = emptyResult(offset)

  if (offset === 0) {
    const linked = await relinkIntroducers(db, SOURCE_KEY)
    if (linked) log(`linked ${linked} introducers that were in review`)
  }

  let page: SourcePage<MeasureParsed>
  if (opts.pageSource) {
    page = (await opts.pageSource(offset, batchSize, params)) as unknown as SourcePage<MeasureParsed>
  } else {
    let all = await cachedMeasureList(db, SOURCE_KEY, session)
    let slice = all.slice(offset, offset + batchSize)
    if (!all.length && !params.session) {
      // January, before the first bills of the new session are filed: finish loading last session.
      session = String(Number(session) - 1)
      all = await cachedMeasureList(db, SOURCE_KEY, session)
      slice = all.slice(offset, offset + batchSize)
    }
    let toFetch = slice
    if (session !== currentSession()) {
      // A past session no longer changes, so a page already stored is not fetched again.
      const have = await db.many<{ id: string }>(`select source_record_id id from document where source = $1 and source_record_id = any($2)`, [SOURCE_KEY, slice.map(m => `${session}:${m}`)])
      const stored = new Set(have.map(h => h.id))
      toFetch = slice.filter(m => !stored.has(`${session}:${m}`))
    }
    const records: MeasureParsed[] = []
    let failures = 0
    for (const m of toFetch) {
      const url = siteMeasureUrl(session, m)
      try {
        const html = await fetchText(url, { timeoutMs: 15_000, retries: 2 })
        if (/Measure Not Found/i.test(html)) { result.errors++; log(`${m}: no status page`); continue }
        const parsed = parseMeasurePage(html, session, url)
        if (!parsed) throw new Error('not a measure status page')
        records.push(parsed)
        failures = 0
      } catch (e) {
        result.errors++; log(`${m}: ${(e as Error).message}`)
        if (++failures >= MAX_CONSECUTIVE_FAILURES) throw new Error(`${failures} measure pages failed in a row, last ${m}: ${(e as Error).message}`)
      }
    }
    page = { records, total: all.length, done: offset + slice.length >= all.length }
    // Advance past measures whose page failed; they are retried on the next full pass, not forever.
    result.nextOffset = offset + slice.length
  }

  for (const m of page.records) {
    try {
      await processRecord(db, {
        document: {
          source: SOURCE_KEY, source_record_id: `${m.session}:${m.measure}`, doc_type: 'measure', title: `${m.measure} (${m.session}) ${m.title ?? ''}`.trim(),
          doc_date: m.introducedDate, url: m.url, raw: m as unknown as Record<string, unknown>, body_text: m.description,
        },
        edges: async ({ db: d, created }) => {
          const bill = await resolveRef(d, {
            kind: 'bill', rawName: `${m.measure} (${m.session})`, identifiers: { measure: `${m.session}:${m.measure}` }, createIfMissing: true,
            attributes: { measure_number: m.measure, session: m.session, chamber: m.chamber, measure_type: m.measureType, title: m.title ?? undefined, description: m.description ?? undefined, current_status: m.currentStatus ?? undefined, introduced_date: m.introducedDate, current_referral: m.currentReferral, companion: m.companion },
          })
          if (bill.created) created()
          else await d.query(`update entity set attributes = attributes || $2::jsonb where id = $1`, [bill.entityId, JSON.stringify({ current_status: m.currentStatus, title: m.title, description: m.description, current_referral: m.currentReferral })])
          const edges: EdgeInput[] = []
          for (const [i, name] of m.introducers.entries()) {
            const person = m.chamber === 'H' || m.chamber === 'S'
              ? await resolveMember(d, name, m.chamber, m.session)
              : { entityId: null, status: 'review' as const, confidence: null, created: false, rawName: name }
            if (person.created) created()
            edges.push({ type: 'sponsored', from: person, to: bill, role: i === 0 ? 'introducer' : 'co-introducer', start_date: m.introducedDate, attributes: { order: i + 1, session: m.session } })
          }
          return edges
        },
      }, result)
    } catch (e) { result.errors++; log(`${m.measure}: ${(e as Error).message}`) }
  }
  if (opts.pageSource) result.nextOffset = offset + page.records.length
  result.done = page.done ?? page.records.length < batchSize
  return result
}
