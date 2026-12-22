/**
 * One-time repair of Campaign Spending Commission records.
 *
 *   mergeLegacyContributions  The legacy port left up to three copies of each candidate contribution under
 *                             source `hawaii_csc`, without links. Each is paired with the official `csc` row;
 *                             entity matches the official edge lacks move over, references are repointed, and
 *                             the copies are removed. A record with no official counterpart is kept once,
 *                             without a url, so the site shows it as unverified. The originals remain in
 *                             legacy.contribution.
 *   refreshRecordUrls         Points every `csc` document at its own public record. A url the live data does
 *                             not contain is cleared, which flags the record as unverified.
 */
import type { Db } from '@/lib/db/types'
import { recordUrl, type CscKind } from '@/lib/import/sources/csc'

const KEYS = `btrim(d.raw->>'Contributor Name') as name, d.raw->>'Reg No' as reg, left(d.raw->>'Date', 19) as ts, (d.raw->>'Amount')::numeric as amt`

export interface MergeReport {
  legacyDocuments: number
  legacyRecords: number
  paired: number
  keptUnverified: number
  donorsMovedToOfficial: number
  donorsCorrected: number
  recipientsMovedToOfficial: number
  documentsRemoved: number
}

/**
 * Donors, as filed, whose official record was matched to a different company with a similar name
 * (Waikoloa Plaza LLC, Fresh Island Holdings Inc.). The legacy copy has the profile that carries the filed name.
 */
export const PREFER_LEGACY_DONOR = ['Willow Plaza LLC', 'WILLOW PLAZA', 'Fresh Island Fish Inc.']

/** Run inside a transaction. */
export async function mergeLegacyContributions(tx: Db): Promise<MergeReport> {
  await tx.query(`create temp table rep_old on commit drop as
    select d.id as doc, coalesce(d.raw->>'_id', d.id::text) as rid, ${KEYS},
           first_value(d.id) over (partition by coalesce(d.raw->>'_id', d.id::text) order by d.id) as keep
      from document d where d.source = 'hawaii_csc' and d.doc_type = 'contribution'`)
  await tx.query(`create temp table rep_rec on commit drop as
    select *, row_number() over (partition by name, reg, ts, amt order by rid) as n from rep_old where doc = keep`)
  await tx.query(`create temp table rep_off on commit drop as
    select d.id as doc, ${KEYS}, row_number() over (partition by btrim(d.raw->>'Contributor Name'), d.raw->>'Reg No', left(d.raw->>'Date', 19), (d.raw->>'Amount')::numeric order by d.source_record_id) as n
      from document d where d.source = 'csc' and d.doc_type = 'contribution' and d.raw ? 'Candidate Name'`)
  for (const t of ['rep_old', 'rep_rec', 'rep_off']) await tx.query(`analyze ${t}`)
  await tx.query(`create temp table rep_pair on commit drop as
    select r.keep, o.doc as official from rep_rec r join rep_off o using (name, reg, ts, amt, n)`)
  // The Commission sometimes corrects a donor's spelling: pair what is left when committee, second and amount single out one record on each side.
  await tx.query(`insert into rep_pair
    select r.keep, o.official from
      (select reg, ts, amt, min(keep::text)::uuid keep from rep_rec r where not exists (select 1 from rep_pair p where p.keep = r.keep) group by 1,2,3 having count(*) = 1) r
      join (select reg, ts, amt, min(doc::text)::uuid official from rep_off o where not exists (select 1 from rep_pair p where p.official = o.doc) group by 1,2,3 having count(*) = 1) o
      using (reg, ts, amt)`)
  await tx.query(`create temp table rep_map on commit drop as
    select o.doc, coalesce(p.official, o.keep) as target from rep_old o left join rep_pair p on p.keep = o.keep`)
  await tx.query(`create unique index on rep_map(doc)`)
  await tx.query(`analyze rep_pair`)
  await tx.query(`analyze rep_map`)

  const fill = (side: 'from' | 'to') => tx.query(`
    update edge e set ${side}_id = l.${side}_id, match_confidence = coalesce(e.match_confidence, l.match_confidence),
           match_status = case when e.${side === 'from' ? 'to' : 'from'}_id is not null then 'matched' else e.match_status end
      from rep_pair p join edge l on l.document_id = p.keep and l.type = 'contributed_to' and l.match_status = 'matched'
     where e.document_id = p.official and e.type = 'contributed_to' and e.${side}_id is null and l.${side}_id is not null`)
  const recipients = await fill('to')
  const donors = await fill('from')
  const corrected = await tx.query(`
    update edge e set from_id = l.from_id, match_confidence = l.match_confidence, match_status = l.match_status
      from (select distinct on (lower(btrim(x.from_name_raw))) lower(btrim(x.from_name_raw)) as filed, x.from_id, x.match_confidence, x.match_status
              from rep_rec r join edge x on x.document_id = r.keep
             where x.type = 'contributed_to' and x.match_status = 'matched' and lower(btrim(x.from_name_raw)) = any($1::text[])
             order by lower(btrim(x.from_name_raw)), x.id) l
     where e.type = 'contributed_to' and lower(btrim(e.from_name_raw)) = l.filed and e.from_id is distinct from l.from_id
       and exists (select 1 from document d where d.id = e.document_id and d.source = 'csc')`, [PREFER_LEGACY_DONOR.map(n => n.toLowerCase())])

  // Citations keep their positions: summary bodies refer to them by number.
  await tx.query(`update summary s set cites = (select array_agg(coalesce(m.target, c.id) order by c.n) from unnest(s.cites) with ordinality c(id, n) left join rep_map m on m.doc = c.id)
    where exists (select 1 from unnest(s.cites) x join rep_map m on m.doc = x where m.target <> x)`)
  await tx.query(`create temp table rep_edge on commit drop as
    select l.id as edge, (select e.id from edge e where e.document_id = m.target and e.type = l.type order by e.id limit 1) as target
      from rep_map m join edge l on l.document_id = m.doc where m.target <> m.doc`)
  for (const t of ['summary', 'app.alert_event', 'app.note', 'app.correction']) {
    await tx.query(`update ${t} x set document_id = m.target from rep_map m where x.document_id = m.doc and m.target <> m.doc`)
    if (t !== 'app.note') await tx.query(`update ${t} x set edge_id = m.target from rep_edge m where x.edge_id = m.edge and m.target is not null`)
  }
  await tx.query(`delete from edge where id in (select edge from rep_edge)`)
  const removed = await tx.query(`delete from document where id in (select doc from rep_map where target <> doc)`)

  const c = await tx.one<Record<string, string>>(`select (select count(*) from rep_old) docs, (select count(*) from rep_rec) recs, (select count(*) from rep_pair) paired`)
  return {
    legacyDocuments: Number(c!.docs), legacyRecords: Number(c!.recs), paired: Number(c!.paired), keptUnverified: Number(c!.recs) - Number(c!.paired),
    donorsMovedToOfficial: donors.rowCount, donorsCorrected: corrected.rowCount, recipientsMovedToOfficial: recipients.rowCount, documentsRemoved: removed.rowCount,
  }
}

export interface UrlReport { checked: number; changed: number; linked: number; unverified: Record<string, number> }

/** `live` holds, per dataset, the recordUrl() of every row currently published; omit a dataset to skip it. */
export async function refreshRecordUrls(db: Db, live: Map<string, Set<string>>, pageSize = 5000): Promise<UrlReport> {
  const report: UrlReport = { checked: 0, changed: 0, linked: 0, unverified: {} }
  let after = '00000000-0000-0000-0000-000000000000'
  for (;;) {
    const rows = await db.many<{ id: string; ds: string; doc_type: CscKind; raw: Record<string, unknown> }>(
      `select id, split_part(source_record_id, ':', 1) ds, doc_type, raw from document where source = 'csc' and id > $1 order by id limit $2`, [after, pageSize])
    if (!rows.length) return report
    after = rows[rows.length - 1].id
    const ids: string[] = [], urls: string[] = []
    for (const r of rows) {
      const set = live.get(r.ds)
      if (!set) continue
      const url = recordUrl(r.ds, r.doc_type, r.raw)
      const ok = url != null && set.has(url)
      if (ok) report.linked++
      else report.unverified[r.ds] = (report.unverified[r.ds] ?? 0) + 1
      ids.push(r.id); urls.push(ok ? url : '')
      report.checked++
    }
    const res = await db.query(
      `update document d set url = nullif(u.url, '') from unnest($1::uuid[], $2::text[]) u(id, url) where d.id = u.id and d.url is distinct from nullif(u.url, '')`, [ids, urls])
    report.changed += res.rowCount
  }
}
