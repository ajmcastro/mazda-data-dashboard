import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import type { ObdSeries, ObdTrip, ObdTripMore } from './api/types'
import { describe as describeEntry } from './day'
import { tr } from './i18n'
import { ENGLISH_LEFT, PT_VERDICT, inPortuguese } from './i18n/testing'
import { GEAR_ESTIMATE_NOTE, NOX_NOTE, SERIES, SHARED_CHARTS, TRIPS_NOTE, bandRows, chartPoints, chartRows, chartsOf, duration, engineGrid, estimatedGears, figures, fuelText, gearShares, localText, moreFigures, pedalShares, seriesGroups, seriesUnit, stretchText, tripLine, tripTitle, warmUp } from './obd'
import { DEFAULT_UNITS, setUnits } from './units'

afterEach(() => setUnits(DEFAULT_UNITS))

const trip = (over: Partial<ObdTrip> = {}): ObdTrip => ({
  trip_id: 'a1', source_file: '2026-12-07 152802.dlg', start_utc: '2026-12-07T15:28:02Z', end_utc: '2026-12-07T15:57:12Z',
  local: '2026-12-07 15:28', local_until: '2026-12-07 15:57', duration_s: 1750, signals: 73, readings: 24039,
  odometer_start_km: 7670.9, odometer_end_km: 7678.2, km: 7.3, km_from: 'odometer', litres: 0.948, l_per_100km: 13.0,
  idle_s: 290, engine_off_s: 284, moving_s: 1165, moving_speed_kmh: 22.6, max_speed_kmh: 75, coolant_start_c: 16,
  coolant_end_c: 94, warm_after_s: 1115, start_voltage_min: 10.2, module_voltage_median: 14.03, hybrid_soc_start: 49,
  hybrid_soc_end: 50.2, ltft_median: 4.69, app_km: 7.31, app_fuel_l: 0.921, app_idle_s: 838, stretch_start: null,
  stretch_end: null, stretch_km: null, stretch_l_per_100km: null, stretch_fuel_l: null, stretch_trips: null, ...over,
})
const matched = trip({
  stretch_start: '2026-12-07T14:50:00Z', stretch_end: '2026-12-07T17:05:00Z', stretch_km: 13.9, stretch_l_per_100km: 11.8,
  stretch_fuel_l: 1.64, stretch_trips: 2,
})

describe('one drive in words', () => {
  it('gives the distance, the time and the fuel the log measured', () => {
    expect(tripTitle(trip())).toBe('7.3 km in 29 min')
    expect(tripTitle(trip({ km: null }))).toBe('A drive of 29 min')
    expect(fuelText(trip())).toBe('0.95 l, 13.0 l/100 km')
    expect(fuelText(trip({ l_per_100km: null }))).toBe('0.95 l')
    expect(fuelText(trip({ litres: null }))).toBeNull()
    // a car that sends no fuel rate (M76): estimated from the air flow, and said so
    expect(fuelText(trip({ fuel_from: 'air_flow' }))).toBe('0.95 l, 13.0 l/100 km (estimated from the air flow)')
    expect(fuelText(trip({ fuel_from: 'fuel_rate' }))).toBe('0.95 l, 13.0 l/100 km')
    expect(localText('2026-12-07 15:28')).toMatch(/^07 Dec 2026 15:28$/)
    expect([duration(20), duration(1750), duration(4000)]).toEqual(['under a minute', '29 min', '1 h 7 min'])
  })

  it('says how the coolant went, never whether that is fine', () => {
    expect(warmUp(trip())).toBe('coolant at 80 °C after 19 min (from 16 °C)')
    expect(warmUp(trip({ coolant_start_c: 85, warm_after_s: null }))).toBe('started warm (85 °C)')
    expect(warmUp(trip({ coolant_start_c: 12, coolant_end_c: 58, warm_after_s: null }))).toBe('coolant below 80 °C all the way (12 to 58 °C)')
    expect(warmUp(trip({ coolant_start_c: null }))).toBeNull()
    expect(tripLine(trip())).toBe('0.95 l, 13.0 l/100 km · coolant at 80 °C after 19 min (from 16 °C)')
  })

  it("keeps Mazda's figures apart, as its own estimate", () => {
    expect(stretchText(trip())).toBe("No stretch of Mazda's status reports around this drive yet: a later download may cover it.")
    expect(stretchText(matched)).toBe(
      "Mazda's status reports around it: 13.9 km between two reports 2 hours apart, about 11.8 l/100 km by the car's own estimate. That stretch also holds 1 other logged drive.",
    )
  })

  it('lists only the figures the car sends', () => {
    const labels = figures(trip()).map((f) => f.label)
    expect(labels).toEqual([
      'Distance', 'Time', 'Fuel used', 'Moving', 'Standing, engine running', 'Standing, engine stopped', 'Average speed while moving',
      'Top speed', 'Coolant', 'Lowest voltage at the start', 'Engine module voltage', 'Hybrid battery charge', 'Long-term fuel trim',
      'The OBDLink app said',
    ])
    const bare = trip({ hybrid_soc_start: null, hybrid_soc_end: null, start_voltage_min: null, engine_off_s: null, app_km: null, app_fuel_l: null })
    expect(figures(bare).map((f) => f.label)).not.toContain('Hybrid battery charge')
    expect(figures(bare).map((f) => f.label)).not.toContain('The OBDLink app said')
    expect(figures(trip()).find((f) => f.label === 'Distance')?.value).toBe('7.3 km (from the odometer)')
    expect(figures(trip()).find((f) => f.label === 'Long-term fuel trim')?.value).toBe('+4.7 %')
  })

  it("follows the reader's units", () => {
    setUnits({ pressure: 'kPa', consumption: 'mpg-uk', distance: 'mi' })
    expect(tripTitle(trip())).toBe('4.5 mi in 29 min')
    const speed: ObdSeries = { pid: '01.0D', name: 'VehicleSpeed', unit: 'km/h', points: [{ t_s: 120, value: 80.4672 }] }
    expect(seriesUnit(speed)).toBe('mph')
    expect(chartPoints(speed)).toEqual([{ minute: 2, value: 50 }])
  })
})

describe('the gears', () => {
  it('gives each gear its share of the time moving', () => {
    expect(gearShares([{ gear: 1, seconds: 30 }, { gear: 2, seconds: 90 }])).toEqual([
      { gear: 1, seconds: 30, pct: 25 },
      { gear: 2, seconds: 90, pct: 75 },
    ])
    expect(gearShares([])).toEqual([])
  })
})

describe('the Day page', () => {
  it('links a logged drive to its trip', () => {
    const line = describeEntry({ kind: 'obd_trip', at: '2026-12-07T15:28:02Z', km: 7.3, litres: 0.95, l_per_100km: 13.0, ref: 'a1' })
    expect(line).toEqual({ title: 'Logged a drive: 7.3 km', detail: '0.95 l measured by the trip log, 13.0 l/100 km', to: '/trips', params: { trip: 'a1' } })
  })
})

const MORE: ObdTripMore = {
  litres_standing: 0.09, litres_moving: 1.12, slowing_s: 656, fuel_cut_s: 358, power_max_kw: 77.8, ah_positive: 12.5,
  ah_negative: 13.2, current_slowing_a: 43.3, current_speeding_up_a: -66.8, boost_max_kpa: 108.8, dpf_start: 91,
  dpf_end: 92.5, dpf_regen: false, dpf_dp_max: 8.82, intake_start_c: 17, catalyst_max_c: null, since_clear_km: 6157,
  since_clear_warmups: 145,
}
const NONE = Object.fromEntries(Object.keys(MORE).map((k) => [k, null])) as unknown as ObdTripMore

describe('more from the drive (M78)', () => {
  it('lists only what the car sent, with the filter on the car\'s own scale', () => {
    expect(moreFigures(NONE)).toEqual([])
    const plain = (x: string) => x.replace(/\u202f/g, ' ')
    const by = Object.fromEntries(moreFigures(MORE).map((f) => [f.label, plain(f.value)]))
    expect(by['No fuel going in while slowing down']).toBe('6 min of 11 min slowing down (55 %)')
    expect(by['Particulate filter']).toBe('91.0 % to 92.5 % of the way to a regeneration, as the car counts it (100 % = it starts one)')
    expect(by['Particulate filter regeneration']).toBe('none during this drive')
    expect(by['Highest boost']).toBe('109 kPa')
    expect(by['Hybrid battery current, typical']).toBe('+43 A while slowing down, -67 A while speeding up')
    expect(by['Catalyst temperature']).toBeUndefined()
    setUnits({ ...DEFAULT_UNITS, pressure: 'bar' })
    expect(plain(Object.fromEntries(moreFigures(MORE).map((f) => [f.label, f.value]))['Highest boost'])).toBe('1.09 bar')
  })

  it('cuts the drive into speed bands in the reader\'s units', () => {
    const rows = bandRows([
      { band: 0, seconds: 100, km: 0, litres: 0.02, has_fuel: true },
      { band: 2, seconds: 300, km: 3.75, litres: 0.2, has_fuel: true },
      { band: 4, seconds: 100, km: 2.8, litres: null, has_fuel: false },
    ])
    const plain = (x: string | null) => x?.replace(/\u202f/g, ' ')
    expect(rows.map((r) => plain(r.label))).toEqual(['standing', '30 km/h to 60 km/h', '90 km/h and over'])
    expect(rows.map((r) => r.pct)).toEqual([20, 60, 20])
    expect(plain(rows[1].consumption)).toBe('5.3 l/100 km')
    expect(rows[2].fuel).toBeNull()
    setUnits({ ...DEFAULT_UNITS, distance: 'mi' })
    expect(plain(bandRows([{ band: 1, seconds: 1, km: 0.1, litres: null, has_fuel: false }])[0].label)).toBe('0 mph to 19 mph')
  })

  it('shares the pedal and the engine map, and groups the charts', () => {
    expect(pedalShares([{ pedal_from: 15, seconds: 30 }, { pedal_from: 20, seconds: 10 }])).toEqual([
      { label: '15–20 %', pct: 75 }, { label: '20–25 %', pct: 25 },
    ])
    const grid = engineGrid([{ rpm_from: 1500, load_from: 20, seconds: 30 }, { rpm_from: 2000, load_from: 40, seconds: 10 }])
    expect(grid.rpms).toEqual([1500, 2000])
    expect(grid.loads).toEqual([40, 30, 20, 10, 0])
    expect(grid.share(1500, 20)).toBe(0.75)
    expect(grid.share(1500, 40)).toBe(0)
    const s = (pid: string): ObdSeries => ({ pid, name: null, unit: null, points: [{ t_s: 0, value: 150 }] })
    expect(seriesGroups([s('01.0D'), s('01.8B.6'), s('boost_kpa'), s('unknown')]).map((g) => [g.id, g.charts.map((x) => x.id)])).toEqual([
      ['drive', ['01.0D']], ['engine', ['boost_kpa']], ['exhaust', ['01.8B.6']],
    ])
    setUnits({ ...DEFAULT_UNITS, pressure: 'bar' })
    expect(chartPoints(s('boost_kpa'))[0].value).toBe(1.5)
    expect(seriesUnit(s('boost_kpa'))).toBe('bar')
  })

  it('puts the lines that share a unit on one chart, only those the drive has (M84)', () => {
    const s = (pid: string, points = [{ t_s: 0, value: 150 }]): ObdSeries => ({ pid, name: null, unit: null, points })
    const shape = (pids: string[]) => chartsOf(pids.map((p) => s(p))).map((c) => [c.id, c.lines.map((l) => l.name)])
    // several lines: one chart where its first line is, the others left in their order
    expect(shape(['01.05', '01.5C', '01.04', 'boost_asked_kpa', 'boost_kpa'])).toEqual([
      ['fluids', ['Coolant', 'Engine oil']], ['01.04', ['Engine load']], ['boost', ['asked for', 'actual']],
    ])
    expect(shape(['01.78.1', '01.78.2', '01.78.3', '01.78.4'])).toEqual([['exhaust-temperature', ['sensor 1', 'sensor 2', 'sensor 3', 'sensor 4']]])
    // one line left: a plain chart under its own name (a car that logs no oil temperature), none: no chart
    expect(chartsOf([s('01.05')])[0]).toMatchObject({ id: '01.05', label: 'Coolant temperature', note: null })
    expect(chartsOf([])).toEqual([])
    // what is left out of the NOx lines is said, with one sensor too
    expect(chartsOf([s('01.83.1'), s('01.83.2')])[0].note).toBe(NOX_NOTE)
    expect(chartsOf([s('01.83.2')])[0].note).toBe(NOX_NOTE)
    // the lines of a chart share a unit and a group, and no PID is in two charts
    const all = SHARED_CHARTS.flatMap((c) => Object.keys(c.lines))
    expect(new Set(all).size).toBe(all.length)
    for (const c of SHARED_CHARTS) {
      const kinds = new Set(Object.keys(c.lines).map((p) => `${SERIES[p].group}|${SERIES[p].unit}|${SERIES[p].kind}`))
      expect(kinds.size, c.id).toBe(1)
    }
    // rows: one per moment, in order, each line under its PID, in the reader's units
    setUnits({ ...DEFAULT_UNITS, pressure: 'bar' })
    const [boost] = chartsOf([s('boost_asked_kpa', [{ t_s: 0, value: 100 }, { t_s: 60, value: 50 }]), s('boost_kpa', [{ t_s: 30, value: 80 }, { t_s: 60, value: 40 }])])
    expect(chartRows(boost)).toEqual([
      { minute: 0, boost_asked_kpa: 1 }, { minute: 0.5, boost_kpa: 0.8 }, { minute: 1, boost_asked_kpa: 0.5, boost_kpa: 0.4 },
    ])
  })

  it('charts every PID the engines send (M84)', () => {
    const python = readFileSync(new URL('../../backend/src/mazda_dash/api/obd.py', import.meta.url), 'utf8')
    const sent = [...python.match(/CHART_PIDS = \(([\s\S]*?)\n\)/)![1].matchAll(/"([^"]+)"/g)].map((m) => m[1])
    expect(sent.length).toBeGreaterThan(20)
    expect([...sent].sort()).toEqual(Object.keys(SERIES).sort())
  })

  it('shows estimated gears only when the groups are clear', () => {
    const g = (k: number, r: number, clear = true) => ({ k, kmh_per_1000rpm: r, seconds: 100, clear })
    expect(estimatedGears([g(1, 12.4), g(2, 18.5)]).map((x) => [x.label, x.ratio.replace(/\u202f/g, ' '), x.pct])).toEqual([
      ['gear 1?', '12.4 km/h per 1000 rpm', 50], ['gear 2?', '18.5 km/h per 1000 rpm', 50],
    ])
    expect(estimatedGears([g(1, 12.4, false), g(2, 18.5, false)])).toEqual([])
    expect(estimatedGears([g(1, 30)])).toEqual([])
  })
})

describe('the words stay neutral', () => {
  const VERDICT = /\b(good|bad|better|worse|healthy|unhealthy|problem|fault|wrong|should|must|because|caused?|wear|damage|waste|efficient|aggressive)\b/i
  const all = () => [
    tr(TRIPS_NOTE), tr(NOX_NOTE), ...SHARED_CHARTS.flatMap((c) => [tr(c.label), ...Object.values(c.lines).map((l) => tr(l))]), tripTitle(trip()), stretchText(trip()), stretchText(matched), tripLine(trip()),
    ...figures(trip()).flatMap((f) => [f.label, f.value]), warmUp(trip({ coolant_start_c: 85, warm_after_s: null }))!,
    warmUp(trip({ coolant_start_c: 12, coolant_end_c: 58, warm_after_s: null }))!,
    ...moreFigures({ ...MORE, dpf_regen: true, catalyst_max_c: 640 }).flatMap((f) => [f.label, f.value]), tr(GEAR_ESTIMATE_NOTE),
    ...bandRows([{ band: 0, seconds: 1, km: 0, litres: 0.1, has_fuel: true }, { band: 4, seconds: 1, km: 1, litres: 0.1, has_fuel: true }]).map((r) => r.label),
    ...estimatedGears([{ k: 1, kmh_per_1000rpm: 12, seconds: 1, clear: true }, { k: 2, kmh_per_1000rpm: 18, seconds: 1, clear: true }]).flatMap((x) => [x.label, x.ratio]),
  ]

  it('in English', () => {
    for (const text of all()) expect(text, text).not.toMatch(VERDICT)
  })

  it('in Portuguese', () => {
    for (const text of inPortuguese(all)) {
      expect(text, text).not.toMatch(PT_VERDICT)
      expect(text.replace(/OBDLink|OBD|PID/g, ''), text).not.toMatch(ENGLISH_LEFT)
    }
  })
})
