/** Fill-ups and service notes written on the devices (mobile/native/notes.ts, PLAN.md M92). */
import { existsSync, readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { checkNote, noteForm, notesList, type Note } from '../native/notes'
import { setReader } from '../native/screens'
import { Api } from '../src/engine/api'
import { Con, type RawDb } from '../src/engine/db'
import { loadPack, type Manifest } from '../src/engine/pack'
import { nodeDb } from './support/node-db'

const pack = new URL('../contract/cx5/sample.cx5pack', import.meta.url)

const fill = (over: Partial<Note> = {}): Note => ({
  id: 'a', car: 'cx5', kind: 'fill_up', date: '2026-06-20', paid: 61.4, litres: 33.2, currency: 'EUR',
  made_on: 'Apple Watch', made_at: '2026-06-20T18:00:00Z', ...over,
})
const service = (over: Partial<Note> = {}): Note => ({
  id: 'b', car: 'cx5', kind: 'service', date: '2026-06-19', service_kind: 'tires', note: 'Winter tires',
  made_on: 'iPhone', made_at: '2026-06-19T10:00:00Z', ...over,
})

describe('checking an entry', () => {
  it('takes a good fill-up and a good service note', () => {
    setReader({ lang: 'en', units: {} })
    expect(checkNote(fill(), '2026-06-21')).toEqual([])
    expect(checkNote(service(), '2026-06-21')).toEqual([])
    expect(checkNote(fill({ litres: null }), '2026-06-21')).toEqual([])
  })
  it('says what is wrong', () => {
    setReader({ lang: 'en', units: {} })
    expect(checkNote(fill({ date: '2026-06-22' }), '2026-06-21')).toEqual(['The day cannot be after today.'])
    expect(checkNote(fill({ paid: 0 }), '2026-06-21')).toEqual(['Enter the amount paid.'])
    expect(checkNote(fill({ litres: 900 }), '2026-06-21')).toEqual(['The litres must be between 1 and 200, or left empty.'])
    expect(checkNote(service({ note: ' ' }), '2026-06-21')).toEqual(['Write a short note of what was done.'])
    expect(checkNote(service({ service_kind: 'wash' }), '2026-06-21')).toEqual(['Pick what kind of work it was.'])
  })
  it('says it in Portuguese too', () => {
    setReader({ lang: 'pt', units: {} })
    const said = checkNote(fill({ paid: 0, litres: 900, date: '2026-06-22' }), '2026-06-21')
    expect(said).toHaveLength(3)
    expect(said.join(' ')).not.toMatch(/amount|litres must|after today/)
    setReader({ lang: 'en', units: {} })
  })
})

describe.skipIf(!existsSync(pack))('the list, against the loaded pack', () => {
  let api: Api
  let raw: RawDb
  let manifest: Manifest
  let paid: { d: string; paid: number; litres: number | null }
  beforeAll(async () => {
    raw = await nodeDb()
    manifest = await loadPack(raw, new Uint8Array(readFileSync(pack)))
    api = new Api()
    api.use(raw, 'cx5')
    paid = (await new Con(raw).rows("SELECT strftime(paid_on, '%Y-%m-%d') AS d, paid, litres FROM ref_fuel_paid ORDER BY paid_on LIMIT 1"))[0] as typeof paid
  }, 120_000)

  it('offers the car\'s currency, kinds and odometer', async () => {
    setReader({ lang: 'en', units: {} })
    const form = await noteForm(api, manifest)
    expect(form.currency).toBe('EUR')
    expect(form.kinds.map((k) => k.id)).toContain('oil_change')
    expect(form.odometer).toBeGreaterThan(0)
    expect(form.kmPerUnit).toBe(1)
    setReader({ lang: 'en', units: { distance: 'mi' } })
    expect((await noteForm(api, manifest)).kmPerUnit).toBeCloseTo(1.609, 3)
    setReader({ lang: 'en', units: {} })
  })

  it('knows which entries the pack already holds', async () => {
    const held = fill({ id: 'held', date: paid.d, paid: paid.paid, litres: paid.litres })
    const list = await notesList(raw, manifest, [fill(), held, service(), fill({ id: 'x', car: 'mx5' })], '2026-12-21')
    const by = Object.fromEntries(list.rows.map((r) => [r.id, r]))
    expect(by.held.onMac).toBe(true)
    expect(by.a.onMac).toBe(false)
    expect(by.b.onMac).toBe(false)
    expect(by.x.onMac).toBeNull() // another car: not known here
    expect(list.toSend).toBe(3)
    expect(by.a.title).toBe('Fill-up: 61.40 EUR')
    expect(by.b.title).toBe('tires: Winter tires')
    expect(list.rows[0].id).toBe('a') // newest day first
  })
})
