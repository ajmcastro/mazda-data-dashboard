// Pure logic of a drive's map (PLAN.md M79, the Mac only): which value colours the route, its bands and legend in
// the reader's units, where the engine stopped while standing, and the point nearest a moment of the charts. No
// React and no map library in here. The map says where and how fast, never a judgement of the driving.

import { msg, tr } from './i18n'
import type { ObdRoute, ObdRoutePoint, ObdSeries } from './api/types'
import { fmtNum } from './lib'
import { chartPoints, seriesDigits, seriesLabel, seriesUnit } from './obd'

/** How many bands the colour of the route has. */
export const BANDS = 5

/** The value a series had at a moment: the last reading at or before it (as v_obd_frames carries values forward),
 * or the first one for a moment before any reading. Points are in time order. */
export function valueAt(points: readonly { t_s: number; value: number }[], t: number): number | null {
  if (!points.length) return null
  let lo = 0
  let hi = points.length - 1
  if (t < points[0].t_s) return points[0].value
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (points[mid].t_s <= t) lo = mid
    else hi = mid - 1
  }
  return points[lo].value
}

export interface Colouring {
  /** The band (0 .. BANDS-1) of each point, or null where the series has no value. */
  bands: (number | null)[]
  /** The legend: each band's range in the unit shown. */
  legend: { band: number; label: string }[]
  label: string
  unit: string
}

/** The route coloured by one series: its values at each point, in the unit shown, cut into equal bands from the
 * drive's lowest to its highest. A series that does not move gives one band. */
export function colouring(route: readonly ObdRoutePoint[], series: ObdSeries): Colouring {
  const shown = chartPoints(series).map((p, i) => ({ t_s: series.points[i].t_s, value: p.value }))
  const values = route.map((p) => valueAt(shown, p.t_s))
  const known = values.filter((v): v is number => v !== null)
  const lo = known.length ? Math.min(...known) : 0
  const hi = known.length ? Math.max(...known) : 0
  const step = (hi - lo) / BANDS
  const bandOf = (v: number) => (step > 0 ? Math.min(BANDS - 1, Math.floor((v - lo) / step)) : 0)
  const digits = seriesDigits(series)
  const legend =
    step > 0
      ? Array.from({ length: BANDS }, (_, b) => ({
          band: b,
          label: tr('{from} to {to}', { from: fmtNum(lo + b * step, digits), to: fmtNum(lo + (b + 1) * step, digits) }),
        }))
      : [{ band: 0, label: fmtNum(lo, digits) }]
  return { bands: values.map((v) => (v === null ? null : bandOf(v))), legend, label: seriesLabel(series), unit: seriesUnit(series) }
}

/** The pieces of the line: each pair of consecutive points with the band of the first (a gap of over a minute
 * between two fixes is not drawn across). */
export function pieces(route: readonly ObdRoutePoint[], bands: readonly (number | null)[]): { from: [number, number]; to: [number, number]; band: number | null }[] {
  const out = []
  for (let i = 1; i < route.length; i++) {
    const a = route[i - 1]
    const b = route[i]
    if (b.t_s - a.t_s > 60) continue
    out.push({ from: [a.lon, a.lat] as [number, number], to: [b.lon, b.lat] as [number, number], band: bands[i - 1] })
  }
  return out
}

/** Where the engine stopped while the car stood (stop-start): the route point at the start of each run of engine
 * speed 0 with speed 0, from the drive's own series (none without them). */
export function engineStops(route: readonly ObdRoutePoint[], speed?: ObdSeries, rpm?: ObdSeries): ObdRoutePoint[] {
  if (!speed || !rpm || !route.length) return []
  const out: ObdRoutePoint[] = []
  let stopped = false
  for (const p of rpm.points) {
    const off = p.value === 0 && (valueAt(speed.points, p.t_s) ?? 1) === 0
    if (off && !stopped) {
      const near = nearest(route, p.t_s)
      if (near && Math.abs(near.t_s - p.t_s) <= 30) out.push(near)
    }
    stopped = off
  }
  return out
}

/** The route point nearest a moment (seconds from the start), or null for an empty route. */
export function nearest(route: readonly ObdRoutePoint[], t: number): ObdRoutePoint | null {
  let best: ObdRoutePoint | null = null
  for (const p of route) if (!best || Math.abs(p.t_s - t) < Math.abs(best.t_s - t)) best = p
  return best
}

/** The box around the route: [[west, south], [east, north]], or null for an empty route. */
export function bounds(route: readonly ObdRoutePoint[]): [[number, number], [number, number]] | null {
  if (!route.length) return null
  const lons = route.map((p) => p.lon)
  const lats = route.map((p) => p.lat)
  return [[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]]
}

/** The line under the map: what is left out, in words. */
export function routeNote(r: ObdRoute): string {
  const ends = r.privacy_m > 0 ? tr('the first and last {m} m of the drive are not drawn', { m: fmtNum(r.privacy_m) }) : tr('the whole drive is drawn')
  return tr('Positions from the phone, read from the trip log now and never stored; {ends}; positions less accurate than {acc} m are left out.', {
    ends,
    acc: fmtNum(r.max_accuracy_m),
  })
}

export const NO_MAP_FILE = msg('No offline map file yet, so the route is drawn without streets. To add one, run make map-download (or put any .pmtiles map in the maps folder) and reload.')
export const NO_ROUTE = msg("No map for this drive: its trip log file is no longer in the car's data folder, or the phone recorded no position.")
