// Pure wording of the trip logs of an OBD adapter (PLAN.md M74). No React in here.
// A trip log says what the adapter read while driving: "the trip log recorded", never "the engine is". Mazda's
// figures for the same drive are its own estimate, shown next to the log's and never added to them. Times are
// the car's (the `local` text the API gives), never the browser's.

import { msg, tr, trn } from './i18n'
import type { ObdGear, ObdSeries, ObdTrip } from './api/types'
import { fmtDate, fmtNum } from './lib'
import { consumptionLabel, distanceText, fmtConsumption, fmtSpeed, speedLabel, toSpeed } from './units'

const has = (v: number | null | undefined): v is number => v !== null && v !== undefined

/** The coolant temperature a drive counts as warm from (the same 80 °C as v_obd_trip_summary). */
export const WARM_C = 80

export const TRIPS_NOTE = msg(
  "What an OBD adapter read from the car while it was driven, one drive per log. These figures are the trip log's: Mazda's totals on the other pages never include them. A log newer than Mazda's latest download is listed too; it is matched to Mazda's status reports once a download covers it.",
)

/** "2026-12-07 15:28" (the car's local time, as the API gives it) -> "07 Dec 2026 15:28". */
export function localText(local: string | null | undefined): string {
  if (!local) return '—'
  return `${fmtDate(local.slice(0, 10))} ${local.slice(11, 16)}`
}

/** 1750 -> "29 min"; 4000 -> "1 h 7 min"; 40 -> "under a minute". */
export function duration(seconds: number | null | undefined): string {
  if (!has(seconds)) return '—'
  const minutes = Math.round(seconds / 60)
  if (minutes < 1) return tr('under a minute')
  if (minutes < 60) return tr('{n} min', { n: minutes })
  return tr('{h} h {m} min', { h: Math.floor(minutes / 60), m: minutes % 60 })
}

/** "7.3 km in 29 min" (the distance from the log's odometer, else from its speed). */
export function tripTitle(t: ObdTrip): string {
  if (!has(t.km)) return tr('A drive of {time}', { time: duration(t.duration_s) })
  return tr('{distance} in {time}', { distance: distanceText(t.km, 1), time: duration(t.duration_s) })
}

/** The litres the log measured and what they come to per distance. */
export function fuelText(t: ObdTrip): string | null {
  if (!has(t.litres)) return null
  const litres = tr('{n} l', { n: fmtNum(t.litres, 2) })
  return has(t.l_per_100km) ? `${litres}, ${fmtConsumption(t.l_per_100km, 1)} ${consumptionLabel()}` : litres
}

/** How the coolant went: warm after N minutes, started warm, or not warm by the end. */
export function warmUp(t: ObdTrip): string | null {
  if (!has(t.coolant_start_c)) return null
  if (t.coolant_start_c >= WARM_C) return tr('started warm ({c} °C)', { c: fmtNum(t.coolant_start_c) })
  if (has(t.warm_after_s)) {
    return tr('coolant at {warm} °C after {time} (from {c} °C)', { warm: WARM_C, time: duration(t.warm_after_s), c: fmtNum(t.coolant_start_c) })
  }
  return tr('coolant below {warm} °C all the way ({start} to {end} °C)', { warm: WARM_C, start: fmtNum(t.coolant_start_c), end: fmtNum(t.coolant_end_c) })
}

/** Mazda's own figures for the stretch around the drive, or why there are none yet. */
export function stretchText(t: ObdTrip): string {
  if (!t.stretch_start || !t.stretch_end) {
    return tr("No stretch of Mazda's status reports around this drive yet: a later download may cover it.")
  }
  const hours = (Date.parse(t.stretch_end) - Date.parse(t.stretch_start)) / 3_600_000
  const others = (t.stretch_trips ?? 1) - 1
  const base = tr("Mazda's status reports around it: {distance} between two reports {gap} apart, about {consumption} by the car's own estimate.", {
    distance: distanceText(t.stretch_km, 1),
    gap: hours < 1 ? duration(hours * 3600) : trn('1 hour', '{n} hours', Math.round(hours)),
    consumption: has(t.stretch_l_per_100km) ? `${fmtConsumption(t.stretch_l_per_100km, 1)} ${consumptionLabel()}` : '—',
  })
  return others > 0 ? `${base} ${trn('That stretch also holds 1 other logged drive.', 'That stretch also holds {n} other logged drives.', others)}` : base
}

const FROM_SPEED = msg('from the speed')
const FROM_ODOMETER = msg('from the odometer')

export interface Figure {
  label: string
  value: string
}

/** Every figure the log has, in a fixed order; a figure the car does not send is left out. */
export function figures(t: ObdTrip): Figure[] {
  const out: Figure[] = []
  const add = (label: string, value: string | null, when = true) => {
    if (when && value !== null) out.push({ label: tr(label), value })
  }
  add(msg('Distance'), has(t.km) ? `${distanceText(t.km, 1)} (${tr(t.km_from === 'speed' ? FROM_SPEED : FROM_ODOMETER)})` : null)
  add(msg('Time'), duration(t.duration_s))
  add(msg('Fuel used'), fuelText(t))
  add(msg('Moving'), duration(t.moving_s), has(t.moving_s))
  add(msg('Standing, engine running'), duration(t.idle_s), has(t.idle_s))
  add(msg('Standing, engine stopped'), duration(t.engine_off_s), has(t.engine_off_s))
  add(msg('Average speed while moving'), fmtSpeed(t.moving_speed_kmh, 0), has(t.moving_speed_kmh))
  add(msg('Top speed'), fmtSpeed(t.max_speed_kmh, 0), has(t.max_speed_kmh))
  add(msg('Coolant'), warmUp(t))
  add(msg('Lowest voltage at the start'), tr('{v} V at the OBD port', { v: fmtNum(t.start_voltage_min, 1) }), has(t.start_voltage_min))
  add(msg('Engine module voltage'), tr('{v} V in the middle', { v: fmtNum(t.module_voltage_median, 2) }), has(t.module_voltage_median))
  add(
    msg('Hybrid battery charge'),
    tr('{start} % to {end} %', { start: fmtNum(t.hybrid_soc_start), end: fmtNum(t.hybrid_soc_end) }),
    has(t.hybrid_soc_start),
  )
  add(msg('Long-term fuel trim'), `${t.ltft_median! > 0 ? '+' : ''}${fmtNum(t.ltft_median, 1)} %`, has(t.ltft_median))
  if (has(t.app_km) || has(t.app_fuel_l)) {
    add(
      msg('The OBDLink app said'),
      [has(t.app_km) ? distanceText(t.app_km, 1) : null, has(t.app_fuel_l) ? tr('{n} l', { n: fmtNum(t.app_fuel_l, 2) }) : null]
        .filter(Boolean)
        .join(', '),
    )
  }
  return out
}

/** A charted PID: its name and how its values are shown (speed in the reader's units, the rest as read). */
export const SERIES: Record<string, { label: string; unit: string; digits: number }> = {
  '01.0D': { label: msg('Speed'), unit: '', digits: 0 },
  '01.0C': { label: msg('Engine speed'), unit: 'rpm', digits: 0 },
  '01.05': { label: msg('Coolant temperature'), unit: '°C', digits: 0 },
  '01.5E': { label: msg('Fuel rate'), unit: 'l/h', digits: 1 },
  '01.42': { label: msg('Engine module voltage'), unit: 'V', digits: 2 },
  adapter_voltage: { label: msg('Voltage at the OBD port'), unit: 'V', digits: 1 },
  '01.5B': { label: msg('Hybrid battery charge'), unit: '%', digits: 0 },
}

export const seriesLabel = (s: ObdSeries): string => tr(SERIES[s.pid]?.label ?? s.name ?? s.pid)
export const seriesDigits = (s: ObdSeries): number => SERIES[s.pid]?.digits ?? 1
export const seriesUnit = (s: ObdSeries): string => (s.pid === '01.0D' ? speedLabel() : (SERIES[s.pid]?.unit ?? s.unit ?? ''))

/** A chart's points: minutes from the start, the value in the unit shown. */
export function chartPoints(s: ObdSeries): { minute: number; value: number }[] {
  return s.points.map((p) => ({
    minute: Math.round((p.t_s / 60) * 100) / 100,
    value: s.pid === '01.0D' ? (toSpeed(p.value) ?? p.value) : p.value,
  }))
}

/** Each gear's share of the time moving, in gear order. */
export function gearShares(gears: readonly ObdGear[]): { gear: number; seconds: number; pct: number }[] {
  const total = gears.reduce((sum, g) => sum + g.seconds, 0)
  return total > 0 ? gears.map((g) => ({ gear: g.gear, seconds: g.seconds, pct: Math.round((1000 * g.seconds) / total) / 10 })) : []
}

/** One line for the list of drives. */
export function tripLine(t: ObdTrip): string {
  return [fuelText(t), warmUp(t)].filter(Boolean).join(' · ')
}
