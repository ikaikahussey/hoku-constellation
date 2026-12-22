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

  const recipients = new Map<string, { names: Map<string, number>; current: Map<string | null, number> }>()
  for (const a of awards) {
    const r = recipients.get(a.uei) ?? { names: new Map(), current: new Map() }
    r.names.set(a.name, (r.names.get(a.name) ?? 0) + a.n)
    r.current.set(a.to_id, (r.current.get(a.to_id) ?? 0) + a.n)
    recipients.set(a.uei, r)
  }

  // A profile stands for one UEI. Recipients already on the profile that bears their name choose first.
  const candidates = (uei: string) => {
    const r = recipients.get(uei)!
    const found = [...r.names].sort((a, b) => b[1] - a[1]).flatMap(([name]) => byName.get(normalize(name)) ?? [])
    const score = (o: OrgRow) => (o.uei === uei ? 2 : 0) + (r.current.has(o.target) ? 1 : 0)
    return found
      // An id that no award carries came from another source and is left alone.
      .filter(o => !o.uei || o.uei === uei || recipients.has(o.uei))
      .map(o => ({ target: o.target, score: score(o) })).sort((a, b) => b.score - a.score)
  }
  const taken = new Set<string>()
  const targetOf = new Map<string, string>()
  const order = [...recipients.keys()].map(uei => ({ uei, options: candidates(uei) }))
    .sort((a, b) => (b.options[0]?.score ?? -1) - (a.options[0]?.score ?? -1) || a.uei.localeCompare(b.uei))
  for (const { uei, options } of order) {
    const pick = options.find(o => !taken.has(o.target))
    if (pick) { taken.add(pick.target); targetOf.set(uei, pick.target) }
  }

  const known = [...recipients.keys()]
  const before = await tx.many<{ id: string; uei: string }>(`select id, identifiers ->> 'uei' as uei from entity where identifiers ->> 'uei' = any($1::text[])`, [known])
  await tx.query(`update entity set identifiers = identifiers - 'uei' where identifiers ->> 'uei' = any($1::text[])`, [known])

  let created = 0
  for (const uei of known) {
    if (targetOf.has(uei)) continue
    const [name] = [...recipients.get(uei)!.names].sort((a, b) => b[1] - a[1])[0]
    targetOf.set(uei, await createEntity(tx, { kind: 'org', rawName: cleanName(name) ?? name }, { uei }))
    created++
  }

  const ueis = [...targetOf.keys()], targets = [...targetOf.values()]
  await tx.query(
    `update entity set identifiers = identifiers || jsonb_build_object('uei', m.uei)
       from unnest($1::text[], $2::uuid[]) as m(uei, target) where entity.id = m.target`, [ueis, targets])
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
    ueisCorrected: before.filter(b => targetOf.get(b.uei) !== b.id).length,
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
