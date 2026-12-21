/**
 * Entity profile summaries through the Message Batches API (50% cheaper than live calls).
 *
 * Pipeline (driven by scripts/db/batch-summaries.ts, resumable from a state directory):
 *   1. prepare  — for each entity without a summary, assemble facts and build the prompt
 *                 (same system prompt, schema and validator as live narratives in lib/ai/claude.ts).
 *   2. submit   — send the prompts as message batches.
 *   3. collect  — validate each result: every sentence must cite facts it was given. Valid results
 *                 are saved with per-sentence citation markers (lib/ai/summary-format.ts) so each
 *                 sentence links to its source document. Rejected results are retried once with the
 *                 validator's errors; anything still invalid falls back to the cited facts themselves.
 */
import type Anthropic from '@anthropic-ai/sdk'
import type { Db, EntityRow } from '@/lib/db/types'
import { buildPrompt, factsOnly, JSON_SCHEMA, OutputSchema } from './claude'
import { validateCitedSentences, type Fact } from './citations'
import { toCitedBody } from './summary-format'

export const DEFAULT_BATCH_MODEL = 'claude-haiku-5-5'
/** Facts sent per entity. Keeps prompts well under Haiku 5.5's 100K-token price threshold. */
export const MAX_FACTS = 60
export const MAX_SENTENCES = 8

export const SUMMARY_RULES = [
  'Write for HOKU Insider readers: journalists, lobbyists, and civic researchers in Hawaiʻi.',
  'Use full names on first mention; surname only after.',
  'Amounts in USD with commas. Dates as Month YYYY when only the year and month are known.',
  'Do not editorialize or speculate. State only what the cited documents show.',
]

export function summaryTask(entity: Pick<EntityRow, 'kind' | 'name'>): string {
  return entity.kind === 'person'
    ? `Write a concise, neutral profile summary of ${entity.name}. Cover their roles, political contributions, lobbying activity, board memberships, property holdings, and government contracts as documented.`
    : `Write a concise, neutral profile summary of the organization ${entity.name}. Cover political contributions, lobbying activity, key officers, government contracts, and property holdings as documented.`
}

/** Most informative facts first; "mentioned in" news edges only fill leftover room. */
export function selectFacts(facts: Fact[], max = MAX_FACTS): Fact[] {
  const primary = facts.filter(f => f.kind !== 'mentioned_in')
  const mentions = facts.filter(f => f.kind === 'mentioned_in')
  return [...primary, ...mentions].slice(0, max)
}

/** One prepared entity: everything needed to submit, validate and save without re-reading the db. */
export interface PreparedSummary {
  entityId: string
  kind: string
  name: string
  system: string
  user: string
  /** Handle (D1…) → document id. */
  handles: Record<string, string>
  /** Facts as sent, for the facts-only fallback. */
  facts: Array<{ documentId: string; text: string }>
}

export function prepareSummary(entity: Pick<EntityRow, 'id' | 'kind' | 'name'>, allFacts: Fact[]): PreparedSummary | null {
  const facts = selectFacts(allFacts)
  if (!facts.length) return null
  const { system, user, byHandle, handled } = buildPrompt({ task: summaryTask(entity), facts, rules: SUMMARY_RULES, maxSentences: MAX_SENTENCES })
  return {
    entityId: entity.id, kind: entity.kind, name: entity.name, system, user,
    handles: Object.fromEntries(byHandle),
    facts: handled.map(f => ({ documentId: f.documentId, text: f.text })),
  }
}

export function batchRequest(p: PreparedSummary, model: string, retryErrors?: string[]): Anthropic.Messages.BatchCreateParams.Request {
  const user = retryErrors?.length
    ? `${p.user}\n\nYour previous answer was rejected: ${retryErrors.join('; ')}. Every sentence needs at least one valid handle.`
    : p.user
  return {
    custom_id: p.entityId,
    params: {
      model,
      max_tokens: 8000,
      output_config: { effort: 'medium', format: { type: 'json_schema', schema: JSON_SCHEMA as unknown as Record<string, unknown> } },
      system: p.system,
      messages: [{ role: 'user', content: user }],
    },
  }
}

export type Outcome =
  | { kind: 'ok'; body: string; cites: string[]; sentences: number }
  | { kind: 'insufficient' }
  | { kind: 'retry'; errors: string[] }

/** Judge one batch result against the facts that were sent. */
export function judgeResult(p: PreparedSummary, result: Anthropic.Messages.MessageBatchResult): Outcome {
  if (result.type !== 'succeeded') return { kind: 'retry', errors: [`batch result ${result.type}`] }
  const msg = result.message
  if (msg.stop_reason === 'refusal') return { kind: 'retry', errors: ['model declined the request'] }
  if (msg.stop_reason === 'max_tokens') return { kind: 'retry', errors: ['model output was truncated'] }
  const text = msg.content.filter((b): b is Anthropic.Messages.TextBlock => b.type === 'text').map(b => b.text).join('')
  let out: { insufficient: boolean; sentences: Array<{ text: string; cites: string[] }> }
  try { out = OutputSchema.parse(JSON.parse(text)) } catch (e) { return { kind: 'retry', errors: [`unparseable output: ${(e as Error).message.slice(0, 120)}`] } }
  if (out.insufficient && out.sentences.length === 0) return { kind: 'insufficient' }
  const v = validateCitedSentences(out.sentences, new Map(Object.entries(p.handles)))
  if (!v.ok) return { kind: 'retry', errors: v.errors }
  if (v.sentences.length > MAX_SENTENCES) return { kind: 'retry', errors: [`too many sentences (${v.sentences.length} > ${MAX_SENTENCES})`] }
  const { body, cites } = toCitedBody(v.sentences)
  return { kind: 'ok', body, cites, sentences: v.sentences.length }
}

/** Facts-only fallback: the source facts themselves, each citing its own document. */
export function fallbackBody(p: PreparedSummary): { body: string; cites: string[] } {
  return toCitedBody(factsOnly(p.facts.map(f => ({ ...f })), MAX_SENTENCES).slice(0, MAX_SENTENCES))
}

export interface SaveOptions { model: string; status: 'draft' | 'published'; tier: 'free' | 'paid' }

/**
 * Save a summary unless the entity already has one (keeps reruns idempotent).
 * Returns false when skipped.
 */
export async function saveSummary(db: Db, entityId: string, body: string, cites: string[], author: string, opts: SaveOptions): Promise<boolean> {
  const row = await db.one<{ id: string }>(
    `insert into summary(entity_id, body, cites, author, status, tier)
     select $1, $2, $3, $4, $5, $6
     where not exists (select 1 from summary where entity_id = $1)
     returning id`,
    [entityId, body, cites, author, opts.status, opts.tier])
  return !!row
}
