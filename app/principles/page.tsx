import type { Metadata } from 'next'
import Link from 'next/link'
import { getSessionUser } from '@/lib/auth'
import { PRINCIPLES } from '@/lib/principles'
import { Header } from '@/components/layout/Header'
import { Footer } from '@/components/layout/Footer'

export const metadata: Metadata = { title: 'Data principles', description: 'The rules HOKU Insider follows for the records and summaries it publishes.' }

export default async function PrinciplesPage() {
  const user = await getSessionUser()
  return (
    <>
      <Header signedIn={!!user} />
      <main className="flex-1 max-w-3xl mx-auto w-full px-4 sm:px-6 py-12 prose">
        <h1 className="text-3xl sm:text-4xl font-bold">Data principles</h1>
        {PRINCIPLES.map((p, i) => (
          <section key={p.id} id={p.id}>
            <h2>{i + 1}. {p.title}</h2>
            <p>{p.body}</p>
          </section>
        ))}
        <p>See also the <Link href="/methodology">methodology</Link>, <Link href="/accuracy">accuracy statement</Link>, and <Link href="/coverage">coverage</Link>. Found an error? <Link href="/corrections/new?page=/principles">Report it</Link>.</p>
      </main>
      <Footer />
    </>
  )
}
