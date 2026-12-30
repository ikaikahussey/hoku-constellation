import Link from 'next/link'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { getServiceDb } from '@/lib/db/service'
import { listNewsStories, topicActors, topicArticleIds, topicBills, topicLegislators, topicMoney, topicSessions, type TopicMoney } from '@/lib/db/queries'
import { getCurrentUser } from '@/lib/auth'
import { getTopic, topicHref } from '@/lib/topics/topics'
import { Header } from '@/components/layout/Header'
import { Footer } from '@/components/layout/Footer'
import { PaywallGate } from '@/components/layout/PaywallGate'
import { StoryList } from '@/components/news/StoryList'
import { entityHref } from '@/components/search/EntityCard'
import { Badge } from '@/components/ui/Badge'
import { formatCurrency, formatNumber, formatShortDate } from '@/lib/format'

export const dynamic = 'force-dynamic'

const PAGE_SIZE = 10
const NEWS_DAYS = 180
const STORIES = 8

type RawParams = Record<string, string | string[] | undefined>
interface Props { params: Promise<{ slug: string }>; searchParams: Promise<RawParams> }

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() ?? ''
const heading = 'text-xs font-bold uppercase tracking-wide mb-3 pb-1 border-b border-ink'

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const topic = getTopic((await params).slug)
  return topic ? { title: topic.label, description: topic.description } : { title: 'Not found' }
}

export default async function TopicPage({ params, searchParams }: Props) {
  const [{ slug }, sp] = await Promise.all([params, searchParams])
  const topic = getTopic(slug)
  if (!topic) notFound()

  const [db, user] = await Promise.all([getServiceDb(), getCurrentUser()])
  const hasAccess = !!user?.canAccessGated
  const now = new Date()
  const newsSince = new Date(now.getTime() - NEWS_DAYS * 864e5).toISOString().slice(0, 10)
  const moneyYear = now.getUTCFullYear() - 4

  const [sessions, articleIds] = await Promise.all([topicSessions(db, topic), topicArticleIds(db, topic, newsSince)])
  const current = sessions.find(s => s.session === first(sp.session)) ?? sessions[0] ?? null
  const lawsOnly = first(sp.show) === 'law'
  const total = current ? (lawsOnly ? current.laws : current.bills) : 0
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const page = Math.min(pageCount, Math.max(1, Number.parseInt(first(sp.page) || '1', 10) || 1))

  const [bills, legislators, stories, actors] = await Promise.all([
    current ? topicBills(db, topic, current.session, { lawsOnly, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE }) : [],
    current ? topicLegislators(db, topic, current.session) : [],
    articleIds.length ? listNewsStories(db, { articleIds, limit: STORIES }) : { rows: [], total: 0 },
    topicActors(db, articleIds),
  ])
  const money = hasAccess ? await topicMoney(db, actors.map(a => a.id), `${moneyYear}-01-01`) : new Map<string, TopicMoney>()

  const href = (q: { session?: string; law?: boolean; page?: number }) => {
    const u = new URLSearchParams()
    const session = q.session ?? current?.session
    if (session && session !== sessions[0]?.session) u.set('session', session)
    if (q.law ?? lawsOnly) u.set('show', 'law')
    if (q.page && q.page > 1) u.set('page', String(q.page))
    const s = u.toString()
    return s ? `${topicHref(slug)}?${s}` : topicHref(slug)
  }
  const amount = (n: number | undefined) => (n ? formatCurrency(n) : '—')

  return (
    <>
      <Header signedIn={!!user} />
      <main className="flex-1 max-w-7xl mx-auto w-full px-4 sm:px-6 lg:px-8 py-8">
        <nav aria-label="Breadcrumb" className="flex flex-wrap gap-x-2 text-sm text-muted mb-4">
          <Link href="/topics">Topics</Link>
          <span aria-hidden="true">/</span>
          <span className="text-ink">{topic.label}</span>
        </nav>
        <header className="mb-8 pb-6 border-b border-ink">
          <h1 className="text-3xl sm:text-4xl font-bold mb-2">{topic.label}</h1>
          <p className="text-muted max-w-2xl">{topic.description}</p>
        </header>

        <div className="flex flex-col lg:flex-row gap-10">
          <div className="flex-1 min-w-0 space-y-12">
            <section aria-labelledby="bills">
              <h2 id="bills" className="text-xl font-bold mb-2">Bills and resolutions</h2>
              {current ? (
                <>
                  <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm mb-3 tabular" data-testid="topic-bill-filters">
                    {lawsOnly ? <Link href={href({ law: false })}>All ({formatNumber(current.bills)})</Link> : <strong>All ({formatNumber(current.bills)})</strong>}
                    {lawsOnly ? <strong>Became law ({formatNumber(current.laws)})</strong> : <Link href={href({ law: true })}>Became law ({formatNumber(current.laws)})</Link>}
                    <span className="text-muted">
                      {sessions.length === 1 ? `${current.session} session` : <>Session: {sessions.map(s => (
                        <span key={s.session} className="mr-2">{s.session === current.session ? <strong className="text-ink">{s.session}</strong> : <Link href={href({ session: s.session })}>{s.session}</Link>}</span>
                      ))}</>}
                    </span>
                  </div>
                  <ul className="divide-y divide-rule border-y border-rule">
                    {bills.map(b => (
                      <li key={b.id} className="py-3" data-testid="topic-bill">
                        <div className="flex flex-wrap items-baseline justify-between gap-x-4">
                          <p className="line-clamp-3 min-w-0"><Link href={`/bills/${b.id}`} className="font-bold">{b.measure ?? 'Measure'}</Link> <span className="text-xs">{b.title}</span></p>
                          <p className="text-xs text-muted tabular">{b.became_law && <Badge variant="outline" className="mr-2">Law</Badge>}{formatShortDate(b.last_action)}</p>
                        </div>
                        {b.description && <p className="text-sm mt-1 line-clamp-2">{b.description}</p>}
                        {b.status && <p className="text-xs text-muted mt-1 line-clamp-1">Latest action: {b.status}</p>}
                      </li>
                    ))}
                  </ul>
                  {bills.length === 0 && <p className="text-sm text-muted py-3">No measures on this topic have become law in {current.session}.</p>}
                  {pageCount > 1 && (
                    <nav aria-label="Pagination" className="flex items-center justify-between mt-4 text-sm">
                      {page > 1 ? <Link href={href({ page: page - 1 })} rel="prev">← Previous</Link> : <span className="text-muted">← Previous</span>}
                      <span className="text-muted tabular">Page {page} of {pageCount}</span>
                      {page < pageCount ? <Link href={href({ page: page + 1 })} rel="next">Next →</Link> : <span className="text-muted">Next →</span>}
                    </nav>
                  )}
                </>
              ) : <p className="text-sm text-muted">No measures on file for this topic.</p>}
            </section>

            <section aria-labelledby="news">
              <h2 id="news" className="text-xl font-bold">Latest news</h2>
              <StoryList stories={stories.rows} />
            </section>
          </div>

          <div className="w-full lg:w-80 flex-shrink-0 space-y-10">
            <section aria-labelledby="introducers">
              <h2 id="introducers" className={heading}>Lead introducers{current ? `, ${current.session}` : ''}</h2>
              {legislators.length ? (
                <ol className="space-y-1.5 text-sm">
                  {legislators.map(l => (
                    <li key={l.id} className="flex justify-between gap-3">
                      {l.slug ? <Link href={`/person/${l.slug}`}>{l.name}</Link> : <span>{l.name}</span>}
                      <span className="text-muted tabular whitespace-nowrap">{l.lead} led, {l.total} total</span>
                    </li>
                  ))}
                </ol>
              ) : <p className="text-sm text-muted">No introducers on file.</p>}
            </section>

            <section aria-labelledby="actors">
              <h2 id="actors" className={heading}>Most often in the news</h2>
              {actors.length ? (
                <ol className="space-y-1.5 text-sm" data-testid="topic-actors">
                  {actors.map(a => {
                    const to = entityHref(a.kind, a.slug, a.id)
                    return (
                      <li key={a.id} className="flex justify-between gap-3">
                        {to ? <Link href={to}>{a.name}</Link> : <span>{a.name}</span>}
                        <span className="text-muted tabular whitespace-nowrap">{a.articles} {a.articles === 1 ? 'article' : 'articles'}</span>
                      </li>
                    )
                  })}
                </ol>
              ) : <p className="text-sm text-muted">No one named in recent coverage.</p>}
            </section>

            {actors.length > 0 && (
              <section aria-labelledby="money">
                <h2 id="money" className={heading}>Campaign money since {moneyYear}</h2>
                <PaywallGate hasAccess={hasAccess} location="topic_money" description="Campaign contributions given and received by the people and organizations on this topic are available to subscribers.">
                  <table className="w-full text-sm" data-testid="topic-money">
                    <thead><tr className="text-left text-xs"><th scope="col" className="pb-1">Name</th><th scope="col" className="pb-1 text-right">Gave</th><th scope="col" className="pb-1 pl-3 text-right">Received</th></tr></thead>
                    <tbody>
                      {actors.map(a => (
                        <tr key={a.id} className="border-t border-rule align-top">
                          <td className="py-1.5 pr-2">{a.name}</td>
                          <td className="py-1.5 text-right tabular">{hasAccess ? amount(money.get(a.id)?.given) : '$0,000'}</td>
                          <td className="py-1.5 pl-3 text-right tabular">{hasAccess ? amount(money.get(a.id)?.received) : '$0,000'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <p className="text-xs text-muted mt-2">All state campaign contributions on file for the names above. The money is not tied to this topic.</p>
                </PaywallGate>
              </section>
            )}

            <p className="text-xs text-muted">
              Records are placed on this page automatically, by words in a bill’s title and description or an article’s headline and
              description. News and names cover the last {NEWS_DAYS} days.
            </p>
          </div>
        </div>
      </main>
      <Footer />
    </>
  )
}
