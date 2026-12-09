import { afterEach, describe, expect, it } from 'vitest'
import type { ObdRoute, ObdRoutePoint, ObdSeries } from './api/types'
import { tr } from './i18n'
import { ENGLISH_LEFT, PT_VERDICT, inPortuguese } from './i18n/testing'
import { BANDS, NO_MAP_FILE, NO_ROUTE, bounds, colouring, engineStops, nearest, pieces, routeNote, valueAt } from './route'
import { DEFAULT_UNITS, setUnits } from './units'

afterEach(() => setUnits(DEFAULT_UNITS))

// a made-up route at sea (10°N 20°W), a point every 4 s
const route: ObdRoutePoint[] = Array.from({ length: 6 }, (_, i) => ({ t_s: i * 4, lat: 10, lon: -20 + i * 0.001, accuracy_m: 5 }))
const series = (pid: string, values: [number, number][]): ObdSeries => ({ pid, name: null, unit: null, points: values.map(([t_s, value]) => ({ t_s, value })) })

describe('a drive on the map (M79)', () => {
  it('takes the last value read at or before a moment', () => {
    const pts = [{ t_s: 0, value: 1 }, { t_s: 10, value: 2 }, { t_s: 20, value: 3 }]
    expect([valueAt(pts, -5), valueAt(pts, 0), valueAt(pts, 9.9), valueAt(pts, 10), valueAt(pts, 99)]).toEqual([1, 1, 1, 2, 3])
    expect(valueAt([], 5)).toBeNull()
  })

  it('colours the route in equal bands from the lowest to the highest, in the unit shown', () => {
    const speed = series('01.0D', [[0, 0], [4, 25], [8, 50], [12, 75], [16, 100], [20, 100]])
    const c = colouring(route, speed)
    expect(c.bands).toEqual([0, 1, 2, 3, 4, 4])
    expect(c.legend).toHaveLength(BANDS)
    expect(c.legend[0].label).toBe('0 to 20')
    expect(c.unit).toBe('km/h')
    setUnits({ ...DEFAULT_UNITS, distance: 'mi' })
    const miles = colouring(route, speed)
    expect(miles.unit).toBe('mph')
    expect(miles.legend[4].label).toBe('50 to 62')
    // a value that does not move: one band
    expect(colouring(route, series('01.05', [[0, 88]])).legend).toEqual([{ band: 0, label: '88' }])
  })

  it('draws the line in pieces and does not bridge a long silence', () => {
    const gap = [...route.slice(0, 3), { ...route[3], t_s: 200 }]
    expect(pieces(gap, [0, 1, 2, 3]).map((p) => p.band)).toEqual([0, 1])
  })

  it('marks where the engine stopped while standing', () => {
    const speed = series('01.0D', [[0, 10], [8, 0], [16, 0], [20, 10]])
    const rpm = series('01.0C', [[0, 1500], [8, 800], [12, 0], [16, 0], [20, 1500]])
    expect(engineStops(route, speed, rpm).map((p) => p.t_s)).toEqual([12])
    expect(engineStops(route, undefined, rpm)).toEqual([])
  })

  it('finds the point nearest a moment and the box around the route', () => {
    expect(nearest(route, 9)?.t_s).toBe(8)
    expect(nearest([], 9)).toBeNull()
    expect(bounds(route)).toEqual([[-20, 10], [-19.995, 10]])
  })

  it('says what is left out, neutrally, in both languages', () => {
    const r: ObdRoute = { trip_id: 'a', privacy_m: 10, route_m: 500, max_accuracy_m: 50, points: route }
    expect(routeNote(r)).toMatch(/first and last 10 m/)
    expect(routeNote({ ...r, privacy_m: 0 })).toMatch(/whole drive is drawn/)
    const pt = inPortuguese(() => [routeNote(r), tr(NO_MAP_FILE), tr(NO_ROUTE)])
    for (const text of pt) {
      expect(text).not.toMatch(PT_VERDICT)
      expect(text.replace(/make map-download|\.pmtiles/g, '')).not.toMatch(ENGLISH_LEFT)
    }
  })
})
