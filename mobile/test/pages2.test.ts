/** The remaining pages of the native app (mobile/native/pages2.ts, PLAN.md M93), for every sample car, in both languages. */
import { existsSync, readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { PT_VERDICT } from '@frontend/i18n/testing'
import { comparePage, diagnosticsPage, healthPage, reportPage, trendsPage, tripsPage, type OtherCar } from '../native/pages2'
import { setReader } from '../native/screens'
import type { Block, Section } from '../native/blocks'
import { Api } from '../src/engine/api'
import { MemoryAckStore } from '../src/engine/alerts'
import { loadPack, type Manifest } from '../src/engine/pack'
import { nodeDb } from './support/node-db'

const packOf = (model: string) => new URL(`../contract/${model}/sample.cx5pack`, import.meta.url)
function texts(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap(texts)
  return value && typeof value === 'object' ? Object.values(value).flatMap(texts) : []
}
const blocks = (sections: Section[], type: Block['type']) => sections.flatMap((s) => s.blocks).filter((b) => b.type === type)
const CARS = ['cx5', 'cx60', 'mx5']

const loaded: Record<string, { api: Api; manifest: Manifest }> = {}
beforeAll(async () => {
  for (const model of CARS) {
    if (!existsSync(packOf(model))) continue
    const raw = await nodeDb()
    const manifest = await loadPack(raw, new Uint8Array(readFileSync(packOf(model))))
    const api = new Api({ acks: new MemoryAckStore() })
    api.use(raw, manifest.model.id)
    loaded[model] = { api, manifest }
  }
}, 300_000)

/** The other cars as the app hands them to Compare: their monthly figures over all their data. */
async function others(but: string): Promise<OtherCar[]> {
  const out: OtherCar[] = []
  for (const id of CARS.filter((c) => c !== but && loaded[c])) {
    const { api, manifest } = loaded[id]
    out.push({ id, name: manifest.model.name, data_source: manifest.model.data_source, hidden_pages: manifest.model.hidden_pages, monthly: (await api.handle('GET', '/api/trends/monthly')).body as never })
  }
  return out
}

describe.skipIf(!existsSync(packOf('cx5'))).each(CARS)('%s', (model) => {
  // every page in both languages on the MX-5's pack takes over a minute on GitHub's machines
  it('every page reads well, in both languages', { timeout: 300_000 }, async () => {
    const { api, manifest } = loaded[model]
    for (const lang of ['en', 'pt']) {
      setReader({ lang, units: {} })
      const pages = [
        await trendsPage(api, {}, {}), await trendsPage(api, {}, { perday: 'true' }), await healthPage(api, {}),
        await tripsPage(api, {}, !manifest.first_data_day), await diagnosticsPage(api, {}, false),
        await comparePage(api, manifest, {}, await others(model)), await comparePage(api, manifest, { mode: 'periods' }, []),
        await reportPage(api, manifest, {}, {}),
      ]
      const shown = texts(pages)
      expect(shown.filter((x) => /undefined|NaN|\{\w+\}|\[object/.test(x)).slice(0, 4)).toEqual([])
      // Compare's introductions name better and worse only to say the page does not judge (the web's own sentences)
      const intro = /^Dois (carros lado a lado|períodos d)/
      if (lang === 'pt') expect(shown.filter((x) => PT_VERDICT.test(x) && !intro.test(x))).toEqual([])
    }
    setReader({ lang: 'en', units: {} })
  })

  it('Trends has a card per figure, and per day changes them', async () => {
    const { api } = loaded[model]
    const cards = blocks(await trendsPage(api, {}, {}), 'metric') as Extract<Block, { type: 'metric' }>[]
    expect(cards.length).toBeGreaterThan(5)
    expect(cards.every((c) => c.bars.length > 0 && c.bars.filter((b) => b.last).length <= 1)).toBe(true)
    const perDay = blocks(await trendsPage(api, {}, { perday: 'true' }), 'metric') as Extract<Block, { type: 'metric' }>[]
    expect(perDay.map((c) => c.unit)).not.toEqual(cards.map((c) => c.unit))
  })

  it('a drive can be chosen, and its charts by group', async () => {
    const { api, manifest } = loaded[model]
    const page = await tripsPage(api, {}, !manifest.first_data_day)
    const list = page.find((s) => s.id === 'trips')
    if (!list) return
    const rows = (list.blocks[0] as Extract<Block, { type: 'rows' }>).rows
    expect(rows.filter((r) => r.selected)).toHaveLength(1)
    const other = rows.at(-1)!
    const again = await tripsPage(api, { trip: other.id }, !manifest.first_data_day)
    expect(((again.find((s) => s.id === 'trips')!.blocks[0]) as Extract<Block, { type: 'rows' }>).rows.find((r) => r.selected)?.id).toBe(other.id)
    const charts = blocks(again, 'chart') as Extract<Block, { type: 'chart' }>[]
    expect(charts.length).toBeGreaterThan(0)
    expect(charts.flatMap((c) => c.series).every((s) => !['soul', 'caution'].includes(s.ink) || c(s))).toBe(true)
    function c(_: unknown) { return false } // the lines of a drive are never red or amber
  })

  it('Compare puts this car against another, and two periods of it', async () => {
    const { api, manifest } = loaded[model]
    const cars = await comparePage(api, manifest, {}, await others(model))
    const metrics = cars.find((s) => s.id === 'metrics')
    if (manifest.model.hidden_pages.includes('trends')) return
    expect(metrics).toBeTruthy()
    const rows = (metrics!.blocks[0] as Extract<Block, { type: 'rows' }>).rows
    expect(rows.every((r) => r.badge && r.tone == null)).toBe(true) // never a good or bad colour between two cars
    const periods = await comparePage(api, manifest, { mode: 'periods' }, [])
    expect(periods.find((s) => s.id === 'metrics')).toBeTruthy()
  })

  it('the report leaves out what is switched off, and shows the VIN only when asked', async () => {
    const { api, manifest } = loaded[model]
    const all = await reportPage(api, manifest, {}, {})
    expect(texts(all.sections).some((t) => /SAMPLEVIN/.test(t))).toBe(false)
    expect(texts((await reportPage(api, manifest, {}, { vin: 'true' })).sections).some((t) => /VIN SAMPLEVIN/.test(t))).toBe(model !== 'mx5')
    const fewer = await reportPage(api, manifest, {}, { off_faults: 'true' })
    expect(fewer.sections.some((s) => s.id === 'faults')).toBe(false)
    expect(all.footer.length).toBe(3)
  })

  it('Diagnostics and Data health have their figures', async () => {
    const { api, manifest } = loaded[model]
    const diag = await diagnosticsPage(api, {}, false)
    expect(blocks(diag, 'figures').length + blocks(diag, 'text').length).toBeGreaterThan(0)
    if (manifest.first_data_day) expect(blocks(await healthPage(api, {}), 'figures')).toHaveLength(1)
  })
})
