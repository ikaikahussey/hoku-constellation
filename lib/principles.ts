/**
 * Data principles published at /principles, in display order. To add one, append an entry: the page
 * numbers and renders whatever is here. `id` is the page anchor (/principles#<id>), so keep it stable
 * once published. Wording is public policy: get the owner's approval before changing it.
 */
export interface Principle {
  id: string
  title: string
  body: string
}

export const PRINCIPLES: readonly Principle[] = [
  { id: 'accuracy', title: 'Accuracy comes first', body: 'We would rather leave something out than get it wrong.' },
  { id: 'verifiable', title: 'Everything is verifiable', body: 'Each record and each sentence in a summary links to its source.' },
  { id: 'specific-links', title: 'Links are specific', body: 'A source link opens the record itself, not a general page or a whole dataset.' },
  { id: 'unverified-flagged', title: 'Unverified records are flagged, not hidden', body: 'A public record we can’t verify stays visible and is clearly marked.' },
  { id: 'gaps', title: 'Gaps are acceptable', body: 'Our records may be incomplete, and a missing record is not evidence that something did not happen.' },
]
