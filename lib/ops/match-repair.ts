/**
 * One-time accuracy repairs. Nothing is deleted.
 *
 *   repairAwardRecipients        Identifier matching compared letters-and-digits ids by their digits alone, so
 *                                federal awards to companies whose UEIs share the same digits landed on one
 *                                profile, and that profile's UEI was overwritten each time. Every award is
 *                                reattached by the UEI in its own source record: to the profile that carries
 *                                the recipient's name, or to a new profile when there is none.
 *   repairLegacyLobbyistDates    Legacy lobbyist rows were dated January 1 to December 31 of the registration
 *                                period. They get the registration and termination dates in the source record.
 *   repairInKindFlags            The importer misspelled the "Non-Monetary (Yes or No)" column, so gifts of
 *                                goods and services were stored as money.
 */
import type { Db } from '@/lib/db/types'
import { normalize } from '@/lib/entity-match'
import { createEntity } from '@/lib/import/pipeline'
import { cleanName } from '@/lib/import/normalize'

export interface AwardRepairReport {
  awards: number
  recipients: number
  awardsMoved: number
  profilesCorrected: number
  profilesCreated: number
  ueisCorrected: number
}

interface AwardRow { uei: string; name: string; to_id: string | null; n: number }
interface OrgRow { id: string; target: string; name: string; uei: string | null }

const AWARDS = `edge e join document d on d.id = e.document_id
  where d.source = 'usaspending' and e.type in ('awarded_contract', 'awarded_grant') and coalesce(d.raw ->> 'Recipient UEI', '') <> ''`

/** Run inside a transaction. */
export async function repairAwardRecipients(tx: Db): Promise<AwardRepairReport> {
  const awards = await tx.many<AwardRow>(
    `select d.raw ->> 'Recipient UEI' as uei, d.raw ->> 'Recipient Name' as name, e.to_id, count(*)::int as n from ${AWARDS} group by 1, 2, 3`)
  const orgs = await tx.many<OrgRow>(
    `with recursive chain as (
       select id, id as target, merged_into_id, 0 as depth from entity where kind = 'org'
       union all
       select c.id, e.id, e.merged_into_id, c.depth + 1 from chain c join entity e on e.id = c.merged_into_id where c.depth < 10)
     select c.id, c.target, e.name, t.identifiers ->> 'uei' as uei
       from chain c join entity e on e.id = c.id join entity t on t.id = c.target where c.merged_into_id is null order by e.created_at, e.id`)

  const byName = new Map<string, OrgRow[]>()
  for (const o of orgs) {
    const k = normalize(o.name)
    byName.set(k, [...(byName.get(k) ?? []), o])
  }

  // One recipient per company: a company may hold several UEIs under one name, or have changed its name under one UEI.
  const parent = new Map<string, string>()
  const root = (k: string): string => { const p = parent.get(k) ?? k; return p === k ? k : root(p) }
  for (const a of awards) parent.set(root(`uei:${a.uei}`), root(`name:${normalize(a.name)}`))
  interface Recipient { key: string; names: Map<string, number>; ueis: Map<string, number>; current: Set<string | null> }
  const recipients = new Map<string, Recipient>()
  const known = new Set<string>()
  for (const a of awards) {
    known.add(a.uei)
    const key = root(`uei:${a.uei}`)
    const r = recipients.get(key) ?? { key, names: new Map(), ueis: new Map(), current: new Set() }
    r.names.set(a.name, (r.names.get(a.name) ?? 0) + a.n)
    r.ueis.set(a.uei, (r.ueis.get(a.uei) ?? 0) + a.n)
    r.current.add(a.to_id)
    recipients.set(key, r)
  }
  const mostUsed = (m: Map<string, number>) => [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0]

  // Several profiles can bear the recipient's name: prefer one with its UEI, then one that already holds its awards.
  const choose = (r: Recipient): string | null => {
    const score = (o: OrgRow) => (o.uei && r.ueis.has(o.uei) ? 2 : 0) + (r.current.has(o.target) ? 1 : 0)
    const options = [...r.names].sort((a, b) => b[1] - a[1]).flatMap(([name]) => byName.get(normalize(name)) ?? [])
      // An id that no award carries came from another source and is left alone.
      .filter(o => !o.uei || known.has(o.uei))
      .map(o => ({ target: o.target, score: score(o) })).sort((a, b) => b.score - a.score)
    return options[0]?.target ?? null
  }

  const before = await tx.many<{ id: string; uei: string }>(`select id, identifiers ->> 'uei' as uei from entity where identifiers ->> 'uei' = any($1::text[])`, [[...known]])
  const chosen = new Map([...recipients.values()].map(r => [r.key, choose(r)]))
  await tx.query(`update entity set identifiers = identifiers - 'uei' where identifiers ->> 'uei' = any($1::text[])`, [[...known]])

  let created = 0
  const targetOf = new Map<string, string>()
  const profileUei = new Map<string, string>()
  for (const r of recipients.values()) {
    // The UEI on the profile stays if it is one of the company's own.
    const target = chosen.get(r.key) ?? null
    const uei = before.find(b => b.id === target && r.ueis.has(b.uei))?.uei ?? mostUsed(r.ueis)
    const name = mostUsed(r.names)
    const id = target ?? await createEntity(tx, { kind: 'org', rawName: cleanName(name) ?? name }, { uei })
    if (!target) created++
    if (!profileUei.has(id)) profileUei.set(id, uei)
    for (const u of r.ueis.keys()) targetOf.set(u, id)
  }

  const ueis = [...targetOf.keys()], targets = [...targetOf.values()]
  await tx.query(
    `update entity set identifiers = identifiers || jsonb_build_object('uei', m.uei)
       from unnest($1::uuid[], $2::text[]) as m(target, uei) where entity.id = m.target`, [[...profileUei.keys()], [...profileUei.values()]])
  const moved = await tx.many<{ old: string | null }>(
    `with m as (select * from unnest($1::text[], $2::uuid[]) as m(uei, target)),
          a as (select e.id, e.to_id as old, m.target, e.from_id from ${AWARDS.replace(' where ', " join m on m.uei = d.raw ->> 'Recipient UEI' where ")})
     update edge set to_id = a.target, match_confidence = 1, match_status = case when a.from_id is null then edge.match_status else 'matched' end
       from a where edge.id = a.id and a.old is distinct from a.target returning a.old`, [ueis, targets])

  return {
    awards: awards.reduce((s, a) => s + a.n, 0),
    recipients: recipients.size,
    awardsMoved: moved.length,
    profilesCorrected: new Set(moved.map(m => m.old).filter(Boolean)).size,
    profilesCreated: created,
    ueisCorrected: before.filter(b => profileUei.get(b.id) !== b.uei).length,
  }
}

/** Run inside a transaction. Returns the number of contributions now marked as in-kind. */
export async function repairInKindFlags(tx: Db): Promise<number> {
  const r = await tx.query(
    `update edge set attributes = edge.attributes || '{"non_monetary": true}'::jsonb from document d
      where d.id = edge.document_id and d.source = 'csc' and edge.type = 'contributed_to'
        and d.raw ->> 'Non-Monetary (Yes or No)' ilike 'y%' and edge.attributes ->> 'non_monetary' is distinct from 'true'`)
  return r.rowCount
}

/** Run inside a transaction. Returns the number of registrations whose dates changed. */
export async function repairLegacyLobbyistDates(tx: Db): Promise<number> {
  const US_DATE = `'^\\d{1,2}/\\d{1,2}/\\d{4}$'`
  const r = await tx.query(
    `with s as (
       select e.id, d.id as doc, to_date(d.raw ->> 'Registration Date', 'MM/DD/YYYY') as reg,
              case when d.raw ->> 'Termination Date' ~ ${US_DATE} then to_date(d.raw ->> 'Termination Date', 'MM/DD/YYYY') end as term
         from edge e join document d on d.id = e.document_id
        where d.source = 'hawaii_ethics' and e.type = 'lobbied_for' and d.raw ->> 'Registration Date' ~ ${US_DATE}),
     docs as (update document set doc_date = s.reg from s where document.id = s.doc and document.doc_date is distinct from s.reg)
     update edge set start_date = s.reg, end_date = coalesce(s.term, edge.end_date) from s
      where edge.id = s.id and (edge.start_date is distinct from s.reg or edge.end_date is distinct from coalesce(s.term, edge.end_date))`)
  return r.rowCount
}
