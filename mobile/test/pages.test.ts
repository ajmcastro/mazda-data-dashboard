/** The daily pages of the native app (mobile/native/pages.ts, PLAN.md M89), for every sample car, in both languages. */
import { existsSync, readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { PT_VERDICT } from '@frontend/i18n/testing'
import { alertsPage, dayPage, faultPage, faultsPage, statusPage, warningsPage } from '../native/pages'
import { setReader } from '../native/screens'
import type { Block, Section } from '../native/blocks'
import { Api } from '../src/engine/api'
import { MemoryAckStore } from '../src/engine/alerts'
import { loadPack } from '../src/engine/pack'
import { nodeDb } from './support/node-db'

const packOf = (model: string) => new URL(`../contract/${model}/sample.cx5pack`, import.meta.url)

/** Every text of a value. */
function texts(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap(texts)
  return value && typeof value === 'object' ? Object.values(value).flatMap(texts) : []
}
const blocks = (sections: Section[], type: Block['type']) => sections.flatMap((s) => s.blocks).filter((b) => b.type === type)

describe.skipIf(!existsSync(packOf('cx5'))).each(['cx5', 'cx60', 'mx5'])('%s', (model) => {
  let api: Api
  beforeAll(async () => {
    const raw = await nodeDb()
    const manifest = await loadPack(raw, new Uint8Array(readFileSync(packOf(model))))
    api = new Api({ acks: new MemoryAckStore() })
    api.use(raw, manifest.model.id)
  }, 120_000)

  it('every page reads well, in both languages', async () => {
    for (const lang of ['en', 'pt']) {
      setReader({ lang, units: {} })
      const faults = await faultsPage(api, {})
      const first = (blocks(faults, 'rows')[0] as Extract<Block, { type: 'rows' }> | undefined)?.rows[0]
      const pages = [
        await alertsPage(api, {}), await alertsPage(api, { tab: 'acknowledged' }), faults, await statusPage(api, {}), await warningsPage(api, {}, {}),
        await dayPage(api, {}), first ? await faultPage(api, {}, { key: first.link!.arg }) : null,
      ]
      const shown = texts(pages)
      expect(shown.filter((x) => /undefined|NaN|\{\w+\}|\[object/.test(x))).toEqual([])
      if (lang === 'pt') expect(shown.filter((x) => PT_VERDICT.test(x))).toEqual([])
    }
    setReader({ lang: 'en', units: {} })
  })

  it('alerts are listed, and an acknowledged one moves to its tab', async () => {
    const open = await alertsPage(api, {})
    expect(open.items.length).toBeGreaterThan(0)
    const before = (await alertsPage(api, { tab: 'acknowledged' })).items.length
    expect((await api.handle('POST', `/api/alerts/${open.items[0].id}/acknowledge`)).status).toBe(200)
    expect((await alertsPage(api, {})).items.length).toBe(open.items.length - 1)
    expect((await alertsPage(api, { tab: 'acknowledged' })).items.length).toBe(before + 1)
  })

  it('a fault has its read-outs and frames, and another read-out or frame can be chosen', async () => {
    const codes = blocks(await faultsPage(api, {}), 'rows')[0] as Extract<Block, { type: 'rows' }> | undefined
    if (!codes) return expect(model).toBe('mx5') // its OBDLink reports are in the sample; checked below
    const key = codes.rows[0].link!.arg
    const page = await faultPage(api, {}, { key })
    const events = page.sections.find((s) => s.id === 'events')!.blocks[0] as Extract<Block, { type: 'rows' }>
    expect(events.rows[0].selected).toBe(true)
    if (events.rows.length > 1) {
      const other = await faultPage(api, {}, { key, readout: events.rows[1].id })
      const rows = (other.sections.find((s) => s.id === 'events')!.blocks[0] as Extract<Block, { type: 'rows' }>).rows
      expect(rows[1].selected).toBe(true)
    }
    expect((await faultPage(api, {}, { key: 'nothing' })).sections[0].id).toBe('gone')
  })

  it('warnings page through their events, and a code narrows them', async () => {
    const page = await warningsPage(api, {}, {})
    const pager = blocks(page, 'pager')[0] as Extract<Block, { type: 'pager' }>
    if (model === 'mx5') return expect(pager.text).toBe('') // a car fed by its trip logs has no warning codes
    expect(pager.previous).toBeNull()
    const next = await warningsPage(api, {}, { offset: pager.next! })
    expect((blocks(next, 'pager')[0] as Extract<Block, { type: 'pager' }>).previous).toBe('0')
    const code = (page.find((s) => s.id === 'codes')!.blocks[0] as Extract<Block, { type: 'rows' }>).rows[0].id
    const one = await warningsPage(api, {}, { code })
    expect(one.find((s) => s.id === 'events')!.title).toContain(code)
  })

  it('a day goes to the days before and after', async () => {
    const newest = await dayPage(api, {})
    expect(newest.rows.length).toBeGreaterThan(0)
    expect(newest.next).toBeNull()
    const before = await dayPage(api, { day: newest.previous!.day })
    expect(before.next!.day).toBe(newest.day)
  })
})
