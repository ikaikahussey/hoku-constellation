/** Shown wherever a record has no public link: the record stays visible, marked as unverified. */
export const UNVERIFIED_NOTE = 'Unverified: no link to a public copy of this record is available.'

/** A record's source: a link to the public record, or the source name flagged "unverified". */
export function SourceLink({ url, source }: { url: string | null | undefined; source: string }) {
  const label = source.replace(/_/g, ' ')
  if (url) return <a href={url} target="_blank" rel="noopener noreferrer">{label}</a>
  return <span title={UNVERIFIED_NOTE}>{label} <span className="font-bold">(unverified)</span></span>
}
