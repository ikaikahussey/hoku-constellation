#!/usr/bin/env -S npx tsx --tsconfig tsconfig.scripts.json
/**
 * Reattach federal awards to the recipients their records name, date legacy lobbyist registrations and
 * mark in-kind contributions, all from the source records (lib/ops/match-repair.ts). Deletes nothing.
 *
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/db/repair-matches.ts [--apply]
 *
 * Without --apply everything runs in a transaction that is rolled back. Safe to re-run. Env: DATABASE_URL.
 */
import { getServiceDb, closeServiceDb } from '@/lib/db/service'
import { repairAwardRecipients, repairInKindFlags, repairLegacyLobbyistDates } from '@/lib/ops/match-repair'

const apply = process.argv.includes('--apply')
class Rollback extends Error {}

;(async () => {
  const db = await getServiceDb()
  try {
    await db.transaction(async tx => {
      await tx.query('set local statement_timeout = 0')
      console.log('awards:', JSON.stringify(await repairAwardRecipients(tx), null, 2))
      console.log('lobbyist registrations dated:', await repairLegacyLobbyistDates(tx))
      console.log('contributions marked in-kind:', await repairInKindFlags(tx))
      if (!apply) throw new Rollback()
    })
    console.log('applied')
  } catch (e) {
    if (!(e instanceof Rollback)) throw e
    console.log('rolled back (no --apply)')
  } finally { await closeServiceDb() }
})().catch(e => { console.error(e); process.exit(1) })
