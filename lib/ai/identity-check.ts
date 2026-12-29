/**
 * Decides whether the campaign contributions filed under one person's profile can be told to come from
 * one person. Contributor records carry a name, not an identifier, so people who share a name can end up
 * on the same profile. When the records disagree, summaries leave those contributions out: a missing
 * record is acceptable, a wrong attribution is not.
 */
import type { Db } from '@/lib/db/types'

export interface ContributorRecord {
  name: string
  zip?: string | null
  employer?: string | null
}

const SUFFIX = /^(jr|sr|ii|iii|iv)$/
const NO_EMPLOYER = /^(|na|none|self|selfemployed|retired|unemployed|notemployed|homemaker|student|unknown|unkown|requested|informationrequested)$/

const words = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f'ʻ‘’]/g, '').toLowerCase().split(/[^a-z]+/).filter(Boolean)
const employerKey = (s: string | null | undefined) => {
  const k = words(s ?? '').filter(w => !/^(inc|llc|llp|lllc|ltd|corp|corporation|co|company|the)$/.test(w)).join('')
  return NO_EMPLOYER.test(k) ? '' : k
}

/** Why the records may describe more than one person, or null when nothing in them conflicts. */
export function contributorConflict(records: ContributorRecord[]): string | null {
  const initials = new Set<string>()
  const suffixes = new Set<string>()
  for (const r of records) {
    const comma = r.name.indexOf(',')
    if (comma === -1) continue
    const given = words(r.name.slice(comma + 1))
    suffixes.add([...given, ...words(r.name.slice(0, comma))].find(w => SUFFIX.test(w)) ?? '')
    const middle = given.filter(w => !SUFFIX.test(w) && w !== 'and')[1]
    if (middle) initials.add(middle[0])
  }
  if (initials.size > 1) return `different middle initials (${[...initials].sort().join(', ').toUpperCase()})`
  if (suffixes.size > 1) return 'some records carry a suffix such as Jr. and others do not'

  // Records that share a ZIP code or an employer belong together; every record must connect to the rest.
  const groups: Set<string>[] = []
  for (const r of records) {
    const zip = (r.zip ?? '').slice(0, 5)
    const employer = employerKey(r.employer)
    const keys = [zip && `z:${zip}`, employer && `e:${employer}`].filter(Boolean)
    if (!keys.length) continue
    const merged = new Set(keys)
    for (let i = groups.length - 1; i >= 0; i--) {
      if (keys.some(k => groups[i].has(k))) { for (const k of groups[i]) merged.add(k); groups.splice(i, 1) }
    }
    groups.push(merged)
  }
  return groups.length > 1 ? 'addresses and employers that have nothing in common' : null
}

export async function contributionIdentityConflict(db: Db, entityId: string): Promise<string | null> {
  return contributorConflict(await db.many<ContributorRecord>(
    `select distinct coalesce(e.from_name_raw, '') as name, d.raw ->> 'Zip Code' as zip, d.raw ->> 'Employer' as employer
       from edge e join document d on d.id = e.document_id
      where e.from_id = $1 and e.type = 'contributed_to' and e.match_status = 'matched'`, [entityId]))
}
