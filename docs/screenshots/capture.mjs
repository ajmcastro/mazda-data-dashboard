// Takes the README screenshots from the SYNTHETIC demo data: `make screenshots` (needs Google Chrome).
// Starts the demo API (:8000), the Mac dashboard (:5173) and the phone app (:5174), shoots, and stops them.
// The 3D car is drawn from the owner's own 3D models where this machine has them (models3d/<id>/car.glb, M73):
// only a picture of it goes into the repository (the licence allows showing the model), never the file.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import puppeteer from 'puppeteer-core'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const out = path.dirname(fileURLToPath(import.meta.url))
const CHROME =
  process.env.CHROME_PATH ??
  ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync)
if (!CHROME) throw new Error('Google Chrome not found: set CHROME_PATH')

const inUse = (port) =>
  new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1')
    s.on('connect', () => (s.destroy(), resolve(true)))
    s.on('error', () => resolve(false))
  })
for (const port of [8000, 5173, 5174]) {
  if (await inUse(port)) throw new Error(`port ${port} is in use: stop make dev / make mobile-dev first`)
}

const children = []
function start(cmd, args, cwd, env = {}) {
  const child = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, detached: true, stdio: 'ignore' })
  children.push(child)
}
const stopAll = () => children.forEach((c) => { try { process.kill(-c.pid) } catch {} })
process.on('exit', stopAll)
process.on('SIGINT', () => process.exit(1))

async function waitFor(url) {
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(url)).ok) return } catch {}
    await new Promise((r) => setTimeout(r, 500))
  }
  throw new Error(`${url} did not start`)
}

start('uv', ['run', 'uvicorn', 'mazda_dash.api.app:app', '--port', '8000'], path.join(root, 'backend'), { MAZDA_DB_PREFIX: 'demo-', MAZDA_DEMO_MESH: '1' })
start('npm', ['run', 'dev', '--', '--port', '5173', '--strictPort'], path.join(root, 'frontend'))
start('npm', ['run', 'dev'], path.join(root, 'mobile'))
await Promise.all([waitFor('http://127.0.0.1:8000/api/health'), waitFor('http://localhost:5173/'), waitFor('http://localhost:5174/')])

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// The CX-5 demo data ends on 30 June 2026 and the CX-60's on 31 July: pretend it is the day after the end of
// the data shown (month index 6 = 1 July, 7 = 1 August), so "last reading 1 day ago" stays true whenever the
// screenshots are taken.
function pretendItIs(year, month) {
  const RealDate = Date
  const offset = RealDate.UTC(year, month, 1, 12, 0, 0) - RealDate.now()
  globalThis.Date = class extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(RealDate.now() + offset)
      else super(...args)
    }
    static now() {
      return RealDate.now() + offset
    }
  }
}

async function newPage(width, height, scale, scheme = 'dark', clock = [2026, 6]) {
  const page = await browser.newPage()
  await page.evaluateOnNewDocument(pretendItIs, ...clock)
  await page.setViewport({ width, height, deviceScaleFactor: scale })
  await page.emulateMediaFeatures([
    { name: 'prefers-color-scheme', value: scheme },
    { name: 'prefers-reduced-motion', value: 'reduce' },
  ])
  return page
}

/** Scrolls the section whose heading contains `text` to the top of the page. */
const scrollToHeading = (page, text, offset = 16) =>
  page.evaluate(
    (t, off) => {
      const h = [...document.querySelectorAll('h2')].find((e) => e.textContent.toLowerCase().includes(t.toLowerCase()))
      if (!h) throw new Error(`no heading "${t}"`)
      const box = h.closest('section') ?? h
      window.scrollTo(0, box.getBoundingClientRect().top + window.scrollY - off)
    },
    text,
    offset,
  )

/**
 * Waits for the 3D car on Status (its labels or pins appear once the scene has drawn). Headless Chrome draws
 * WebGL in software; if it cannot, the panel shows its list instead and the shot is taken of that, with a note.
 */
async function car3d(page, name) {
  const drawn = await page.waitForSelector('.car3d-label, .car3d-pin', { timeout: 15000 }).catch(() => null)
  if (!drawn) console.log(`note: ${name}: the 3D view did not draw here (no WebGL?); the shot shows the list`)
  await scrollToHeading(page, 'The car')
  await sleep(800)
}

// ---- the Mac dashboard (dark, 1280 px wide)
const mac = await newPage(1280, 860, 1.5)
async function shoot(file, url, prepare) {
  await mac.goto(`http://localhost:5173${url}`, { waitUntil: 'networkidle0' })
  await sleep(600)
  if (prepare) await prepare(mac)
  await sleep(500)
  await mac.screenshot({ path: path.join(out, file) })
  console.log('wrote', file)
}
await shoot('overview.png', '/')
await shoot('trends.png', '/trends')
await shoot('alerts.png', '/alerts')
await shoot('faults.png', '/faults', async (p) => {
  await p.evaluate(() => document.querySelector('tbody tr.clickable')?.click())
  await sleep(1500)
})
await shoot('status.png', '/status', (p) => scrollToHeading(p, 'Tire pressure'))
await shoot('car-3d.png', '/status', (p) => car3d(p, 'car-3d.png'))
await shoot('warning-lamps.png', '/status', async (p) => {
  await scrollToHeading(p, 'Warning lamps')
  await p.evaluate(() => document.querySelector('.lamp-head')?.click())
  await sleep(1500)
})
await shoot('diagnostics.png', '/diagnostics')
// the newer pages: what is ahead, how the car is driven, one day, the report for the workshop, the data's health
await shoot('looking-ahead.png', '/', (p) => scrollToHeading(p, 'Looking ahead'))
await shoot('driving.png', '/trends', (p) => scrollToHeading(p, 'How the car is driven'))
await shoot('day.png', '/day?day=2026-06-27')
await shoot('report.png', '/report')
await shoot('data-health.png', '/health')
await shoot('compare.png', '/compare')
// learning from the data (M63-M71): the panels the first demo car shows well
await shoot('patterns.png', '/warnings', (p) => scrollToHeading(p, 'Patterns'))
await shoot('unusual.png', '/status', (p) => scrollToHeading(p, 'Unusual reports'))
await shoot('routines.png', '/trends', (p) => scrollToHeading(p, 'Routines'))
await mac.close()

// the second demo model, to show the model selector at work (its data ends on 31 July)
const mac60 = await newPage(1280, 860, 1.5, 'dark', [2026, 7])
await mac60.goto('http://localhost:5173/?model=cx60', { waitUntil: 'networkidle0' })
await sleep(1100)
await mac60.screenshot({ path: path.join(out, 'overview-cx60.png') })
console.log('wrote overview-cx60.png')
// the same panel for the second model: its own proportions (model.yaml `body:`) and its own figures
await mac60.goto('http://localhost:5173/status?model=cx60', { waitUntil: 'networkidle0' })
await car3d(mac60, 'car-3d-cx60.png')
await mac60.screenshot({ path: path.join(out, 'car-3d-cx60.png') })
console.log('wrote car-3d-cx60.png')
// who rides, from the seat belts: only the second demo model sends them
await mac60.goto('http://localhost:5173/status?model=cx60', { waitUntil: 'networkidle0' })
await sleep(800)
await scrollToHeading(mac60, 'Who rides')
await sleep(800)
await mac60.screenshot({ path: path.join(out, 'who-rides-cx60.png') })
console.log('wrote who-rides-cx60.png')
// learning from the data on the second demo car, whose sample plants what these panels look for: a step in
// consumption (M65), a fault that comes and goes (M67) and a slow fall of the freeze frames' voltage (M68)
async function shoot60(file, url, prepare) {
  await mac60.goto(`http://localhost:5173${url}`, { waitUntil: 'networkidle0' })
  await sleep(800)
  await prepare(mac60)
  await sleep(800)
  await mac60.screenshot({ path: path.join(out, file) })
  console.log('wrote', file)
}
await shoot60('steps-cx60.png', '/trends?model=cx60', (p) => scrollToHeading(p, 'Steps in consumption'))
await shoot60('comeback-cx60.png', '/faults?model=cx60', async (p) => {
  await p.evaluate(() => [...document.querySelectorAll('tbody tr')].find((r) => r.textContent.includes('C1452'))?.click())
  await sleep(1500)
  await scrollToHeading(p, 'Comes back?')
})
await shoot60('voltage-cx60.png', '/faults?model=cx60', (p) => scrollToHeading(p, 'Battery voltage in the freeze frames'))
// more from a trip log (M78): the second demo car is a diesel mild hybrid, so its drive has the particulate filter,
// boost and the hybrid battery's current
await shoot60('trip-cx60.png', '/trips?model=cx60', async (p) => {
  await p.waitForSelector('.trip-groups', { timeout: 15000 }).catch(() => null)
  // the exhaust charts: several lines on one chart (M84)
  await p.evaluate(() => [...document.querySelectorAll('.trip-groups button')].find((b) => b.textContent === 'Exhaust')?.click())
  await sleep(800)
  await scrollToHeading(p, 'More from this drive')
})
await mac60.close()

// the third demo model, a two-door roadster (M76, M77); its data ends on 30 September
const mx5 = await newPage(1280, 860, 1.5, 'dark', [2026, 9])
await mx5.goto('http://localhost:5173/status?model=mx5', { waitUntil: 'networkidle0' })
await car3d(mx5, 'car-3d-mx5.png')
await mx5.screenshot({ path: path.join(out, 'car-3d-mx5.png') })
console.log('wrote car-3d-mx5.png')
await mx5.goto('http://localhost:5173/trips?model=mx5', { waitUntil: 'networkidle0' })
await mx5.waitForSelector('.trip-figures', { timeout: 15000 }).catch(() => null)
await sleep(1200)
await scrollToHeading(mx5, 'By speed')
await sleep(800)
await mx5.screenshot({ path: path.join(out, 'trip-mx5.png') })
console.log('wrote trip-mx5.png')
await mx5.close()

// the same dashboard in Portuguese (the language is a choice per device, kept in the browser)
const pt = await newPage(1280, 860, 1.5)
await pt.evaluateOnNewDocument(() => localStorage.setItem('cx5.lang', 'pt'))
await pt.goto('http://localhost:5173/', { waitUntil: 'networkidle0' })
await sleep(1100)
await pt.screenshot({ path: path.join(out, 'overview-pt.png') })
console.log('wrote overview-pt.png')
await pt.close()

// all the cars at a glance (clock on 1 October 2026: the CX-5's and CX-60's data are then months old and say so)
const garage = await newPage(1280, 860, 1.5, 'dark', [2026, 9])
// the Portuguese shot above left its choice in the browser's storage: this one is in English again
await garage.evaluateOnNewDocument(() => localStorage.setItem('cx5.lang', 'en'))
await garage.goto('http://localhost:5173/garage', { waitUntil: 'networkidle0' })
await sleep(1500)
await garage.screenshot({ path: path.join(out, 'all-cars.png') })
console.log('wrote all-cars.png')
await garage.close()

// ---- the phone app (390 x 844, loaded with the demo pack)
async function phone(file, hash, { scheme = 'dark', theme, prepare, pack } = {}) {
  const page = await newPage(390, 844, 2, scheme)
  await page.evaluateOnNewDocument((t) => { if (t) localStorage.setItem('cx5.theme', t) }, theme)
  await page.goto('http://localhost:5174/', { waitUntil: 'networkidle0' })
  const demo = await page.waitForSelector('xpath/.//button[contains(., "Load demo data")]', { timeout: 20000 }).catch(() => null)
  if (pack && existsSync(pack)) {
    // a demo pack with the owner's own 3D model (make mobile-demo-pack-3d), imported like a pack of one's own
    // on the Data screen (the earlier shots' demo data is still stored, so the app may open elsewhere)
    await page.evaluate(() => { location.hash = '#/data' })
    const input = await page.waitForSelector('input[type=file]', { timeout: 20000 })
    await input.uploadFile(pack)
    await page.waitForFunction(() => !document.body.textContent.includes('Loading'), { timeout: 60000 }).catch(() => {})
    await sleep(2000)
  } else if (demo) await demo.click()
  await page.waitForSelector('.tabbar', { timeout: 60000 })
  await page.evaluate((h) => { location.hash = h }, hash)
  await sleep(2500)
  if (prepare) await prepare(page)
  await sleep(500)
  await page.screenshot({ path: path.join(out, file) })
  console.log('wrote', file)
  await page.close()
}
await phone('phone-overview.png', '#/')
await phone('phone-overview-light.png', '#/', { theme: 'light', scheme: 'light' })
await phone('phone-alerts.png', '#/alerts')
await phone('phone-car-3d.png', '#/status', {
  prepare: (p) => car3d(p, 'phone-car-3d.png'),
  pack: path.join(root, 'db', 'demo-cx5-3d.cx5pack'),
})
await phone('phone-lamps.png', '#/status', {
  prepare: async (p) => {
    await scrollToHeading(p, 'Warning lamps')
    await p.evaluate(() => document.querySelector('.lamp-head')?.click())
    await sleep(1500)
  },
})

// ---- the GitHub social preview (docs/social-preview.png, 1280 x 640: Settings > Social preview > Upload)
{
  const fonts = path.join(root, 'frontend/node_modules/@fontsource/big-shoulders-display/files/big-shoulders-display-latin-800-normal.woff2')
  const sans = path.join(root, 'frontend/node_modules/@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-500-normal.woff2')
  const img = (f) => `file://${path.join(out, f)}`
  const html = `<!doctype html><meta charset="utf-8"><style>
    @font-face { font-family: Big; src: url(file://${fonts}); font-weight: 800 }
    @font-face { font-family: Sans; src: url(file://${sans}); font-weight: 500 }
    * { box-sizing: border-box }
    body { margin: 0; width: 1280px; height: 640px; overflow: hidden; position: relative; color: #e9e6df;
           font-family: Sans, sans-serif; background: radial-gradient(900px 500px at 85% -10%, rgba(224,53,69,.28), transparent 60%), #0d0e10 }
    .text { position: absolute; left: 64px; top: 70px; width: 600px }
    h1 { font: 800 90px/0.96 Big, sans-serif; margin: 0; letter-spacing: .01em; text-transform: uppercase; white-space: nowrap }
    h1 span { color: #e03545 }
    p { font-size: 27px; line-height: 1.38; margin: 24px 0 0; color: #c9c5bb }
    .chips { position: absolute; left: 64px; bottom: 50px; width: 590px; display: flex; flex-wrap: wrap; gap: 10px; font-size: 19px }
    .chips b { font-weight: 500; border: 1px solid #3a3f46; border-radius: 99px; padding: 7px 16px; color: #b9b5ab }
    .shot { position: absolute; border-radius: 18px; border: 1px solid #2a2e34; box-shadow: 0 24px 60px rgba(0,0,0,.6) }
    .mac { left: 830px; top: 150px; width: 540px; height: 470px; object-fit: cover; object-position: top left }
    .phone { left: 676px; top: 56px; width: 250px; height: 536px; object-fit: cover; object-position: top; transform: rotate(-3deg); z-index: 2 }
  </style>
  <div class="text"><h1>Mazda<br>Data <span>Dashboard</span></h1>
  <p>The data your Mazdas send to Mazda, as a private dashboard: every car on your computer, and offline on your iPhone.</p></div>
  <div class="chips"><b>Fuel &amp; trips</b><b>Fault codes</b><b>Alerts</b><b>Several cars</b><b>Compare</b><b>Offline iPhone app</b><b>Open source</b></div>
  <img class="shot mac" src="${img('all-cars.png')}"><img class="shot phone" src="${img('phone-overview.png')}">`
  const file = path.join(out, 'social-preview.html')
  const { writeFileSync, unlinkSync } = await import('node:fs')
  writeFileSync(file, html)
  const page = await newPage(1280, 640, 1)
  await page.goto(`file://${file}`, { waitUntil: 'networkidle0' })
  await sleep(500)
  await page.screenshot({ path: path.join(out, '..', 'social-preview.png') })
  await page.close()
  unlinkSync(file)
  console.log('wrote ../social-preview.png')
}

await browser.close()
stopAll()
