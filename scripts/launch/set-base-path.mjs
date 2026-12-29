#!/usr/bin/env node
/**
 * Points the cron paths in vercel.json at the path the site is served under.
 *   node scripts/launch/set-base-path.mjs /insiders      # hoku.fm/insiders
 *   node scripts/launch/set-base-path.mjs /              # back to a domain root
 */
import { readFileSync, writeFileSync } from 'node:fs'

const arg = process.argv[2]
if (!arg || !/^\/([a-z0-9-]+)?$/.test(arg)) {
  console.error('Usage: node scripts/launch/set-base-path.mjs /<path>   (lowercase letters, digits, hyphens; "/" for the root)')
  process.exit(1)
}
const base = arg === '/' ? '' : arg
const file = new URL(process.env.VERCEL_JSON ?? '../../vercel.json', import.meta.url)
const config = JSON.parse(readFileSync(file, 'utf8'))
config.crons = config.crons.map(c => ({ ...c, path: base + c.path.replace(/^.*?(?=\/api\/)/, '') }))
writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`)
console.log(config.crons.map(c => c.path).join('\n'))
