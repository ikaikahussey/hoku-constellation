import Link from 'next/link'
import type { SummarySource } from '@/lib/db/queries/summaries'
import { parseCitedBody } from '@/lib/ai/summary-format'
import { documentTitle } from '@/components/documents/DocumentTable'
import { sourceLabel } from '@/components/documents/labels'
import { UNVERIFIED_NOTE } from '@/components/documents/SourceLink'

/** External source URL when the record has one; otherwise the document page on HOKU Insider. */
export function sourceHref(s: Pick<SummarySource, 'id' | 'url'>): string {
  return s.url && /^https?:\/\//i.test(s.url) ? s.url : `/documents/${s.id}`
}

function SourceLink({ s, children, className }: { s: SummarySource; children: React.ReactNode; className?: string }) {
  const href = sourceHref(s)
  return href.startsWith('/')
    ? <Link href={href} className={className}>{children}</Link>
    : <a href={href} target="_blank" rel="noopener noreferrer" className={className}>{children}</a>
}

/**
 * A summary whose sentences each link to their source documents, followed by a numbered source list.
 * `cites` order matches the [n] markers in `body` (lib/ai/summary-format.ts).
 */
export function CitedSummary({ body, cites, sources }: { body: string; cites: string[]; sources: SummarySource[] }) {
  const byId = new Map(sources.map(s => [s.id, s]))
  const segments = parseCitedBody(body)
  return (
    <div className="space-y-4">
      <p className="text-[17px] leading-relaxed">
        {segments.map((seg, i) => (
          <span key={i}>
            {seg.text}
            {seg.refs.map(n => {
              const s = byId.get(cites[n - 1])
              return s
                ? <sup key={n}><SourceLink s={s} className="text-link hover:underline ml-0.5">[{n}]</SourceLink></sup>
                : <sup key={n} className="ml-0.5 text-muted">[{n}]</sup>
            })}
            {' '}
          </span>
        ))}
      </p>
      {cites.length > 0 && (
        <ol className="text-sm text-muted list-decimal pl-5 space-y-1">
          {cites.map((id, i) => {
            const s = byId.get(id)
            return (
              <li key={id} value={i + 1}>
                {s ? (
                  <>
                    <SourceLink s={s} className="text-link hover:underline">{documentTitle(s)}</SourceLink>
                    {' — '}{sourceLabel(s.source)}{s.doc_date ? `, ${s.doc_date}` : ''}
                    {!s.url && <span title={UNVERIFIED_NOTE} className="font-bold"> (unverified)</span>}
                  </>
                ) : 'Source record unavailable'}
              </li>
            )
          })}
        </ol>
      )}
    </div>
  )
}
