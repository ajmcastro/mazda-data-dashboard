import { afterEach, describe, expect, it } from 'vitest'
import type { ObdSeries, ObdTrip } from './api/types'
import { describe as describeEntry } from './day'
import { tr } from './i18n'
import { ENGLISH_LEFT, PT_VERDICT, inPortuguese } from './i18n/testing'
import { TRIPS_NOTE, chartPoints, duration, figures, fuelText, gearShares, localText, seriesUnit, stretchText, tripLine, tripTitle, warmUp } from './obd'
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

describe('the words stay neutral', () => {
  const VERDICT = /\b(good|bad|better|worse|healthy|unhealthy|problem|fault|wrong|should|must|because|caused?|wear|damage|waste|efficient|aggressive)\b/i
  const all = () => [
    tr(TRIPS_NOTE), tripTitle(trip()), stretchText(trip()), stretchText(matched), tripLine(trip()),
    ...figures(trip()).flatMap((f) => [f.label, f.value]), warmUp(trip({ coolant_start_c: 85, warm_after_s: null }))!,
    warmUp(trip({ coolant_start_c: 12, coolant_end_c: 58, warm_after_s: null }))!,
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
