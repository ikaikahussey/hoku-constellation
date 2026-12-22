/**
 * Convert profile edges into Fact objects for generateCitedNarrative.
 *
 * Each EdgeView becomes one plain-English fact sentence tied to its document_id.
 * The sentence must be understandable on its own — the model never sees the raw edge.
 */
import type { Db, EntityRow } from '@/lib/db/types'
import type { EdgeView, PersonProfile, OrgProfile } from '@/lib/analytics/types'
import type { Fact } from './citations'
import { canonicalPersonName, normalize } from '@/lib/entity-match'
import { contributionIdentityConflict } from './identity-check'
import { getPersonProfile } from '@/lib/analytics/profiles/person-profile'
import { getOrgProfile } from '@/lib/analytics/profiles/org-profile'

// ---------------------------------------------------------------- edge → fact

function amountOf(edge: EdgeView): number | null {
  const n = edge.amount == null ? NaN : Number(edge.amount)
  return Number.isFinite(n) ? n : null
}

const usd = (n: number) => `$${n.toLocaleString('en-US', n % 1 ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : undefined)}`

/** " $5,000", or nothing when the record has no amount. */
function amount(edge: EdgeView): string {
  const n = amountOf(edge)
  return n == null ? '' : ` ${usd(n)}`
}

/** The amount after a noun it describes: " ($5,000)". */
const paren = (edge: EdgeView) => amount(edge).replace(/^ (.+)$/, ' ($1)')

/** YYYY-MM-DD. The `pg` driver returns date columns as Date objects at local midnight. */
function dateStr(edge: EdgeView): string | null {
  // Legacy lobbyist rows hold January 1 of the registration period, not the date on the record.
  if (edge.doc_source === 'hawaii_ethics') return null
  const d = (edge.start_date ?? edge.doc_date ?? null) as unknown
  if (d == null) return null
  if (d instanceof Date) return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  return String(d).slice(0, 10)
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

function dateSuffix(edge: EdgeView): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr(edge) ?? '')
  return m ? ` (${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]})` : ''
}

const nameWords = (s: string) => normalize(s).split(' ').filter(w => w.length > 1).sort().join(' ')

/**
 * The profile name, unless the record names the party differently beyond word order, case and initials:
 * "HGEA PAC" is not HGEA, and "Ann & Lee Example" is not Ann Example. Then the name on the record.
 */
function partyName(name: string | null | undefined, raw: string | null | undefined): string {
  if (!raw?.trim()) return name ?? 'Unknown'
  if (name && nameWords(name) === nameWords(raw)) return name
  const orgLike = /\b(inc|llc|llp|ltd|corp|co|pac|company)\b\.?$/i.test(raw)
  return orgLike ? raw.trim() : canonicalPersonName(raw)
}

function from(edge: EdgeView): string {
  return partyName(edge.from_name, edge.from_name_raw)
}

function to(edge: EdgeView): string {
  return partyName(edge.to_name, edge.to_name_raw)
}

/** CSC files a candidate committee's money under the candidate ("Last, First"); the committee is the party. */
const campaign = (edge: EdgeView, kind: string | null | undefined, raw: string | null | undefined) =>
  edge.doc_source === 'csc' && kind === 'person' && raw?.includes(',') ? "'s campaign" : ''
const toCampaign = (edge: EdgeView) => `${to(edge)}${campaign(edge, edge.to_kind, edge.to_name_raw)}`
const fromCampaign = (edge: EdgeView) => `${from(edge)}${campaign(edge, edge.from_kind, edge.from_name_raw)}`

/** A gift of goods or services. Only such records carry a category; older imports left the flag itself unset. */
const isInKind = (edge: EdgeView) => edge.type === 'contributed_to' &&
  (edge.attributes?.non_monetary === true || !!edge.attributes?.non_monetary_category)

const TRANSACTIONS = new Set<string>(['contributed_to', 'spent_with', 'loaned_to', 'awarded_contract', 'awarded_grant'])

/** Convert a single edge into a readable fact sentence. */
export function edgeToFact(edge: EdgeView): Fact | null {
  if (!edge.document_id) return null
  // Refunds and de-obligations are not contributions, purchases or awards.
  const value = amountOf(edge)
  if (TRANSACTIONS.has(edge.type) && value != null && value <= 0) return null
  let text: string

  switch (edge.type) {
    case 'contributed_to':
      text = isInKind(edge)
        ? `${from(edge)} gave ${toCampaign(edge)} goods or services${amount(edge) && ` valued at${amount(edge)}`}${dateSuffix(edge)}.`
        : `${from(edge)} contributed${amount(edge)} to ${toCampaign(edge)}${dateSuffix(edge)}.`
      break
    case 'lobbied_for':
      text = `${from(edge)} registered as a lobbyist for ${to(edge)}${dateSuffix(edge)}.`
      break
    case 'lobbied_on':
      text = `${from(edge)} lobbied on ${to(edge)}${dateSuffix(edge)}.`
      break
    case 'employed_by':
      text = `${from(edge)} was listed as employed by ${to(edge)}${edge.role ? ` as ${edge.role}` : ''}${dateSuffix(edge)}.`
      break
    case 'officer_of':
      text = `${from(edge)} was listed as an officer of ${to(edge)}${edge.role ? ` (${edge.role})` : ''}${dateSuffix(edge)}.`
      break
    case 'director_of':
      text = `${from(edge)} was listed as a director of ${to(edge)}${dateSuffix(edge)}.`
      break
    case 'member_of':
      text = `${from(edge)} was listed as a member of ${to(edge)}${dateSuffix(edge)}.`
      break
    case 'appointed_to':
      text = `${from(edge)} was appointed to ${to(edge)}${dateSuffix(edge)}.`
      break
    case 'confirmed_by':
      text = `${from(edge)} was confirmed by ${to(edge)}${dateSuffix(edge)}.`
      break
    case 'testified_on':
      text = `${from(edge)} testified${edge.role ? ` (${edge.role})` : ''} on ${to(edge)}${dateSuffix(edge)}.`
      break
    case 'voted_on':
      text = `${from(edge)} voted on ${to(edge)}${edge.role ? ` (${edge.role})` : ''}${dateSuffix(edge)}.`
      break
    case 'owns':
      text = `${from(edge)} owns ${to(edge)}${paren(edge)}${dateSuffix(edge)}.`
      break
    case 'leases':
      text = `${from(edge)} leases ${to(edge)}${paren(edge)}${dateSuffix(edge)}.`
      break
    case 'disclosed_interest':
      text = `${from(edge)} disclosed a financial interest in ${to(edge)}${dateSuffix(edge)}.`
      break
    case 'awarded_contract':
      text = `${from(edge)} awarded a${amount(edge)} contract to ${to(edge)}${dateSuffix(edge)}.`
      break
    case 'awarded_grant':
      text = `${from(edge)} awarded a${amount(edge)} grant to ${to(edge)}${dateSuffix(edge)}.`
      break
    case 'spent_with':
      text = `${fromCampaign(edge)} spent${amount(edge)} with ${to(edge)}${dateSuffix(edge)}.`
      break
    case 'loaned_to':
      text = `${from(edge)} loaned${amount(edge)} to ${toCampaign(edge)}${dateSuffix(edge)}.`
      break
    case 'mentioned_in':
      text = `${from(edge)} was mentioned in ${edge.doc_title ?? to(edge)}${dateSuffix(edge)}.`
      break
    default:
      text = `${from(edge)} ${edge.type.replace(/_/g, ' ')} ${to(edge)}${paren(edge)}${dateSuffix(edge)}.`
  }

  return {
    documentId: edge.document_id,
    text,
    date: dateStr(edge),
    kind: edge.type,
    amount: amountOf(edge),
    from: from(edge),
    to: to(edge),
    names: [from(edge), to(edge), edge.from_name, edge.from_name_raw, edge.to_name, edge.to_name_raw, edge.type === 'mentioned_in' ? edge.doc_title : null].filter((n): n is string => !!n),
  }
}

/**
 * Convert a batch of edges to facts. Two facts with the same text and the same public link are one
 * record imported twice; without a link the document id decides.
 */
export function edgesToFacts(edges: EdgeView[]): Fact[] {
  const seen = new Set<string>()
  const facts: Fact[] = []
  // The dated copy of a lobbyist registration goes first, so the undated legacy copy is the one dropped.
  const ordered = [...edges].sort((a, b) => Number(a.doc_source === 'hawaii_ethics') - Number(b.doc_source === 'hawaii_ethics'))
  // Committees also report each in-kind gift as an expenditure of the same amount to the donor. No money was spent.
  const key = (a: string | null, b: string | null, e: EdgeView) => `${a}:${b}:${amountOf(e)}:${dateStr(e)}`
  const gifts = new Set(edges.filter(isInKind).map(e => key(e.to_id, e.from_id, e)))
  for (const edge of ordered) {
    if (edge.type === 'spent_with' && gifts.has(key(edge.from_id, edge.to_id, edge))) continue
    const fact = edgeToFact(edge)
    if (!fact) continue
    const id = `${edge.doc_url ?? fact.documentId}:${edge.type === 'lobbied_for' ? `${edge.from_id}:${edge.to_id}` : fact.text}`
    if (seen.has(id)) continue
    seen.add(id)
    facts.push(fact)
  }
  return facts
}

// ---------------------------------------------------------------- profile → facts

function personProfileFacts(profile: PersonProfile): Fact[] {
  const sections: EdgeView[][] = [
    profile.roles,
    profile.donationsGiven,
    profile.donationsReceived,
    profile.lobbying,
    profile.testimony,
    profile.boards,
    profile.property,
    profile.disclosure,
    profile.contracts,
  ]
  return edgesToFacts(sections.flat())
}

function orgProfileFacts(profile: OrgProfile): Fact[] {
  const sections: EdgeView[][] = [
    profile.contributions,
    profile.lobbying,
    profile.officers,
    profile.contracts,
    profile.properties,
    profile.mentions,
  ]
  return edgesToFacts(sections.flat())
}

/**
 * Assemble all facts for an entity by fetching its profile and converting edges.
 * Returns an empty array when the entity has no edges worth summarizing.
 */
export async function profileToFacts(db: Db, entity: EntityRow): Promise<Fact[]> {
  const id = entity.id
  if (entity.kind === 'person') {
    const profile = await getPersonProfile(db, id)
    // Contributions that may come from several people of the same name are left out.
    if (profile.donationsGiven.length && await contributionIdentityConflict(db, id)) profile.donationsGiven = []
    return personProfileFacts(profile)
  }
  if (entity.kind === 'org') {
    const profile = await getOrgProfile(db, id)
    return orgProfileFacts(profile)
  }
  // bills, dockets, parcels, offices — not summarized yet
  return []
}
