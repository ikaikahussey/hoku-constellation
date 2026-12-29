import { test, expect, type Page } from '@playwright/test'

const BASE = process.env.E2E_BASE_PATH ?? ''
const APP = `http://localhost:${process.env.E2E_WEB_PORT ?? 3110}`
const FRONT = BASE ? `http://localhost:${process.env.E2E_FRONT_PORT ?? 3111}` : APP
const at = (path: string) => `${FRONT}${BASE}${path}`

async function logIn(page: Page, next = '/account') {
  await page.goto(at(`/auth/login?next=${next}`))
  await page.getByLabel(/email/i).fill('reader@example.com')
  await page.getByLabel(/password/i).fill('correct-password')
  await page.getByRole('button', { name: /^log in$/i }).click()
}

test.describe('sign-in through the site’s own address', () => {
  test('email sign-in reaches the account page; sign-out ends it', async ({ page }) => {
    await logIn(page)
    await expect(page).toHaveURL(at('/account'))
    await expect(page.getByText('reader@example.com')).toBeVisible()
    await page.getByRole('button', { name: /sign out|log out/i }).click()
    await expect(page).not.toHaveURL(at('/account'))
    await page.goto(at('/account'))
    await expect(page).toHaveURL(/\/auth\/login/)
  })
  test('a wrong password shows the error', async ({ page }) => {
    await page.goto(at('/auth/login'))
    await page.getByLabel(/email/i).fill('reader@example.com')
    await page.getByLabel(/password/i).fill('nope-nope-nope')
    await page.getByRole('button', { name: /^log in$/i }).click()
    await expect(page.getByText(/invalid email or password/i)).toBeVisible()
  })
  test('Google sign-in returns to the public address, signed in', async ({ page }) => {
    await page.goto(at('/auth/login?next=/account'))
    await page.getByRole('button', { name: /google/i }).click()
    await expect(page).toHaveURL(at('/account'))
    await expect(page.getByText('reader@example.com')).toBeVisible()
  })
  test('a new account is signed in', async ({ page }) => {
    await page.goto(at('/auth/signup'))
    await page.getByLabel(/full name/i).fill('Test Reader')
    await page.getByLabel(/email/i).fill('reader@example.com')
    await page.getByLabel(/password/i).fill('correct-password')
    await page.getByRole('button', { name: /create account/i }).click()
    await expect(page).toHaveURL(at('/search'))
    await page.goto(at('/account'))
    await expect(page.getByText('reader@example.com')).toBeVisible()
  })
})

test.describe('served under a path', () => {
  test.skip(!BASE, 'root run')

  test('public pages load with every asset and link inside the path', async ({ page, request }) => {
    const bad: string[] = []
    page.on('response', r => { if (r.url().startsWith(FRONT) && r.status() >= 400) bad.push(`${r.status()} ${r.url()}`) })
    page.on('requestfailed', r => { if (r.url().startsWith(FRONT) && r.failure()?.errorText !== 'net::ERR_ABORTED') bad.push(`failed ${r.url()}`) })
    for (const path of ['', '/pricing', '/explore', '/documents', '/news', '/coverage', '/methodology', '/accuracy', '/terms', '/privacy', '/auth/login', '/person/josh-green', '/org/hawaiian-electric-industries', '/search?q=green']) {
      expect((await page.goto(at(path), { waitUntil: 'networkidle' }))?.status(), path).toBe(200)
      const outside = await page.evaluate(base => [...document.querySelectorAll('a[href],form[action],link[href],script[src],img[src]')]
        .map(e => e.getAttribute('href') ?? e.getAttribute('action') ?? e.getAttribute('src') ?? '')
        .filter(u => u.startsWith('/') && u !== base && !u.startsWith(`${base}/`) && !u.startsWith(`${base}?`)), BASE)
      expect(outside, path).toEqual([])
    }
    expect(bad).toEqual([])
    const manifest = await (await request.get(at('/manifest.webmanifest'))).json()
    expect(manifest.start_url).toBe(`${BASE}/`)
    expect((await request.get(`${FRONT}${manifest.icons[0].src}`)).status()).toBe(200)
  })
  test('search, filters and client navigation stay inside the path', async ({ page }) => {
    await page.goto(at('/search?q=green'))
    await page.getByRole('link', { name: /Josh Green/ }).first().click()
    await expect(page).toHaveURL(at('/person/josh-green'))
    await page.goto(at('/documents'))
    await page.getByRole('search', { name: 'Search documents' }).getByRole('button').first().click()
    await expect(page).toHaveURL(new RegExp(`${BASE}/documents`))
  })
  test('protected pages send visitors to log in at the public address', async ({ page }) => {
    await page.goto(at('/workspace'))
    await expect(page).toHaveURL(at('/auth/login?next=%2Fworkspace'))
  })
  test('a form posted from the public address is accepted', async ({ page }) => {
    await logIn(page, '/corrections/new?page=/coverage')
    await expect(page).toHaveURL(/corrections\/new/)
    await page.getByRole('main').locator('textarea').first().fill('The figure on this page is out of date.')
    await page.getByRole('main').getByRole('button').last().click()
    await expect(page).toHaveURL(/done=1/)
    expect(page.url().startsWith(at('/corrections/new'))).toBe(true)
  })
  test('old addresses redirect to the new one and nothing loops', async ({ request }) => {
    const get = (path: string) => request.get(`${APP}${path}`, { maxRedirects: 0 })
    for (const [from, to] of [['/', ''], ['/person/josh-green', '/person/josh-green'], ['/search?q=a%20b', '/search?q=a%20b'], ['/api/calendar/abc.ics', '/api/calendar/abc.ics']]) {
      const r = await get(from)
      expect(r.status(), from).toBe(307)
      expect(r.headers().location, from).toBe(at(to))
    }
    expect((await get(`${BASE}/pricing`)).status()).toBe(200)
    expect((await get(BASE)).status()).toBe(200)
    expect((await request.get(at('/api/cron/ops'))).status()).toBe(401)
  })
})
