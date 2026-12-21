/** What widgets, Siri and reminders know of a car (mobile/native/summary.ts, PLAN.md M90). */
import { existsSync, readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { carReminders, carSummary } from '../native/summary'
import { setReader } from '../native/screens'
import { Api } from '../src/engine/api'
import { loadPack, type Manifest } from '../src/engine/pack'
import { nodeDb } from './support/node-db'

const packOf = (model: string) => new URL(`../contract/${model}/sample.cx5pack`, import.meta.url)
const texts = (v: unknown): string[] => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(texts) : v && typeof v === 'object' ? Object.values(v).flatMap(texts) : [])

describe.skipIf(!existsSync(packOf('cx5'))).each(['cx5', 'cx60', 'mx5'])('%s', (model) => {
  let api: Api
  let manifest: Manifest
  beforeAll(async () => {
    const raw = await nodeDb()
    manifest = await loadPack(raw, new Uint8Array(readFileSync(packOf(model))))
    api = new Api()
    api.use(raw, model)
  }, 120_000)

  // every page in both languages on the MX-5's pack takes over a minute on GitHub's machines
  it('says when its figures are from, and holds no VIN', { timeout: 300_000 }, async () => {
    setReader({ lang: 'en', units: {} })
    const s = await carSummary(api, manifest)
    expect(s.asOf.day).toBe(manifest.last_data_day)
    expect(s.asOf.text).toMatch(/^as of /)
    expect(JSON.stringify(s)).not.toMatch(/SAMPLEVIN/)
    expect(s.said.status.startsWith(`${s.car.short}, `)).toBe(true)
    // the watch gets the newest new alerts, each with the key that finds it again in a newer pack
    expect(s.alerts.length).toBe(Math.min(s.alertsNew, 20))
    expect(s.alerts.every((a) => a.key && a.title)).toBe(true)
    expect(s.drive?.title).toMatch(/^(Drove|Logged a drive)/)
    expect(JSON.stringify(s).length).toBeLessThan(16_000)
    // the CX-5 sample sends the oil countdown, the others do not
    expect(s.oil !== null).toBe(model === 'cx5')
    for (const lang of ['en', 'pt']) {
      setReader({ lang, units: {} })
      const shown = texts(await carSummary(api, manifest)).concat(texts(await carReminders(api, manifest)))
      expect(shown.filter((x) => /undefined|NaN|\{\w+\}/.test(x))).toEqual([])
    }
    setReader({ lang: 'en', units: {} })
  })

  it('reminds of the forecasts and of data a month old, each once', async () => {
    const list = await carReminders(api, manifest)
    expect(new Set(list.map((r) => r.id)).size).toBe(list.length)
    expect(list.every((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.day) && r.id.startsWith(`${model}-`))).toBe(true)
    expect(list.find((r) => r.id === `${model}-stale`)!.title).toBe(`${manifest.model.name}: no new data for a month`)
    if (model === 'cx5') expect(list.some((r) => r.id === 'cx5-oil-cx5')).toBe(true)
  })
})
