/** The native app's screens (mobile/native/screens.ts, PLAN.md M87): the pages' figures and words, ready to draw. */
import { existsSync, readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PT_VERDICT } from '@frontend/i18n/testing'
import { beforeOf, cardScreen, carScreen, importedLines, overviewScreen, setReader, type Period } from '../native/screens'
import { Api } from '../src/engine/api'
import { loadPack, type Manifest } from '../src/engine/pack'
import { nodeDb } from './support/node-db'

const packOf = (model: string) => new URL(`../contract/${model}/sample.cx5pack`, import.meta.url)
const ALL: Period = { preset: 'all', from: null, to: null }
const english = { lang: 'en', units: {} }

afterAll(() => setReader(english))

/** Every text of a screen. */
function texts(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap(texts)
  return value && typeof value === 'object' ? Object.values(value).flatMap(texts) : []
}

describe.skipIf(!existsSync(packOf('cx5'))).each(['cx5', 'cx60', 'mx5'])('%s', (model) => {
  let api: Api
  let manifest: Manifest
  beforeAll(async () => {
    const raw = await nodeDb()
    manifest = await loadPack(raw, new Uint8Array(readFileSync(packOf(model))))
    api = new Api()
    api.use(raw, model)
  }, 120_000)

  it('the Overview has the figures of the API', async () => {
    setReader(english)
    const screen = await overviewScreen(api, manifest, ALL)
    const o = (await api.handle('GET', '/api/overview')).body as { odometer_km: number; alerts_new: number; active_faults: number }
    expect(screen.odometer!.value.replace(/\D/g, '')).toBe(String(Math.round(o.odometer_km)))
    expect(screen.notices.some((n) => n.id === 'alerts')).toBe(o.alerts_new > 0)
    expect(screen.notices.some((n) => n.id === 'faults')).toBe(o.active_faults > 0)
    expect(screen.period!.preset).toBe('all')
    expect(screen.figures.map((f) => f.id)).toEqual(expect.arrayContaining(['fuel', 'distance', 'economy']))
    expect(screen.charts.distance!.points.length).toBeGreaterThan(10)
    // the MX-5's figures come from trip logs: said once, and no tires
    expect(screen.source !== null).toBe(model === 'mx5')
    expect(screen.tires !== null).toBe(model !== 'mx5')
  })

  it('a preset and typed days choose the period; an empty one says so', async () => {
    setReader(english)
    const month = (await overviewScreen(api, manifest, { preset: '30d', from: null, to: null })).period!
    expect([month.label, month.to]).toEqual(['Last 30 days', month.last])
    const typed = (await overviewScreen(api, manifest, { preset: null, from: month.first, to: month.first })).period!
    expect([typed.label, typed.empty]).toEqual(['Custom range', null])
    const empty = await overviewScreen(api, manifest, { preset: null, from: '2020-01-01', to: '2020-01-02' })
    expect(empty.period!.empty).toContain('No data in this period')
  })

  // every page in both languages on the MX-5's pack takes over a minute on GitHub's machines
  it('reads well in both languages and in other units', { timeout: 300_000 }, async () => {
    for (const lang of ['en', 'pt']) {
      for (const units of [{}, { pressure: 'bar', consumption: 'mpg-uk', distance: 'mi' }]) {
        setReader({ lang, units })
        const shown = texts([await overviewScreen(api, manifest, ALL), await cardScreen(api, manifest), await carScreen(api, manifest, { ...ALL, index: null }), await carScreen(api, manifest, { ...ALL, index: 3 })])
        expect(shown.filter((x) => /undefined|null|NaN|\{\w+\}/.test(x))).toEqual([])
        if (lang === 'pt') expect(shown.filter((x) => PT_VERDICT.test(x))).toEqual([])
        // the step of the car's oil countdown is a fact about the car, in its own unit
        const own = /(steps of|de) 1.000 km/
        if ('distance' in units) expect(shown.filter((x) => /\d km\b|kPa/.test(x.replace(own, '')))).toEqual([])
      }
    }
  })

  it('the car, part by part, now and at an earlier report', async () => {
    setReader(english)
    const now = await carScreen(api, manifest, { ...ALL, index: null })
    const parts = now.groups.flatMap((g) => g.parts)
    expect(parts.some((p) => p.id === 'door_driver')).toBe(model !== 'mx5') // trip logs say nothing of doors
    expect(parts.every((p) => p.state !== 'absent')).toBe(true)
    expect(now.reports.total).toBeGreaterThan(10)
    expect([now.reports.index, now.reports.looking]).toEqual([now.reports.total - 1, null])
    const first = await carScreen(api, manifest, { ...ALL, index: 0 })
    expect(first.reports.text).toMatch(/^report 1 of /)
    expect(first.reports.looking).toContain('Looking back')
    expect(first.groups.flatMap((g) => g.parts).some((p) => p.alerts)).toBe(false)
  })

  it('a car known only from its trip logs has its logs, and nothing about faults', async () => {
    setReader(english)
    const card = { ...((await api.handle('GET', '/api/garage')).body as object), has_data: false, trips: 2, trips_km: 30.5, trips_litres: 2.1, last_trip_local: '2026-06-30T18:43:00' }
    const logs = { handle: async () => ({ status: 200, body: card }) } as unknown as Api
    const screen = await overviewScreen(logs, { ...manifest, first_data_day: null, last_data_day: null }, ALL)
    expect([screen.odometer, screen.period, screen.notices]).toEqual([null, null, []])
    expect(screen.figures.map((f) => f.value)).toEqual(['2 drives'])
    expect(await importedLines(logs, null)).toEqual(['2 drives: 30.5 km, 2.1 L recorded; newest 30 Jun 2026 18:43.'])
  })

  it('says what a new pack brought', async () => {
    setReader(english)
    const now = await beforeOf(api)
    expect(await importedLines(api, now)).toEqual(['The same figures as before.'])
    const older = { ...now, last_reading_at: '2026-03-10T10:00:00Z', odometer_km: now.odometer_km! - 120, alerts_new: now.alerts_new + 1 }
    const lines = await importedLines(api, older)
    expect(lines[0]).toMatch(/^The data now reaches .+ \(it reached 10 Mar 2026\)\.$/)
    expect(lines[1]).toBe('120 km driven since the load before.')
    expect((await importedLines(api, null))[0]).toMatch(/^The data runs to /)
  })
})
