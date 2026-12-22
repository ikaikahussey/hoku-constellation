#!/usr/bin/env -S npx tsx --tsconfig tsconfig.scripts.json
/**
 * Make Campaign Spending Commission records verifiable (lib/ops/csc-repair.ts): merge the unlinked legacy
 * contribution copies into the official records, then link every record to its own public entry.
 *
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/db/repair-csc-sources.ts [--apply] [--skip-merge] [--skip-urls]
 *
 * Without --apply the merge runs in a transaction that is rolled back and the urls are not written.
 * Safe to re-run. Env: DATABASE_URL.
 */
import { getServiceDb, closeServiceDb } from '@/lib/db/service'
import { SocrataClient } from '@/lib/import/clients/socrata'
import { CSC_DOMAIN, discoverResources, recordUrl, rekeyRow } from '@/lib/import/sources/csc'
import { mergeLegacyContributions, refreshRecordUrls } from '@/lib/ops/csc-repair'

const flag = (f: string) => process.argv.includes(`--${f}`)
const apply = flag('apply')
class Rollback extends Error {}

async function liveUrls(): Promise<Map<string, Set<string>>> {
  const soda = new SocrataClient(CSC_DOMAIN)
  const out = new Map<string, Set<string>>()
  for (const d of await discoverResources(console.log)) {
    const urls = new Set<string>()
    let n = 0
    const expected = await soda.count(d.id)
    for (;;) {
      const rows = await soda.query(d.id, { limit: 20000, offset: n })
      for (const r of rows) { const u = recordUrl(d.id, d.kind, rekeyRow(r, d.fields)); if (u) urls.add(u) }
      n += rows.length
      if (rows.length < 20000) break
    }
    // A short read would wrongly flag records, so it stops the run.
    if (n < expected) throw new Error(`${d.id}: read ${n} of ${expected} rows`)
    console.log(`live ${d.id} (${d.kind}): ${n} rows, ${urls.size} distinct links`)
    out.set(d.id, urls)
  }
  return out
}

;(async () => {
  const live = flag('skip-urls') ? null : await liveUrls()
  const db = await getServiceDb()
  try {
    if (!flag('skip-merge')) {
      try {
        await db.transaction(async tx => {
          await tx.query('set local statement_timeout = 0')
          console.log('merge:', JSON.stringify(await mergeLegacyContributions(tx), null, 2))
          if (!apply) throw new Rollback()
        })
      } catch (e) { if (!(e instanceof Rollback)) throw e; console.log('merge rolled back (no --apply)') }
    }
    if (live && apply) console.log('urls:', JSON.stringify(await refreshRecordUrls(db, live), null, 2))
  } finally { await closeServiceDb() }
})().catch(e => { console.error(e); process.exit(1) })
