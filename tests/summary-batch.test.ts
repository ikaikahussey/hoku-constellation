/**
 * Batch profile summaries: prompt preparation, result validation, cited storage format and sources.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type Anthropic from '@anthropic-ai/sdk'
import { createTestDb, type TestDb } from './helpers/pglite'
import { profileToFacts } from '@/lib/ai/profile-facts'
import {
  batchRequest, fallbackBody, judgeResult, prepareSummary, saveSummary, selectFacts, MAX_SENTENCES,
  type PreparedSummary,
} from '@/lib/ai/summary-batch'
import { toCitedBody, parseCitedBody, hasCitationMarkers } from '@/lib/ai/summary-format'
import { getSummarySources } from '@/lib/db/queries'
import { sourceHref } from '@/components/profile/CitedSummary'
import type { EntityRow } from '@/lib/db/types'

let db: TestDb
const S: Record<string, string> = {}
let n = 0

const ent = async (kind: string, name: string) =>
  (await db.one<{ id: string }>(`insert into entity(kind, name, identifiers, attributes) values ($1,$2,'{}','{}') returning id`, [kind, name]))!.id
const doc = async (title: string, url: string | null) =>
  (await db.one<{ id: string }>(`insert into document(source, doc_type, title, url, doc_date, raw, checksum) values ('csc','filing',$1,$2,'2027-01-15','{}',$3) returning id`,
    [title, url, `sb${n++}`.padEnd(64, '0')]))!.id
const edge = async (type: string, from: string, to: string, docId: string, amount?: number) =>
  db.query(`insert into edge(type, from_id, to_id, document_id, amount, start_date, attributes, match_status, from_name_raw, to_name_raw)
    values ($1,$2,$3,$4,$5,'2027-01-15','{}'::jsonb,'matched',(select name from entity where id = $2),(select name from entity where id = $3))`,
    [type, from, to, docId, amount ?? null])

function succeeded(json: unknown, stop: Anthropic.Messages.StopReason = 'end_turn'): Anthropic.Messages.MessageBatchResult {
  return {
    type: 'succeeded',
    message: {
      id: 'msg_x', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', stop_reason: stop, stop_sequence: null,
      content: [{ type: 'text', text: typeof json === 'string' ? json : JSON.stringify(json), citations: null }],
      usage: { input_tokens: 1, output_tokens: 1 },
    } as unknown as Anthropic.Messages.Message,
  }
}

let prepared: PreparedSummary

beforeAll(async () => {
  db = await createTestDb()
  S.person = await ent('person', 'Jane Doe')
  S.org = await ent('org', 'Acme Corp')
  S.lonely = await ent('person', 'No Records')
  S.doc1 = await doc('FEC filing 1', 'https://www.fec.gov/data/receipts/?id=1')
  S.doc2 = await doc('Corp filing', null)
  await edge('contributed_to', S.person, S.org, S.doc1, 5000)
  await edge('officer_of', S.person, S.org, S.doc2)
  const person = (await db.one<EntityRow>(`select * from entity where id = $1`, [S.person]))!
  prepared = prepareSummary(person, await profileToFacts(db, person))!
})
afterAll(async () => { await db?.end() })

describe('prepareSummary', () => {
  it('builds a prompt whose handles map to the source documents', () => {
    expect(prepared.entityId).toBe(S.person)
    expect(Object.values(prepared.handles).sort()).toEqual([S.doc1, S.doc2].sort())
    expect(prepared.user).toMatch(/D1/)
    expect(prepared.user).toMatch(/Jane Doe contributed \$5,000 to Acme Corp \(January 15, 2027\)/)
    expect(prepared.system).toMatch(/Use only the facts provided/)
  })

  it('returns null when an entity has no facts', async () => {
    const lonely = (await db.one<EntityRow>(`select * from entity where id = $1`, [S.lonely]))!
    expect(prepareSummary(lonely, await profileToFacts(db, lonely))).toBeNull()
  })

  it('keeps substantive facts ahead of news mentions when capping', () => {
    const facts = [
      ...Array.from({ length: 70 }, (_, i) => ({ documentId: `m${i}`, text: `mention ${i}`, kind: 'mentioned_in' })),
      { documentId: 'c1', text: 'contribution', kind: 'contributed_to' },
    ]
    const picked = selectFacts(facts, 60)
    expect(picked).toHaveLength(60)
    expect(picked[0].documentId).toBe('c1')
  })
})

describe('batchRequest', () => {
  it('targets Haiku with the structured-output schema and the entity id as custom_id', () => {
    const r = batchRequest(prepared, 'claude-haiku-5-5')
    expect(r.custom_id).toBe(S.person)
    expect(r.params.model).toBe('claude-haiku-5-5')
    expect(r.params.output_config?.format?.type).toBe('json_schema')
    expect(r.params.messages[0].content).toBe(prepared.user)
  })
  it('appends validator errors on a retry', () => {
    const r = batchRequest(prepared, 'claude-haiku-5-5', ['sentence 1 has no citation'])
    expect(r.params.messages[0].content).toMatch(/previous answer was rejected: sentence 1 has no citation/)
  })
})

describe('judgeResult', () => {
  const handleFor = (docId: string) => Object.entries(prepared.handles).find(([, d]) => d === docId)![0]

  it('accepts cited sentences and stores per-sentence markers', () => {
    const o = judgeResult(prepared, succeeded({ insufficient: false, sentences: [
      { text: 'Jane Doe contributed $5,000 to Acme Corp in January 2027.', cites: [handleFor(S.doc1)] },
      { text: 'Doe is an officer of Acme Corp.', cites: [handleFor(S.doc2), handleFor(S.doc1)] },
    ] }))
    expect(o.kind).toBe('ok')
    if (o.kind !== 'ok') return
    expect(o.cites).toEqual([S.doc1, S.doc2])
    expect(o.body).toBe('Jane Doe contributed $5,000 to Acme Corp in January 2027. [1] Doe is an officer of Acme Corp. [2][1]')
  })

  it('sends an uncited sentence to retry', () => {
    const o = judgeResult(prepared, succeeded({ insufficient: false, sentences: [{ text: 'Jane Doe is influential.', cites: [] }] }))
    expect(o.kind).toBe('retry')
  })

  it('sends a sentence citing a handle it was not given to retry', () => {
    const o = judgeResult(prepared, succeeded({ insufficient: false, sentences: [{ text: 'Jane Doe owns land.', cites: ['D99'] }] }))
    expect(o).toMatchObject({ kind: 'retry' })
    if (o.kind === 'retry') expect(o.errors.join()).toMatch(/unknown source/)
  })

  it('rejects too many sentences, truncation, refusals, bad JSON and errored requests', () => {
    const many = Array.from({ length: MAX_SENTENCES + 1 }, () => ({ text: 'Jane Doe contributed to Acme Corp.', cites: [handleFor(S.doc1)] }))
    expect(judgeResult(prepared, succeeded({ insufficient: false, sentences: many })).kind).toBe('retry')
    expect(judgeResult(prepared, succeeded({ insufficient: false, sentences: [] }, 'max_tokens')).kind).toBe('retry')
    expect(judgeResult(prepared, succeeded({ insufficient: false, sentences: [] }, 'refusal')).kind).toBe('retry')
    expect(judgeResult(prepared, succeeded('{not json')).kind).toBe('retry')
    expect(judgeResult(prepared, { type: 'errored', error: { type: 'error', error: { type: 'api_error', message: 'x' } } } as unknown as Anthropic.Messages.MessageBatchResult).kind).toBe('retry')
  })

  it('reports insufficient facts', () => {
    expect(judgeResult(prepared, succeeded({ insufficient: true, sentences: [] })).kind).toBe('insufficient')
  })
})

describe('cited body format', () => {
  it('round-trips sentences and markers', () => {
    const { body, cites } = toCitedBody([
      { text: 'A did B.', documentIds: ['x', 'y'] },
      { text: 'C did D.', documentIds: ['y'] },
    ])
    expect(cites).toEqual(['x', 'y'])
    expect(parseCitedBody(body)).toEqual([{ text: 'A did B.', refs: [1, 2] }, { text: 'C did D.', refs: [2] }])
    expect(hasCitationMarkers(body)).toBe(true)
    expect(hasCitationMarkers('Plain old bio.')).toBe(false)
  })

  it('facts-only fallback cites each fact by its own document', () => {
    const { body, cites } = fallbackBody(prepared)
    expect(cites.sort()).toEqual([S.doc1, S.doc2].sort())
    expect(parseCitedBody(body).every(s => s.refs.length === 1)).toBe(true)
  })
})

describe('saving and sources', () => {
  it('saves once per entity and returns sources in cite order with links', async () => {
    const o = judgeResult(prepared, succeeded({ insufficient: false, sentences: [
      { text: 'Doe is an officer of Acme Corp.', cites: [Object.entries(prepared.handles).find(([, d]) => d === S.doc2)![0]] },
      { text: 'Jane Doe contributed $5,000 to Acme Corp.', cites: [Object.entries(prepared.handles).find(([, d]) => d === S.doc1)![0]] },
    ] }))
    if (o.kind !== 'ok') throw new Error('expected ok')
    const opts = { model: 'claude-haiku-5-5', status: 'draft' as const, tier: 'paid' as const }
    expect(await saveSummary(db, S.person, o.body, o.cites, 'model:claude-haiku-5-5', opts)).toBe(true)
    expect(await saveSummary(db, S.person, o.body, o.cites, 'model:claude-haiku-5-5', opts)).toBe(false)

    const row = await db.one<{ body: string; cites: string[]; status: string; author: string }>(`select body, cites, status, author from summary where entity_id = $1`, [S.person])
    expect(row).toMatchObject({ status: 'draft', author: 'model:claude-haiku-5-5' })
    expect(row!.cites).toEqual([S.doc2, S.doc1])

    const sources = await getSummarySources(db, row!.cites)
    expect(sources.map(s => s.id)).toEqual([S.doc2, S.doc1])
    expect(sourceHref(sources[1])).toBe('https://www.fec.gov/data/receipts/?id=1')
    expect(sourceHref(sources[0])).toBe(`/documents/${S.doc2}`)
  })
})

describe('runner end to end (fake Batches API)', () => {
  it('prepares, submits, retries rejected output once, falls back, and saves cited summaries', async () => {
    const fs = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const { createRunner } = await import('@/lib/ai/summary-batch-runner')
    const t = await createTestDb()
    try {
      const e = async (kind: string, name: string) => (await t.one<{ id: string }>(`insert into entity(kind, name, identifiers, attributes) values ($1,$2,'{}','{}') returning id`, [kind, name]))!.id
      const d = async (title: string) => (await t.one<{ id: string }>(`insert into document(source, doc_type, title, url, doc_date, raw, checksum) values ('csc','filing',$1,'https://example.gov/x','2027-01-15','{}',$2) returning id`, [title, `rn${n++}`.padEnd(64, '0')]))!.id
      const good = await e('person', 'Good Answer')
      const fixed = await e('person', 'Fixed On Retry')
      const broken = await e('person', 'Never Valid')
      const empty = await e('person', 'Nothing Known')
      const org = await e('org', 'Target Org')
      for (const p of [good, fixed, broken]) {
        await t.query(`insert into edge(type, from_id, to_id, document_id, amount, start_date, attributes, match_status, from_name_raw, to_name_raw)
          values ('contributed_to',$1,$2,$3,100,'2027-01-15','{}'::jsonb,'matched','x','y')`, [p, org, await d(`doc for ${p}`)])
      }
      void empty

      const submitted: Array<{ id: string; reqs: Array<{ custom_id: string; params: { messages: Array<{ content: unknown }> } }> }> = []
      const client = {
        messages: { batches: {
          create: async (p: { requests: unknown[] }) => { const id = `b${submitted.length}`; submitted.push({ id, reqs: p.requests as never }); return { id } },
          retrieve: async () => ({ processing_status: 'ended', request_counts: { processing: 0, succeeded: 0, errored: 0, expired: 0, canceled: 0 } }),
          results: async (id: string) => {
            const b = submitted.find(x => x.id === id)!
            const out = b.reqs.map(r => {
              const user = String(r.params.messages[0].content)
              const retry = /previously|previous answer was rejected/.test(user)
              const name = /summary of (?:the organization )?(.+?)\. Cover/.exec(user)![1]
              const ok = name === 'Good Answer' || name === 'Target Org' || (name === 'Fixed On Retry' && retry)
              const sentences = ok ? [{ text: `${name} contributed $100 in January 2027.`, cites: ['D1'] }] : [{ text: `${name} is notable.`, cites: [] }]
              return { custom_id: r.custom_id, result: succeeded({ insufficient: false, sentences }) }
            })
            return (async function* () { yield* out })()
          },
        } },
      }
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-'))
      const runner = createRunner({ dir, model: 'claude-haiku-5-5', save: { model: 'claude-haiku-5-5', status: 'draft', tier: 'paid' }, minRecords: 1, pollSeconds: 0, log: () => {} })
      await runner.prepare(t)
      await runner.submit(client as never)
      await runner.collect(t, client as never)
      // Re-running is a no-op.
      await runner.submit(client as never)
      await runner.collect(t, client as never)

      const st = await runner.status()
      expect(st.skipped).toBe(1)
      expect(submitted).toHaveLength(2)
      expect(submitted[1].reqs.map(r => r.custom_id).sort()).toEqual([fixed, broken].sort())
      expect(st.outcomes).toEqual({ saved: 3, fallback: 1 })

      const rows = await t.many<{ entity_id: string; author: string; body: string; cites: string[] }>(`select entity_id, author, body, cites from summary`)
      expect(rows).toHaveLength(4)
      expect(rows.find(r => r.entity_id === broken)!.author).toBe('facts_only')
      expect(rows.find(r => r.entity_id === fixed)!.author).toBe('model:claude-haiku-5-5')
      for (const r of rows) { expect(hasCitationMarkers(r.body)).toBe(true); expect(r.cites.length).toBeGreaterThan(0) }
    } finally { await t.end() }
  })
})

describe('minimum number of records', () => {
  it('prepares a profile with three source records and skips one with two', async () => {
    const fs = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const { createRunner } = await import('@/lib/ai/summary-batch-runner')
    const t = await createTestDb()
    try {
      const e = async (kind: string, name: string) => (await t.one<{ id: string }>(`insert into entity(kind, name, identifiers, attributes) values ($1,$2,'{}','{}') returning id`, [kind, name]))!.id
      const org = await e('org', 'Target Org')
      const add = async (person: string, count: number) => {
        for (let i = 0; i < count; i++) {
          const doc = (await t.one<{ id: string }>(`insert into document(source, doc_type, title, url, doc_date, raw, checksum) values ('csc','filing','x','https://example.gov/x','2027-01-15','{}',$1) returning id`, [`mr${n++}`.padEnd(64, '0')]))!.id
          await t.query(`insert into edge(type, from_id, to_id, document_id, amount, start_date, attributes, match_status, from_name_raw, to_name_raw)
            values ('contributed_to',$1,$2,$3,$4,'2027-01-15','{}'::jsonb,'matched','x','y')`, [person, org, doc, 100 + i])
        }
      }
      const two = await e('person', 'Two Records')
      const three = await e('person', 'Three Records')
      await add(two, 2)
      await add(three, 3)
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-min-'))
      const runner = createRunner({ dir, model: 'm', save: { model: 'm', status: 'draft', tier: 'paid' }, kind: 'person', log: () => {} })
      await runner.prepare(t)
      const ids = (f: string) => fs.readFileSync(path.join(dir, f), 'utf8').trim().split('\n').map(l => JSON.parse(l))
      expect(ids('prepared.jsonl').map(p => p.entityId)).toEqual([three])
      expect(ids('skipped.jsonl')).toEqual([{ entityId: two, reason: 'too few records' }])
    } finally { await t.end() }
  })
})

describe('fact-check on cited bodies', () => {
  it('ignores [n] source markers', async () => {
    const { factCheckSummary } = await import('@/lib/ai/fact-check')
    const row = (await db.one<{ id: string; body: string; cites: string[] }>(`select id, body, cites from summary where entity_id = $1`, [S.person]))!
    expect(row.body).toMatch(/\[1\]/)
    const r = await factCheckSummary(db, { entityId: S.person, summaryId: row.id, body: row.body, cites: row.cites, entityName: 'Jane Doe' })
    expect(r.issues.filter(i => /\[\d+\]/.test(JSON.stringify(i)))).toEqual([])
  })
})
