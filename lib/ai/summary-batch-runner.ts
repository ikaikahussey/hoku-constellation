/**
 * Resumable driver for batch profile summaries (see lib/ai/summary-batch.ts). State lives in `dir`:
 * prepared.jsonl (prompts), skipped.jsonl (no facts or too few records), batches.json, outcomes.jsonl.
 */
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import type Anthropic from '@anthropic-ai/sdk'
import { profileToFacts } from './profile-facts'
import {
  batchRequest, fallbackBody, judgeResult, prepareSummary, saveSummary,
  type PreparedSummary, type SaveOptions,
} from './summary-batch'
import type { Db, EntityRow } from '@/lib/db/types'

/** The slice of the Anthropic client the runner uses (lets tests substitute a fake). */
export interface BatchClient {
  messages: { batches: Pick<Anthropic['messages']['batches'], 'create' | 'retrieve' | 'results'> }
}

export interface RunnerConfig {
  dir: string
  model: string
  save: SaveOptions
  kind?: string
  limit?: number | null
  /** Pick entities at random among those with records (for quality samples). */
  sample?: boolean
  /** Only these entities. */
  ids?: string[] | null
  /** Profiles with fewer distinct source records show the records without a written summary. Default 3. */
  minRecords?: number
  concurrency?: number
  chunk?: number
  pollSeconds?: number
  log?: (msg: string) => void
}

export function createRunner(cfg: RunnerConfig) {
const DIR = cfg.dir
const MODEL = cfg.model
const SAVE = cfg.save
const KIND = cfg.kind
const LIMIT = cfg.limit ?? null
const MIN_RECORDS = cfg.minRecords ?? 3
const CONCURRENCY = cfg.concurrency ?? 8
const CHUNK = cfg.chunk ?? 5000
const POLL_S = cfg.pollSeconds ?? 60
const log = cfg.log ?? ((m: string) => console.log(m))
fs.mkdirSync(DIR, { recursive: true })

const F = {
  prepared: path.join(DIR, 'prepared.jsonl'),
  preparedDone: path.join(DIR, 'prepared.done'),
  skipped: path.join(DIR, 'skipped.jsonl'),
  batches: path.join(DIR, 'batches.json'),
  outcomes: path.join(DIR, 'outcomes.jsonl'),
}

interface BatchRecord { id: string; round: 1 | 2; count: number; collected: boolean }
interface OutcomeLine { entityId: string; round: number; result: 'saved' | 'exists' | 'insufficient' | 'retry' | 'fallback'; errors?: string[] }

// ---------------------------------------------------------------- files

async function* readJsonl<T>(file: string): AsyncGenerator<T> {
  if (!fs.existsSync(file)) return
  const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity })
  for await (const line of rl) if (line.trim()) yield JSON.parse(line) as T
}
const append = (file: string, obj: unknown) => fs.appendFileSync(file, JSON.stringify(obj) + '\n')
const loadBatches = (): BatchRecord[] => fs.existsSync(F.batches) ? JSON.parse(fs.readFileSync(F.batches, 'utf8')) : []
const saveBatches = (b: BatchRecord[]) => fs.writeFileSync(F.batches, JSON.stringify(b, null, 2))

async function loadPrepared(): Promise<Map<string, PreparedSummary>> {
  const m = new Map<string, PreparedSummary>()
  for await (const p of readJsonl<PreparedSummary>(F.prepared)) m.set(p.entityId, p)
  return m
}

async function loadOutcomes(): Promise<Map<string, OutcomeLine>> {
  const m = new Map<string, OutcomeLine>()
  for await (const o of readJsonl<OutcomeLine>(F.outcomes)) m.set(o.entityId, o)
  return m
}

// ---------------------------------------------------------------- prepare

async function prepare(db: Db) {
  if (fs.existsSync(F.preparedDone)) { log(`prepare: already complete in ${DIR}; use another --dir for a new run`); return }
  const seen = new Set<string>()
  for await (const p of readJsonl<PreparedSummary>(F.prepared)) seen.add(p.entityId)
  for await (const s of readJsonl<{ entityId: string }>(F.skipped)) seen.add(s.entityId)

  const params: unknown[] = []
  const where = [`merged_into_id is null`, `not exists (select 1 from summary s where s.entity_id = entity.id)`]
  if (KIND) { params.push(KIND); where.push(`kind = $${params.length}`) } else where.push(`kind in ('person', 'org')`)
  const limit = LIMIT ? ` limit ${Math.max(1, Math.floor(LIMIT))}` : ''
  if (cfg.ids?.length) { params.push(cfg.ids); where.push(`id = any($${params.length}::uuid[])`) }
  if (cfg.sample) where.push(`exists (select 1 from edge x where (x.from_id = entity.id or x.to_id = entity.id) and x.match_status = 'matched')`)
  const entities = (await db.many<EntityRow>(`select id, kind, name from entity where ${where.join(' and ')} order by ${cfg.sample ? 'random()' : 'kind, id'}${limit}`, params))
    .filter(e => !seen.has(e.id))
  log(`prepare: ${entities.length} entities to assemble (${seen.size} already done)`)

  let done = 0, kept = 0
  const queue = [...entities]
  const worker = async () => {
    for (let e = queue.shift(); e; e = queue.shift()) {
      try {
        const facts = await profileToFacts(db, e as EntityRow)
        const records = new Set(facts.map(f => f.documentId)).size
        const p = records >= MIN_RECORDS ? prepareSummary(e, facts) : null
        if (p) { append(F.prepared, p); kept++ } else append(F.skipped, { entityId: e.id, reason: records ? 'too few records' : 'no facts' })
      } catch (err) {
        log(`  ✗ ${e.name} (${e.id}): ${(err as Error).message}`)
      }
      if (++done % 500 === 0) log(`  ${done}/${entities.length} assembled, ${kept} with enough records`)
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length || 1) }, worker))
  fs.writeFileSync(F.preparedDone, new Date().toISOString())
  log(`prepare: ${kept} prompts written, ${done - kept} skipped`)
}

// ---------------------------------------------------------------- submit

async function submitRequests(client: BatchClient, requests: Anthropic.Messages.BatchCreateParams.Request[], round: 1 | 2) {
  const batches = loadBatches()
  for (let i = 0; i < requests.length; i += CHUNK) {
    const chunk = requests.slice(i, i + CHUNK)
    const b = await client.messages.batches.create({ requests: chunk })
    batches.push({ id: b.id, round, count: chunk.length, collected: false })
    saveBatches(batches)
    log(`submit: round ${round} batch ${b.id} with ${chunk.length} requests`)
  }
}

async function submit(client: BatchClient) {
  if (loadBatches().some(b => b.round === 1)) { log('submit: round 1 already submitted'); return }
  const prepared = await loadPrepared()
  if (!prepared.size) { log('submit: nothing prepared'); return }
  await submitRequests(client, [...prepared.values()].map(p => batchRequest(p, MODEL)), 1)
}

// ---------------------------------------------------------------- collect

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

async function waitForBatch(client: BatchClient, id: string) {
  for (;;) {
    const b = await client.messages.batches.retrieve(id)
    if (b.processing_status === 'ended') return b
    const c = b.request_counts
    log(`  ${id}: ${c.succeeded + c.errored + c.expired + c.canceled} done, ${c.processing} processing`)
    await sleep(POLL_S * 1000)
  }
}

async function collect(db: Db, client: BatchClient) {
  const prepared = await loadPrepared()
  const outcomes = await loadOutcomes()
  const author = `model:${MODEL}`

  for (const round of [1, 2] as const) {
    const batches = loadBatches()
    const retries: Array<{ p: PreparedSummary; errors: string[] }> = []
    for (const b of batches.filter(x => x.round === round && !x.collected)) {
      log(`collect: waiting for ${b.id} (round ${round}, ${b.count} requests)`)
      await waitForBatch(client, b.id)
      let saved = 0
      for await (const r of await client.messages.batches.results(b.id)) {
        const p = prepared.get(r.custom_id)
        if (!p) continue
        const prior = outcomes.get(p.entityId)
        if (prior && prior.round >= round && prior.result !== 'retry') continue
        const o = judgeResult(p, r.result)
        let line: OutcomeLine
        if (o.kind === 'ok') {
          line = { entityId: p.entityId, round, result: (await saveSummary(db, p.entityId, o.body, o.cites, author, SAVE)) ? 'saved' : 'exists' }
          if (line.result === 'saved') saved++
        } else if (o.kind === 'insufficient') {
          line = { entityId: p.entityId, round, result: 'insufficient' }
        } else if (round === 1) {
          line = { entityId: p.entityId, round, result: 'retry', errors: o.errors }
          retries.push({ p, errors: o.errors })
        } else {
          const fb = fallbackBody(p)
          const ok = await saveSummary(db, p.entityId, fb.body, fb.cites, 'facts_only', SAVE)
          line = { entityId: p.entityId, round, result: ok ? 'fallback' : 'exists', errors: o.errors }
        }
        append(F.outcomes, line)
        outcomes.set(p.entityId, line)
      }
      b.collected = true
      saveBatches(batches)
      log(`collect: ${b.id} done, ${saved} saved`)
    }
    if (round === 1) {
      // Retries recorded in an earlier, interrupted collect still need their round-2 batch.
      if (!loadBatches().some(b => b.round === 2)) {
        for (const o of outcomes.values()) if (o.result === 'retry' && !retries.some(r => r.p.entityId === o.entityId)) {
          const p = prepared.get(o.entityId); if (p) retries.push({ p, errors: o.errors ?? [] })
        }
        if (retries.length) await submitRequests(client, retries.map(r => batchRequest(r.p, MODEL, r.errors)), 2)
      }
    }
  }
}

// ---------------------------------------------------------------- status

async function status(): Promise<StatusReport> {
  const prepared = await loadPrepared()
  const skipped = fs.existsSync(F.skipped) ? fs.readFileSync(F.skipped, 'utf8').split('\n').filter(Boolean).length : 0
  const counts: Record<string, number> = {}
  for (const o of (await loadOutcomes()).values()) counts[o.result] = (counts[o.result] ?? 0) + 1
  return { dir: DIR, prepared: prepared.size, preparedComplete: fs.existsSync(F.preparedDone), skipped, batches: loadBatches(), outcomes: counts }
}

return { prepare, submit, collect, status }
}

export interface StatusReport {
  dir: string
  prepared: number
  preparedComplete: boolean
  skipped: number
  batches: Array<{ id: string; round: 1 | 2; count: number; collected: boolean }>
  outcomes: Record<string, number>
}
