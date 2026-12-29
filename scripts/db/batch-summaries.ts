#!/usr/bin/env -S npx tsx --tsconfig tsconfig.scripts.json
/**
 * Write cited profile summaries for every person and org through the Message Batches API.
 *
 *   DATABASE_URL=… ANTHROPIC_API_KEY=… npx tsx --tsconfig tsconfig.scripts.json scripts/db/batch-summaries.ts run \
 *     [--dir=.batch/summaries] [--kind=person|org] [--limit=N] [--sample] [--ids=uuid,uuid] [--model=claude-haiku-5-5] \
 *     [--status=draft|published] [--tier=free|paid] [--concurrency=8] [--chunk=5000] [--poll=60]
 *
 * Commands (each is safe to re-run; progress lives in --dir):
 *   prepare  assemble facts and prompts for entities without a summary → <dir>/prepared.jsonl
 *   submit   send prepared prompts as message batches → <dir>/batches.json
 *   collect  wait for batches, validate citations, save summaries; failures go to a retry batch,
 *            then to the facts-only fallback
 *   status   show progress
 *   run      prepare + submit + collect
 *
 * --sample picks entities at random among those with records. A state directory holds one run: give the
 * full run its own --dir, or it resumes the sample.
 *
 * Every saved sentence carries markers ([1], [2]) into summary.cites, so profile pages can link
 * each sentence to its source document.
 */
import path from 'node:path'
import Anthropic from '@anthropic-ai/sdk'
import { getServiceDb, closeServiceDb } from '@/lib/db/service'
import { DEFAULT_BATCH_MODEL } from '@/lib/ai/summary-batch'
import { createRunner } from '@/lib/ai/summary-batch-runner'

const argv = process.argv.slice(2)
const command = argv.find(a => !a.startsWith('--')) ?? 'status'
const value = (k: string) => argv.filter(a => a.startsWith(`--${k}=`)).map(a => a.slice(k.length + 3))[0]
const MODEL = value('model') ?? DEFAULT_BATCH_MODEL
const runner = createRunner({
  dir: path.resolve(value('dir') ?? '.batch/summaries'),
  model: MODEL,
  kind: value('kind'),
  limit: value('limit') ? Number(value('limit')) : null,
  sample: argv.includes('--sample'),
  ids: value('ids')?.split(',').filter(Boolean) ?? null,
  concurrency: Number(value('concurrency') ?? '8'),
  chunk: Number(value('chunk') ?? '5000'),
  pollSeconds: Number(value('poll') ?? '60'),
  save: {
    model: MODEL,
    status: (value('status') ?? 'draft') as 'draft' | 'published',
    tier: (value('tier') ?? 'paid') as 'free' | 'paid',
  },
})

;(async () => {
  const report = async () => console.log(JSON.stringify(await runner.status(), null, 2))
  if (command === 'status') return report()
  const known = ['prepare', 'submit', 'collect', 'run']
  if (!known.includes(command)) throw new Error(`unknown command ${command}`)
  const needsDb = ['prepare', 'collect', 'run'].includes(command)
  const needsApi = ['submit', 'collect', 'run'].includes(command)
  if (needsApi && !process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY is not set')
  const db = needsDb ? await getServiceDb() : null
  const client = needsApi ? new Anthropic() : null
  try {
    console.log(`batch-summaries ${command}: model=${MODEL}`)
    if (command === 'prepare' || command === 'run') await runner.prepare(db!)
    if (command === 'submit' || command === 'run') await runner.submit(client!)
    if (command === 'collect' || command === 'run') await runner.collect(db!, client!)
    await report()
  } finally {
    if (db) await closeServiceDb()
  }
})().catch(e => { console.error(e); process.exit(1) })
