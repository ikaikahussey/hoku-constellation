import type { Db } from '../types'
import { TOPICS, topicRegex, type Topic } from '@/lib/topics/topics'

/**
 * Read models for topic pages (/topics). Records are matched to a topic when the page is read, by the word
 * lists in lib/topics/topics.ts; nothing is stored. Governor's messages are left out: their titles name
 * the bill or the appointee, not a subject.
 */

/** Articles must name someone HOKU Insider tracks: that drops wire copy with no Hawaiʻi link. Letters are left out. */
const LOCAL_ARTICLE = `d.source = 'news' and d.doc_type = 'article' and coalesce(d.title, '') !~* '^letters?( to the editor)?:'
  and exists (select 1 from edge m where m.document_id = d.id and m.type = 'mentioned_in' and m.match_status = 'matched')`
const ARTICLE_TEXT = `concat_ws(' ', d.title, d.raw ->> 'description', d.raw ->> 'categories')`
const IS_BILL = `b.kind = 'bill' and b.merged_into_id is null and coalesce(b.attributes ->> 'measure_type', '') <> 'GM'`
const BECAME_LAW = `coalesce(b.attributes ->> 'current_status' ~ '^Act [0-9]+', false)`
/** "RELATING TO …" titles name the subject; resolution titles are full sentences, so they are held to the phrases. */
const billMatch = (title: string, phrases: string) =>
  `((b.attributes ->> 'title' ~* '^relating to' and b.attributes ->> 'title' ~* ${title})
    or concat_ws(' ', b.attributes ->> 'title', b.attributes ->> 'description') ~* ${phrases})`

export interface TopicCount { slug: string; bills: number; articles: number }

/** Newest legislative session with a measure on file. */
export async function latestSession(db: Db): Promise<string | null> {
  return (await db.one<{ s: string | null }>(`select max(b.attributes ->> 'session') s from entity b where ${IS_BILL}`))?.s ?? null
}

/** Measures in a session, and articles from the last 30 days, for every topic. */
export async function topicCounts(db: Db, session: string | null, now = new Date()): Promise<TopicCount[]> {
  const slugs = TOPICS.map(t => t.slug)
  const titles = TOPICS.map(t => topicRegex(t.billTitle))
  const phrases = TOPICS.map(t => topicRegex(t.phrases))
  const since = new Date(now.getTime() - 30 * 864e5).toISOString().slice(0, 10)
  const [bills, articles] = await Promise.all([
    db.many<{ slug: string; n: number }>(
      `select t.slug, count(*)::int n from entity b cross join unnest($1::text[], $2::text[], $3::text[]) as t(slug, title, phrases)
        where ${IS_BILL} and b.attributes ->> 'session' = $4 and ${billMatch('t.title', 't.phrases')} group by 1`, [slugs, titles, phrases, session]),
    db.many<{ slug: string; n: number }>(
      `with recent as materialized (select ${ARTICLE_TEXT} txt from document d where d.doc_date >= $3::date and ${LOCAL_ARTICLE})
       select t.slug, count(*)::int n from recent r cross join unnest($1::text[], $2::text[]) as t(slug, phrases)
        where r.txt ~* t.phrases group by 1`, [slugs, phrases, since]),
  ])
  const of = (rows: Array<{ slug: string; n: number }>, slug: string) => rows.find(r => r.slug === slug)?.n ?? 0
  return slugs.map(slug => ({ slug, bills: of(bills, slug), articles: of(articles, slug) }))
}

export interface TopicSession { session: string; bills: number; laws: number }

/** Sessions with at least one measure on the topic, newest first. */
export async function topicSessions(db: Db, topic: Topic): Promise<TopicSession[]> {
  return db.many<TopicSession>(
    `select b.attributes ->> 'session' session, count(*)::int bills, count(*) filter (where ${BECAME_LAW})::int laws
       from entity b where ${IS_BILL} and b.attributes ->> 'session' is not null and ${billMatch('$1', '$2')} group by 1 order by 1 desc`,
    [topicRegex(topic.billTitle), topicRegex(topic.phrases)])
}

export interface TopicBill {
  id: string; measure: string | null; title: string | null; description: string | null; status: string | null
  last_action: string | null; became_law: boolean
}

/** Measures on the topic, most recent action first. */
export async function topicBills(db: Db, topic: Topic, session: string, opts: { lawsOnly?: boolean; limit?: number; offset?: number } = {}): Promise<TopicBill[]> {
  return db.many<TopicBill>(
    `select b.id, b.attributes ->> 'measure_number' measure, b.attributes ->> 'title' title, b.attributes ->> 'description' description,
            b.attributes ->> 'current_status' status, d.raw -> 'statusHistory' -> -1 ->> 'date' last_action, ${BECAME_LAW} became_law
       from entity b left join document d on d.source = 'capitol_measures' and d.source_record_id = b.identifiers ->> 'measure'
      where ${IS_BILL} and b.attributes ->> 'session' = $3 and ${billMatch('$1', '$2')} ${opts.lawsOnly ? `and ${BECAME_LAW}` : ''}
      order by last_action desc nulls last, b.name limit $4 offset $5`,
    [topicRegex(topic.billTitle), topicRegex(topic.phrases), session, Math.min(opts.limit ?? 25, 100), opts.offset ?? 0])
}

export interface TopicLegislator { id: string; name: string; slug: string | null; lead: number; total: number }

/** Legislators who introduced the most measures on the topic in a session. `lead` counts those listing them first. */
export async function topicLegislators(db: Db, topic: Topic, session: string, limit = 10): Promise<TopicLegislator[]> {
  return db.many<TopicLegislator>(
    `select p.id, p.name, p.attributes ->> 'slug' slug, count(distinct b.id) filter (where e.role = 'introducer')::int lead, count(distinct b.id)::int total
       from entity b join edge e on e.type = 'sponsored' and e.to_id = b.id and e.match_status = 'matched' join entity p on p.id = e.from_id
      where ${IS_BILL} and b.attributes ->> 'session' = $3 and ${billMatch('$1', '$2')}
      group by p.id order by lead desc, total desc, p.name limit $4`,
    [topicRegex(topic.billTitle), topicRegex(topic.phrases), session, limit])
}

/** Articles on the topic since a date (ids only; listNewsStories assembles the stories). */
export async function topicArticleIds(db: Db, topic: Topic, since: string): Promise<string[]> {
  return (await db.many<{ id: string }>(
    `select d.id from document d where d.doc_date >= $2::date and ${LOCAL_ARTICLE} and ${ARTICLE_TEXT} ~* $1`,
    [topicRegex(topic.phrases), since])).map(r => r.id)
}

export interface TopicActor { id: string; kind: string; name: string; slug: string | null; articles: number }

/** People and organizations named most often in the given articles. The outlets that published them are left out. */
export async function topicActors(db: Db, articleIds: string[], limit = 12): Promise<TopicActor[]> {
  if (!articleIds.length) return []
  return db.many<TopicActor>(
    `with outlets as (select distinct public.entity_match_key(raw ->> 'outlet_name') k from document where id = any($1::uuid[]))
     select n.id, n.kind, n.name, n.attributes ->> 'slug' slug, count(distinct e.document_id)::int articles
       from edge e join entity n on n.id = e.from_id
      where e.document_id = any($1::uuid[]) and e.type = 'mentioned_in' and e.match_status = 'matched' and n.kind in ('person', 'org')
        and not exists (select 1 from outlets where k = public.entity_match_key(n.name))
      group by n.id order by articles desc, n.name limit $2`, [articleIds, limit])
}

export interface TopicMoney { given: number; received: number }

/** Campaign contributions given and received by each entity since a date. Subscriber content: call only for users with access. */
export async function topicMoney(db: Db, entityIds: string[], since: string): Promise<Map<string, TopicMoney>> {
  if (!entityIds.length) return new Map()
  const sum = (side: 'from_id' | 'to_id') =>
    `(select sum(e.amount) from edge e where e.type = 'contributed_to' and e.${side} = x.id and e.match_status = 'matched' and e.start_date >= $2::date)::text`
  const rows = await db.many<{ id: string; given: string | null; received: string | null }>(
    `select x.id, ${sum('from_id')} given, ${sum('to_id')} received from unnest($1::uuid[]) as x(id)`, [entityIds, since])
  return new Map(rows.map(r => [r.id, { given: Number(r.given ?? 0), received: Number(r.received ?? 0) }]))
}
