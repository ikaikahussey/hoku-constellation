import Link from 'next/link'
import type { Metadata } from 'next'
import { unstable_cache } from 'next/cache'
import { getServiceDb } from '@/lib/db/service'
import { latestSession, topicCounts } from '@/lib/db/queries'
import { getCurrentUser } from '@/lib/auth'
import { TOPICS, topicHref } from '@/lib/topics/topics'
import { Header } from '@/components/layout/Header'
import { Footer } from '@/components/layout/Footer'
import { formatNumber } from '@/lib/format'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Topics',
  description: 'Hawaiʻi policy by subject: the bills, news, legislators, and organizations on each topic HOKU Insider follows.',
}

/** Counting every topic reads every bill and a month of news, so the result is kept for ten minutes. */
const loadCounts = unstable_cache(async () => {
  const db = await getServiceDb()
  const session = await latestSession(db)
  return { session, counts: await topicCounts(db, session) }
}, ['topic-counts'], { revalidate: 600 })

export default async function TopicsPage() {
  const [{ session, counts }, user] = await Promise.all([loadCounts(), getCurrentUser()])
  const bySlug = new Map(counts.map(c => [c.slug, c]))
  return (
    <>
      <Header signedIn={!!user} />
      <main className="flex-1 max-w-7xl mx-auto w-full px-4 sm:px-6 lg:px-8 py-8">
        <h1 className="text-3xl font-bold mb-2">Topics</h1>
        <p className="text-muted mb-8 max-w-2xl">Each topic gathers its bills, news coverage, and the people and organizations involved.</p>
        <ul className="grid sm:grid-cols-2 lg:grid-cols-3 gap-x-8">
          {TOPICS.map(t => {
            const c = bySlug.get(t.slug)
            return (
              <li key={t.slug} className="py-5 border-t border-rule">
                <h2 className="text-lg font-bold"><Link href={topicHref(t.slug)}>{t.label}</Link></h2>
                <p className="text-sm mt-1">{t.description}</p>
                <p className="text-xs text-muted mt-2 tabular">
                  {formatNumber(c?.bills ?? 0)} {c?.bills === 1 ? 'measure' : 'measures'}{session ? ` in ${session}` : ''} · {formatNumber(c?.articles ?? 0)} {c?.articles === 1 ? 'article' : 'articles'} in the last 30 days
                </p>
              </li>
            )
          })}
        </ul>
      </main>
      <Footer />
    </>
  )
}
