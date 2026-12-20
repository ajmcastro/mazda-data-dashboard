import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { Api, createFetch, NO_MESH } from '../src/engine/api'
import { MemoryAckStore, replayAcks } from '../src/engine/alerts'
import { bind, Con, Ts } from '../src/engine/db'
import { loadPack, MESH_IN_PACK, packMesh, PackError, readPack } from '../src/engine/pack'
import { unzipSync, zipSync } from 'fflate'
import { pyRound } from '../src/engine/pyround'
import { nodeDb } from './support/node-db'

const packFile = (model: string) => new URL(`../contract/${model}/sample.cx5pack`, import.meta.url)
const packBytes = (model = 'cx5') => new Uint8Array(readFileSync(packFile(model)))
const clock = () => new Date('2026-07-01T12:34:56.789000Z')

async function fresh(store = new MemoryAckStore()) {
  const raw = await nodeDb()
  await loadPack(raw, packBytes())
  await replayAcks(new Con(raw), store)
  const api = new Api({ acks: store, now: clock })
  api.use(raw, 'cx5')
  return { raw, api, store }
}

describe('acknowledgements are kept on the phone', () => {
  let api: Api
  let store: MemoryAckStore
  beforeAll(async () => ({ api, store } = await fresh()), 120_000)

  it('acknowledging one alert changes it and the new-alert count', async () => {
    const before = (await api.handle('GET', '/api/alerts?status=new')).body as { alert_id: number }[]
    expect(before.length).toBeGreaterThan(2)
    const res = await api.handle('POST', `/api/alerts/${before[0].alert_id}/acknowledge`)
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ status: 'acknowledged', acknowledged_at: '2026-07-01T12:34:56.789000Z' })
    const overview = (await api.handle('GET', '/api/overview')).body as { alerts_new: number }
    expect(overview.alerts_new).toBe(before.length - 1)
    expect(Object.keys(await store.load())).toHaveLength(1)
  })

  it('survives a restart: a fresh engine on the same pack replays them', async () => {
    const again = await fresh(store)
    const acked = (await again.api.handle('GET', '/api/alerts?status=acknowledged')).body as { acknowledged_at: string }[]
    expect(acked).toHaveLength(1)
    expect(acked[0].acknowledged_at).toBe('2026-07-01T12:34:56.789000Z')
  })

  it('acknowledge-all counts only what was still new and stores each one', async () => {
    const all = (await api.handle('POST', '/api/alerts/acknowledge-all')).body as { acknowledged: number }
    const total = ((await api.handle('GET', '/api/alerts?status=all')).body as unknown[]).length
    expect(all.acknowledged).toBe(total - 1)
    expect(Object.keys(await store.load())).toHaveLength(total)
    expect(((await api.handle('POST', '/api/alerts/acknowledge-all')).body as { acknowledged: number }).acknowledged).toBe(0)
  })

  it('an unknown alert is a 404 with the same message as the Mac app', async () => {
    expect(await api.handle('POST', '/api/alerts/424242/acknowledge')).toEqual({
      status: 404,
      body: { detail: 'No alert with id 424242' },
    })
  })
})

describe('fetch adapter', () => {
  it('answers /api/... as JSON and leaves other URLs to the network', async () => {
    const { api } = await fresh()
    let passed = ''
    const f = createFetch(api, (async (input: RequestInfo | URL) => {
      passed = String(input)
      return new Response('net')
    }) as typeof fetch)
    const r = await f('http://localhost/api/span?x=1')
    expect(r.status).toBe(200)
    expect(r.headers.get('content-type')).toBe('application/json')
    expect(await r.json()).toEqual({ first_day: '2026-03-01', last_day: '2026-06-30' })
    expect(await (await f('http://localhost/fonts/a.woff2')).text()).toBe('net')
    expect(passed).toBe('http://localhost/fonts/a.woff2')
    const bad = await f('/api/overview?from=2026-06-30&to=2026-03-01'.replace(/^/, 'http://localhost'))
    expect(bad.status).toBe(422)
    expect(await bad.json()).toEqual({ detail: "'from' must not be after 'to'" })
  })

  it('without data every data route is a 503 and health says so', async () => {
    const api = new Api()
    expect((await api.handle('GET', '/api/health')).body).toMatchObject({ status: 'ok', has_data: false })
    const r = await api.handle('GET', '/api/overview')
    expect(r.status).toBe(503)
    expect((r.body as { detail: string }).detail).toContain('import a data pack')
    expect((await api.handle('GET', '/api/nope')).status).toBe(404)
  })

  it('health reports data once a pack is loaded', async () => {
    const { api } = await fresh()
    expect((await api.handle('GET', '/api/health')).body).toMatchObject({ status: 'ok', has_data: true })
  })
})

describe("the owner's own 3D model (M73)", () => {
  const glb = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0])

  it('is served from the loaded pack as bytes, and is a 404 without one', async () => {
    const { api, raw } = await fresh()
    const none = await api.handle('GET', '/api/car-mesh?model=cx5')
    expect(none).toEqual({ status: 404, body: { detail: NO_MESH } })
    api.setMesh(glb)
    const f = createFetch(api, globalThis.fetch)
    const r = await f('http://localhost/api/car-mesh?model=cx5')
    expect(r.status).toBe(200)
    expect(r.headers.get('content-type')).toBe('model/gltf-binary')
    expect(new Uint8Array(await r.arrayBuffer())).toEqual(glb)
    // another model's is never answered from this pack
    expect((await api.handle('GET', '/api/car-mesh?model=cx60')).status).toBe(404)
    // loading a pack (another car, or the same one again) forgets the file until the controller sets it
    api.use(raw, 'cx5')
    expect((await api.handle('GET', '/api/car-mesh')).status).toBe(404)
  })

  it('is read from the pack only when it holds one', () => {
    const bytes = packBytes()
    expect(packMesh(bytes)).toBeNull()
    const withMesh = zipSync({ ...unzipSync(bytes), [MESH_IN_PACK]: glb }, { level: 0 })
    expect(packMesh(withMesh)).toEqual(glb)
    expect(readPack(withMesh).manifest.model.id).toBe('cx5') // the extra file does not upset the reader
  })
})

describe('data packs', () => {
  it('rejects files that are not packs, with a message for the user', () => {
    expect(() => readPack(new TextEncoder().encode('hello'))).toThrow(PackError)
    expect(() => readPack(new TextEncoder().encode('hello'))).toThrow(/not a data pack/)
  })

  it('loading another pack replaces the data (nothing left over)', async () => {
    const raw = await nodeDb()
    const bytes = packBytes()
    const manifest = await loadPack(raw, bytes)
    await loadPack(raw, bytes)
    const con = new Con(raw)
    expect((await con.one('SELECT count(*) AS n FROM warning_events')).n).toBe(manifest.tables.warning_events.rows)
  })

  it('detects a damaged table', async () => {
    const { files, manifest } = readPack(packBytes())
    const { zipSync, strToU8 } = await import('fflate')
    manifest.tables.alerts.sha256 = '0'.repeat(64)
    const broken = zipSync({ ...files, 'manifest.json': strToU8(JSON.stringify(manifest)) }, { level: 0 })
    await expect(loadPack(await nodeDb(), broken)).rejects.toThrow(/checksum/)
  })
})

describe('helpers', () => {
  it('bind inlines parameters safely and ignores ? inside quotes', () => {
    expect(bind("SELECT '?' AS q, a FROM t WHERE x = ? AND y >= ? AND z = ?", ["it's", new Ts('2026-01-02 00:00:00'), 3])).toBe(
      "SELECT '?' AS q, a FROM t WHERE x = 'it''s' AND y >= TIMESTAMP '2026-01-02 00:00:00' AND z = 3",
    )
    expect(() => bind('SELECT ?', [])).toThrow()
    expect(() => bind('SELECT 1', [1])).toThrow()
  })

  it("pyRound matches Python's round (half to even on the exact value)", () => {
    expect(pyRound(0.25, 1)).toBe(0.2)
    expect(pyRound(0.35, 1)).toBe(0.3) // 0.35 is really 0.34999...
    expect(pyRound(1.115, 2)).toBe(1.11)
    expect(pyRound(2.675, 2)).toBe(2.67)
    expect(pyRound(7.5, 0)).toBe(8)
    expect(pyRound(6.5, 0)).toBe(6)
    expect(pyRound(-0.25, 1)).toBe(-0.2)
    expect(pyRound(123.456, 1)).toBe(123.5)
  })
})

describe('car models', () => {
  const models = [
    { id: 'cx5', name: 'Mazda CX-5', platform: '24PF', default: true, hidden_pages: [], body: { length_mm: 4575, width_mm: null, height_mm: null, wheelbase_mm: 2700, track_mm: null, wheel_diameter_mm: null, steering: 'left' as const, shape: 'generic' }, has_data: true, first_day: '2026-03-01', last_day: '2026-06-30' },
    { id: 'cx60', name: 'Mazda CX-60', platform: null, default: false, hidden_pages: ['trends'], body: null, has_data: true, first_day: '2026-04-10', last_day: '2026-07-31' },
  ]
  let api: Api
  beforeAll(async () => {
    ;({ api } = await fresh())
    api.setModels(models)
  }, 120_000)

  it('lists the models of the stored packs', async () => {
    expect(await api.handle('GET', '/api/models')).toEqual({ status: 200, body: models })
  })

  it('answers for the loaded model, named or not', async () => {
    const plain = await api.handle('GET', '/api/span')
    expect(plain.status).toBe(200)
    expect(await api.handle('GET', '/api/span?model=cx5')).toEqual(plain)
    expect((await api.handle('GET', '/api/health?model=cx5')).status).toBe(200)
  })

  it('refuses to answer for a model that is not the one loaded, like the Python API does for an unknown one', async () => {
    for (const url of ['/api/span?model=cx60', '/api/overview?model=nope', '/api/alerts?model=cx60']) {
      expect(await api.handle('GET', url)).toEqual({ status: 404, body: { detail: expect.stringMatching(/^Unknown model '\w+'; the models are: cx5, cx60$/) } })
    }
    expect((await api.handle('POST', '/api/alerts/acknowledge-all?model=cx60')).status).toBe(404)
    expect((await api.handle('GET', '/api/models?model=cx60')).status).toBe(200) // the list itself is not about one model
  })

  it('has no data to refuse for before a pack is loaded: the list is empty and data routes say so', async () => {
    const empty = new Api()
    expect(await empty.handle('GET', '/api/models')).toEqual({ status: 200, body: [] })
    expect((await empty.handle('GET', '/api/span')).status).toBe(503)
  })
})

describe('the pack names its car model', () => {
  it('carries id, name, platform and hidden pages, and the format is 2', () => {
    const { manifest } = readPack(packBytes('cx60'))
    expect(manifest.format).toBe(2)
    expect(manifest.model).toMatchObject({ id: 'cx60', name: 'Mazda CX-60', hidden_pages: [] })
    expect(readPack(packBytes('cx5')).manifest.model).toMatchObject({ id: 'cx5', name: 'Mazda CX-5', platform: '24PF' })
    // the dimensions for the 3D drawing travel with the pack (M41); the figures themselves are the owner's to set
    const body = manifest.model.body
    expect(body?.steering === 'left' || body?.steering === 'right').toBe(true)
    expect(typeof body?.length_mm).toBe('number')
    expect(body?.shape).toBe('cx60') // the outline's name travels with the pack too (M42)
    expect(readPack(packBytes('cx5')).manifest.model.body?.shape).toBe('cx5')
  })

  it('refuses a pack of the older format, or one that does not say its model, with a message', async () => {
    const { files, manifest } = readPack(packBytes())
    const { zipSync, strToU8 } = await import('fflate')
    const pack = (m: object) => zipSync({ ...files, 'manifest.json': strToU8(JSON.stringify(m)) }, { level: 0 })
    expect(() => readPack(pack({ ...manifest, format: 1 }))).toThrow(/format 1; this app reads format 2/)
    const { model: _gone, ...noModel } = manifest
    expect(() => readPack(pack(noModel))).toThrow(/does not say which car model/)
  })
})

describe('summaries of cars that are not loaded', () => {
  let api: Api
  beforeAll(async () => {
    ;({ api } = await fresh())
    api.setSummaries(new Map([['cx60', { monthly: [{ month: '2026-05' }], garage: { has_data: true, alerts_new: 3 } }]]))
  }, 120_000)

  it('answers the all-time monthly figures of that car from its summary', async () => {
    expect(await api.handle('GET', '/api/trends/monthly?model=cx60')).toEqual({ status: 200, body: [{ month: '2026-05' }] })
  })
  it('the loaded car is answered by the engine, not by a summary', async () => {
    api.setSummaries(new Map([['cx5', { monthly: [{ month: 'from-summary' }], garage: { alerts_new: -1 } }]]))
    const res = await api.handle('GET', '/api/trends/monthly?model=cx5')
    expect(res.status).toBe(200)
    expect(JSON.stringify(res.body)).not.toContain('from-summary')
    api.setSummaries(new Map([['cx60', { monthly: [{ month: '2026-05' }], garage: { has_data: true, alerts_new: 3 } }]]))
  })
  it('refuses a period, other routes, other methods and cars without a summary', async () => {
    api.setModels([])
    for (const url of ['/api/trends/monthly?model=cx60&from=2026-05-01', '/api/trends/monthly?model=cx60&to=2026-06-01', '/api/span?model=cx60', '/api/trends/monthly?model=mx30']) {
      expect((await api.handle('GET', url)).status, url).toBe(404)
    }
    expect((await api.handle('POST', '/api/trends/monthly?model=cx60')).status).toBe(405)
  })

  it('answers the "All cars" card of that car from its summary, and refuses it with a period it does not have', async () => {
    expect(await api.handle('GET', '/api/garage?model=cx60')).toEqual({ status: 200, body: { has_data: true, alerts_new: 3 } })
    const own = await api.handle('GET', '/api/garage?model=cx5') // the loaded car: live, never the summary
    expect(own.status).toBe(200)
    expect(JSON.stringify(own.body)).not.toContain('-1')
    expect((await api.handle('GET', '/api/garage?model=mx30')).status).toBe(404)
    expect((await api.handle('GET', '/api/garage')).status).toBe(200) // no model named: the loaded car
  })
})


describe('the service log (M50)', () => {
  type Log = { kinds: string[]; entries: { kind: string; date: string }[]; suggestions: { reason: string }[] }

  it('lists what the pack carries and never offers to write', async () => {
    const { api } = await fresh()
    const got = (await api.handle('GET', '/api/service-log')).body as Log
    expect(got.entries.map((e) => e.kind)).toEqual(['software', 'tires'])
    expect(got.suggestions.length).toBeGreaterThan(0)
    expect(((await api.handle('GET', '/api/health')).body as { writable: boolean }).writable).toBe(false)
    expect((await api.handle('POST', '/api/service-log')).status).toBe(405)
    const day = (await api.handle('GET', `/api/day?date=${got.entries[0].date}`)).body as { entries: { kind: string }[] }
    expect(day.entries[0].kind).toBe('service')
  }, 120_000)

  it('is empty, with the suggestions, from a pack made before the log existed', async () => {
    const { files, manifest } = readPack(packBytes())
    const { zipSync, strToU8 } = await import('fflate')
    const { ref_service_log: _gone, ...tables } = manifest.tables
    const { 'tables/ref_service_log.parquet': _file, ...rest } = files
    const old = zipSync({ ...rest, 'manifest.json': strToU8(JSON.stringify({ ...manifest, tables })) }, { level: 0 })
    const raw = await nodeDb()
    await loadPack(raw, old)
    const api = new Api({ acks: new MemoryAckStore(), now: clock })
    api.use(raw, 'cx5')
    const got = (await api.handle('GET', '/api/service-log')).body as Log
    expect(got.entries).toEqual([])
    expect(got.suggestions.length).toBeGreaterThan(1)
    const day = await api.handle('GET', '/api/day')
    expect(day.status).toBe(200)
  }, 120_000)
})

describe('fill-ups (M47)', () => {
  type Refuels = { fill_ups: number; paid_fill_ups: number; paid: number | null; tank_litres: number | null; unmatched: unknown[]; refuels: { litres: number | null; payments: number; points: number }[] }

  it('lists the fill-ups of the loaded car with the payments its pack carries', async () => {
    const { api } = await fresh()
    const got = (await api.handle('GET', '/api/fuel/refuels')).body as Refuels
    expect(got.fill_ups).toBeGreaterThan(4)
    expect(got.tank_litres).toBe(56)
    expect(got.paid_fill_ups).toBeGreaterThan(0)
    expect(got.unmatched).toHaveLength(1)
  }, 120_000)

  it('still lists them from a pack made before the fuel log existed, without payments', async () => {
    // such a pack has no ref_fuel_paid table and no tank size in its settings: points, but no litres
    const { files, manifest } = readPack(packBytes())
    const { zipSync, strToU8 } = await import('fflate')
    const { ref_fuel_paid: _gone, ...tables } = manifest.tables
    const { 'tables/ref_fuel_paid.parquet': _file, ...rest } = files
    const old = zipSync({ ...rest, 'manifest.json': strToU8(JSON.stringify({ ...manifest, tables })) }, { level: 0 })
    const raw = await nodeDb()
    await loadPack(raw, old)
    await new Con(raw).exec("DELETE FROM ref_settings WHERE key IN ('tank_litres', 'refuel_min_points')")
    const api = new Api({ acks: new MemoryAckStore(), now: clock })
    api.use(raw, 'cx5')
    const res = await api.handle('GET', '/api/fuel/refuels')
    expect(res.status).toBe(200)
    const got = res.body as Refuels
    expect(got.fill_ups).toBeGreaterThan(4)
    expect(got.tank_litres).toBeNull()
    expect(got.paid).toBeNull()
    expect(got.paid_fill_ups).toBe(0)
    expect(got.unmatched).toEqual([])
    for (const r of got.refuels) {
      expect(r.points).toBeGreaterThan(15)
      expect(r.litres).toBeNull()
      expect(r.payments).toBe(0)
    }
  }, 120_000)
})

describe('documented signal values (M72)', () => {
  type Values = { platform: string | null; values: { signal: string; value: number; label: string }[] }

  it('answers the table the pack carries', async () => {
    const { api } = await fresh()
    const got = (await api.handle('GET', '/api/signals/values')).body as Values
    expect(got.platform).toBe('24PF')
    expect(got.values.find((v) => v.signal === 'locklinkswdrv' && v.value === 2)?.label).toBe('Locked')
  }, 120_000)

  it('is empty, and the views still work, from a pack made before M72', async () => {
    const { files, manifest } = readPack(packBytes())
    const { zipSync, strToU8 } = await import('fflate')
    const { ref_signal_values: _gone, ...tables } = manifest.tables
    const { 'tables/ref_signal_values.parquet': _file, ...rest } = files
    const old = zipSync({ ...rest, 'manifest.json': strToU8(JSON.stringify({ ...manifest, tables })) }, { level: 0 })
    const raw = await nodeDb()
    await loadPack(raw, old)
    const api = new Api({ acks: new MemoryAckStore(), now: clock })
    api.use(raw, 'cx5')
    const got = (await api.handle('GET', '/api/signals/values')).body as Values
    expect(got.values).toEqual([])
    for (const path of ['/api/status/car-warnings', '/api/status/occupancy', '/api/overview']) {
      expect((await api.handle('GET', path)).status).toBe(200)
    }
  }, 120_000)
})

describe('trip logs of an OBD adapter (M74)', () => {
  type Trips = { trips: { trip_id: string; litres: number | null; stretch_km: number | null }[] }

  it('lists the drives the pack carries', async () => {
    const { api } = await fresh()
    const got = (await api.handle('GET', '/api/obd/trips')).body as Trips
    expect(got.trips).toHaveLength(2)
    expect(got.trips.every((t) => (t.litres ?? 0) > 0 && (t.stretch_km ?? 0) > 0)).toBe(true)
  }, 120_000)

  it('has no trips, and the views still work, from a pack made before M74', async () => {
    const { files, manifest } = readPack(packBytes())
    const { zipSync, strToU8 } = await import('fflate')
    const gone = ['obd_trips', 'obd_readings', 'obd_pids', 'remote_commands']
    const tables = Object.fromEntries(Object.entries(manifest.tables).filter(([name]) => !gone.includes(name)))
    const rest = Object.fromEntries(Object.entries(files).filter(([name]) => !gone.some((t) => name === `tables/${t}.parquet`)))
    const old = zipSync({ ...rest, 'manifest.json': strToU8(JSON.stringify({ ...manifest, tables })) }, { level: 0 })
    const raw = await nodeDb()
    await loadPack(raw, old)
    const api = new Api({ acks: new MemoryAckStore(), now: clock })
    api.use(raw, 'cx5')
    expect(((await api.handle('GET', '/api/obd/trips')).body as Trips).trips).toEqual([])
    expect((await api.handle('GET', '/api/obd/trip?trip_id=x')).status).toBe(404)
    for (const path of ['/api/day', '/api/data/health', '/api/overview']) {
      expect((await api.handle('GET', path)).status).toBe(200)
    }
  }, 120_000)
})
