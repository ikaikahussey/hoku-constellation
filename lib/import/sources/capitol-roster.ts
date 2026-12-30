/**
 * Members of the Hawaiʻi State Legislature, for turning the surnames on measure pages into people.
 *
 * Measure pages name introducers by surname only ("KANUHA", "LEE, M."), and thousands of people in the
 * database share those surnames, so a surname is only linked when it is on this roster for its chamber.
 *
 * Rosters are per Legislature, so a 2026 bill is only credited to someone who sat in that chamber in
 * 2025–2026. HOUSE and SENATE hold members of both Legislatures; the _2025 and _2027 lists hold the rest.
 * Surnames are unique within each chamber's list. Sessions before 2025 or after 2028 have no roster yet.
 *
 * 2027–2028: Senate Telephone and Fax Directory and House Leadership & Committee Assignments (12/3/26),
 * both on data.capitol.hawaii.gov/docs. 2025–2026: en.wikipedia.org/wiki/33rd_Hawaii_State_Legislature,
 * plus later appointments (governor.hawaii.gov): Joe Gedeon to Gene Ward's House seat, May 2025; Rachele
 * Lamosao, House to Senate, December 2025; Daisy Hartsfield to Lamosao's House seat, January 2026.
 * Update after each election and appointment. A surname missing here is left for match review, never guessed.
 * Where the database has a member under a different name (campaign filings), that name comes first.
 */
import type { Db } from '@/lib/db/types'
import { createEntity, type ResolvedRef } from '../pipeline'

export type Chamber = 'H' | 'S'

const HOUSE: Record<string, string | string[]> = {
  ALCOS: 'David Alcos', AMATO: 'Terez Amato', CHUN: 'Cory Chun', EVSLIN: 'Luke Evslin', GARCIA: 'Diamond Garcia',
  GARRETT: 'Andrew Garrett', GRANDINETTI: ['Tina Grandinetti', 'Tina Nakada Grandinetti'],
  HARTSFIELD: 'Daisy Hartsfield', HASHEM: 'Mark Hashem', HUSSEY: 'Ikaika Hussey', ICHIYAMA: 'Linda Ichiyama',
  ILAGAN: 'Greggor Ilagan', IWAMOTO: ['Kim Iwamoto', 'Kim Coco Iwamoto'], KAHALOA: 'Kirstin Kahaloa', KAPELA: 'Jeanne Kapela',
  'KEOHOKAPU-LEE LOY': ['Susan Lee Loy', 'Sue Keohokapu-Lee Loy'], KILA: 'Darius Kila', KITAGAWA: 'Lisa Kitagawa', KONG: ['Samuel Kong', 'Sam Kong'], KUSCH: 'Matthias Kusch',
  'LA CHICA': ['Mae Patricia La Chica', 'Trish La Chica'], LEE: ['Michael Lee', 'Mike Lee'], LOWEN: 'Nicole Lowen', MARTEN: 'Lisa Marten', MATAYOSHI: 'Scot Matayoshi',
  MATSUMOTO: 'Lauren Matsumoto', MIYAKE: 'Tyson Miyake', MORIKAWA: ['Daynette Morikawa', 'Dee Morikawa'], MURAOKA: ['Chris Muraoka', 'Christopher Muraoka'], NAKAMURA: 'Nadine Nakamura',
  OLDS: 'Ikaika Olds', PERRUSO: 'Amy Perruso', POEPOE: ['Mahinamalamalama Poepoe', 'Mahina Poepoe'], QUINLAN: 'Sean Quinlan', 'REYES ODA': 'Julie Reyes Oda',
  SOUZA: 'Kanani Souza', TAKAYAMA: 'Gregg Takayama', TAKENOUCHI: 'Jenna Takenouchi', TAM: 'Adrian Tam', TARNAS: 'David Tarnas',
  TEMPLO: ['Shirley Templo', 'Shirley Ann Templo'], TODD: ['Christopher Todd', 'Chris Todd'], WOODSON: 'Justin Woodson', YAMASHITA: 'Kyle Yamashita',
}
const HOUSE_2025: Record<string, string | string[]> = {
  BELATTI: ['Della Belatti', 'Della Au Belatti'], COCHRAN: 'Elle Cochran', GEDEON: 'Joe Gedeon', HOLT: 'Daniel Holt', LAMOSAO: 'Rachele Lamosao', PIERICK: 'Elijah Pierick',
  SAYAMA: 'Jackson Sayama', SHIMIZU: 'Garner Shimizu', WARD: 'Gene Ward',
}
const HOUSE_2027: Record<string, string | string[]> = {
  AIU: 'Micah Aiu', KIAKONA: 'Pāʻele Kiakona', RATCLIFFE: 'M. Cov Ratcliffe', ROSENLEE: 'Corey Rosenlee', ROSS: 'Ian Ross',
  TURBIN: 'Derek Turbin', WATARU: 'James Wataru',
}
const SENATE: Record<string, string | string[]> = {
  AWA: 'Brenton Awa', CHANG: 'Stanley Chang', DECOITE: 'Lynn DeCoite', DECORTE: 'Samantha DeCorte', 'DELA CRUZ': 'Donovan Dela Cruz',
  ELEFANTE: 'Brandon Elefante', FUKUNAGA: 'Carol Fukunaga', GABBARD: 'Mike Gabbard', HASHIMOTO: 'Troy Hashimoto', INOUYE: 'Lorraine Inouye',
  KANUHA: 'Dru Kanuha', KEOHOKALOLE: 'Jarrett Keohokalole', KIM: ['Donna Kim', 'Donna Mercado Kim'], KOUCHI: ['Ron Kouchi', 'Ronald Kouchi'], LAMOSAO: 'Rachele Lamosao',
  LEE: ['Christopher Lee', 'Chris Lee'], MCKELVEY: 'Angus McKelvey', MORIWAKI: 'Sharon Moriwaki', RICHARDS: 'Herbert Richards', 'SAN BUENAVENTURA': 'Joy San Buenaventura',
  WAKAI: 'Glenn Wakai',
}
const SENATE_2025: Record<string, string | string[]> = {
  AQUINO: 'Henry Aquino', FEVELLA: 'Kurt Fevella', IHARA: 'Les Ihara', KIDANI: 'Michelle Kidani', RHOADS: 'Karl Rhoads',
}
const SENATE_2027: Record<string, string | string[]> = {
  BASS: 'Danielle Bass', MCDERMOTT: 'Bob McDermott', NAKAMATSU: 'Tricia Nakamatsu', SAYAMA: 'Jackson Sayama',
}

/** Possible full names for an introducer as printed on a measure page, or [] when not on the roster. */
export function memberNames(raw: string, chamber: Chamber, session: string): string[] {
  const m = raw.trim().toUpperCase().match(/^(.*?)(?:,\s*([A-Z])\.?)?$/)
  if (!m) return []
  const year = Number(session)
  if (!(year >= 2025 && year <= 2028)) return []
  const in2027 = year >= 2027
  const roster = chamber === 'H' ? { ...HOUSE, ...(in2027 ? HOUSE_2027 : HOUSE_2025) } : { ...SENATE, ...(in2027 ? SENATE_2027 : SENATE_2025) }
  const hit = Object.hasOwn(roster, m[1]) ? roster[m[1]] : null
  if (!hit) return []
  const names = Array.isArray(hit) ? hit : [hit]
  // "LEE, M." names a member by initial: a roster entry with another initial is someone else.
  return m[2] && !names.some(n => n[0].toUpperCase() === m[2]) ? [] : names
}

/**
 * The person behind an introducer's surname: the one officeholder record with a rostered name, or
 * failing that the one registered candidate. A donor or
 * other record that merely shares the name goes to match review, as do surnames not on the roster.
 * Members with no record of that name are created.
 */
export async function resolveMember(db: Db, raw: string, chamber: Chamber, session: string): Promise<ResolvedRef> {
  const names = memberNames(raw, chamber, session)
  const review: ResolvedRef = { entityId: null, status: 'review', confidence: null, created: false, rawName: raw }
  if (!names.length) return review
  const rows = await db.many<{ id: string; name: string; standing: 'official' | 'candidate' | null }>(
    `select id, lower(name) name,
            case when attributes->'entity_types' ?| array['elected_official','legislator'] then 'official'
                 when attributes->'entity_types' ? 'candidate' then 'candidate' end standing
       from entity where kind = 'person' and merged_into_id is null and lower(name) = any($1)`, [names.map(n => n.toLowerCase())])
  for (const standing of ['official', 'candidate'] as const) {
    for (const n of names) {
      const hits = rows.filter(r => r.standing === standing && r.name === n.toLowerCase())
      if (hits.length === 1) return { entityId: hits[0].id, status: 'matched', confidence: 1, created: false, rawName: raw }
      if (hits.length > 1) return review
    }
  }
  if (rows.length) return review
  const id = await createEntity(db, { kind: 'person', rawName: names[0], attributes: { entity_types: ['person', 'legislator'], chamber: chamber === 'H' ? 'House' : 'Senate' } }, {})
  return { entityId: id, status: 'matched', confidence: 1, created: true, rawName: raw }
}

/**
 * Introducers left for review by an earlier run are tried again, so a roster fix or a newly tagged member
 * also completes bills already stored. Only unlinked 'review' edges change; staff decisions stay.
 */
export async function relinkIntroducers(db: Db, source: string): Promise<number> {
  const pending = await db.many<{ raw: string; chamber: string; session: string }>(
    `select distinct e.from_name_raw raw, d.raw->>'chamber' chamber, d.raw->>'session' session
       from edge e join document d on d.id = e.document_id
      where d.source = $1 and e.type = 'sponsored' and e.match_status = 'review' and e.from_id is null and e.from_name_raw is not null`, [source])
  let linked = 0
  for (const p of pending) {
    if (p.chamber !== 'H' && p.chamber !== 'S') continue
    const person = await resolveMember(db, p.raw, p.chamber, p.session)
    if (!person.entityId) continue
    const r = await db.query(
      `update edge e set from_id = $5, match_status = 'matched', match_confidence = 1
         from document d
        where d.id = e.document_id and d.source = $1 and e.type = 'sponsored' and e.match_status = 'review' and e.from_id is null
          and e.to_id is not null and e.from_name_raw = $2 and d.raw->>'chamber' = $3 and d.raw->>'session' = $4`,
      [source, p.raw, p.chamber, p.session, person.entityId])
    linked += r.rowCount
  }
  return linked
}

/** Surnames on a chamber's roster for a session (for tests and audits). */
export const rosterSurnames = (chamber: Chamber, session: string): string[] =>
  [...new Set(Object.keys(chamber === 'H' ? { ...HOUSE, ...HOUSE_2025, ...HOUSE_2027 } : { ...SENATE, ...SENATE_2025, ...SENATE_2027 }))]
    .filter(k => memberNames(k, chamber, session).length > 0)
