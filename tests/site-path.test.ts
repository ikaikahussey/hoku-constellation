/** Serving the site under a path of another domain (NEXT_PUBLIC_SITE_URL=https://hoku.fm/<path>). */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { misplacedCrons } from '@/lib/launch/crons'

const ROOT = new URL('..', import.meta.url).pathname
const site = async (url?: string) => {
  vi.resetModules()
  vi.stubEnv('NEXT_PUBLIC_SITE_URL', url)
  return import('@/lib/site')
}
afterEach(() => vi.unstubAllEnvs())

describe('site address', () => {
  it('is a domain root by default', async () => {
    const s = await site(undefined)
    expect([s.SITE_URL, s.BASE_PATH, s.appPath('/pricing'), s.publicUrl('https://preview.vercel.app')])
      .toEqual(['https://constellation.hoku.fm', '', '/pricing', 'https://preview.vercel.app'])
  })
  it('takes the path from NEXT_PUBLIC_SITE_URL', async () => {
    const s = await site(' https://hoku.fm/insiders/ ')
    expect([s.SITE_URL, s.SITE_ORIGIN, s.BASE_PATH, s.appPath('/pricing'), s.publicUrl('https://internal.example')])
      .toEqual(['https://hoku.fm/insiders', 'https://hoku.fm', '/insiders', '/insiders/pricing', 'https://hoku.fm/insiders'])
  })
})

describe('cron paths', () => {
  it('match the root today and are flagged when the site moves', () => {
    const { crons } = JSON.parse(readFileSync(join(ROOT, 'vercel.json'), 'utf8')) as { crons: Array<{ path: string }> }
    const base = crons[0].path.replace(/\/api\/.*$/, '')
    expect(misplacedCrons(crons, base)).toEqual([])
    expect(misplacedCrons(crons, `${base}/elsewhere`)).toHaveLength(crons.length)
  })
  it('are rewritten by set-base-path, there and back', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'vercel-')), 'vercel.json')
    copyFileSync(join(ROOT, 'vercel.json'), file)
    const run = (arg: string) => execFileSync('node', [join(ROOT, 'scripts/launch/set-base-path.mjs'), arg], { env: { ...process.env, VERCEL_JSON: pathToFileURL(file).href } })
    const crons = () => (JSON.parse(readFileSync(file, 'utf8')) as { crons: Array<{ path: string }> }).crons
    run('/'); const root = crons()
    run('/insiders'); expect(misplacedCrons(crons(), '/insiders')).toEqual([])
    run('/intelligence'); expect(misplacedCrons(crons(), '/intelligence')).toEqual([])
    run('/'); expect(crons()).toEqual(root)
  })
})

it('plain links, form actions and fetches use appPath()', () => {
  const walk = (dir: string): string[] => readdirSync(dir).flatMap(n => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : /\.tsx$/.test(n) ? [p] : [] })
  const hits = ['app', 'components'].flatMap(d => walk(join(ROOT, d))).flatMap(f => {
    const text = readFileSync(f, 'utf8')
    return [...text.matchAll(/<(?:a|form|img)\b[^>]*?\b(?:href|action|src)=(?:"|\{[`'"])\/|fetch\([`'"]\//g)].map(m => `${relative(ROOT, f)}: ${m[0]}`)
  })
  expect(hits, 'These break when the site is served under a path; wrap the path in appPath()').toEqual([])
})
