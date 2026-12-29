/** Cron paths in vercel.json that would miss the app when it is served under `basePath` ('' = root). */
export function misplacedCrons(crons: Array<{ path: string }>, basePath: string): string[] {
  return crons.map(c => c.path).filter(p => !p.startsWith(`${basePath}/api/`))
}
