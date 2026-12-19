// Pure wording of the trip logs of an OBD adapter (PLAN.md M74). No React in here.
// A trip log says what the adapter read while driving: "the trip log recorded", never "the engine is". Mazda's
// figures for the same drive are its own estimate, shown next to the log's and never added to them. Times are
// the car's (the `local` text the API gives), never the browser's.

import { msg, tr, trn } from './i18n'
import type { ObdBand, ObdGear, ObdGearGroup, ObdMapCell, ObdPedalBin, ObdSeries, ObdTrip, ObdTripMore } from './api/types'
import { fmtDate, fmtNum } from './lib'
import { consumptionLabel, distanceText, fmtConsumption, fmtPressure, fmtSpeed, pressureDigits, pressureLabel, speedLabel, toPressure, toSpeed } from './units'

const has = (v: number | null | undefined): v is number => v !== null && v !== undefined

/** The coolant temperature a drive counts as warm from (the same 80 °C as v_obd_trip_summary). */
export const WARM_C = 80

/** On Trips for a car known only from its logs (M75): why the other pages are not there. */
export const LOGS_ONLY_NOTE = msg(
  "Only trip logs so far for this car: the pages built from Mazda's exports (overview, trends, warnings, faults, status) appear once an export of this car is loaded.",
)

/** M80: on the pages of a car fed by its trip logs, where its figures come from. */
export const TRIP_LOG_SOURCE = msg(
  "This car's figures come from its trip logs, not from Mazda: they cover the logged drives; litres are estimated from the air flow where the car sends no fuel rate; the fuel level is read while standing before and after a drive; the odometer starts at the reading in its settings.yaml and follows PID 01.31.",
)
/** M80: on Compare when one car's figures come from Mazda and the other's from trip logs. */
export const MIXED_SOURCES = msg(
  "One of these cars' figures come from its trip logs, the other's from Mazda's exports: distances agree closely, but the consumption is measured differently, so compare it with care.",
)
export const FROM_TRIP_LOGS = msg('from trip logs')

/** M80: the distance driven between the period's logged drives that no log saw (PID 01.31), in words. */
export function unloggedText(km: number): string {
  return km <= 0.5
    ? tr('Every km between the logged drives of the period was logged (PID 01.31, distance since the codes were cleared, rose only during them).')
    : tr('About {distance} were driven between logged drives without a log (the rise of PID 01.31, distance since the codes were cleared, outside the logged drives).', { distance: distanceText(km) })
}

/** A car whose shared figures come from its trip logs (M80). */
export const fedByTripLogs = (m: { data_source?: string | null } | undefined): boolean => m?.data_source === 'trip_logs'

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

/** The litres the log measured and what they come to per distance; for a car that sends no fuel rate (M76),
 * estimated from the air flow, and said so. */
export function fuelText(t: ObdTrip): string | null {
  if (!has(t.litres)) return null
  const litres = tr('{n} l', { n: fmtNum(t.litres, 2) })
  const text = has(t.l_per_100km) ? `${litres}, ${fmtConsumption(t.l_per_100km, 1)} ${consumptionLabel()}` : litres
  return t.fuel_from === 'air_flow' ? tr('{fuel} (estimated from the air flow)', { fuel: text }) : text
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

/** The chart groups of a drive (M78), in the order of the switch on the page. */
export type ChartGroup = 'drive' | 'engine' | 'fuel' | 'hybrid' | 'exhaust'
export const CHART_GROUPS: { id: ChartGroup; label: string }[] = [
  { id: 'drive', label: msg('Driving') },
  { id: 'engine', label: msg('Engine') },
  { id: 'fuel', label: msg('Fuel') },
  { id: 'hybrid', label: msg('Battery and voltage') },
  { id: 'exhaust', label: msg('Exhaust') },
]

type Kind = 'speed' | 'pressure' | 'plain'

/** A charted series: its name, group and how its values are shown (speed and pressures in the reader's units,
 * the rest as read). Those worked out from others (power, boost, fuel from the air flow) say so. */
export const SERIES: Record<string, { label: string; unit: string; digits: number; group: ChartGroup; kind?: Kind }> = {
  '01.0D': { label: msg('Speed'), unit: '', digits: 0, group: 'drive', kind: 'speed' },
  '01.0C': { label: msg('Engine speed'), unit: 'rpm', digits: 0, group: 'drive' },
  '01.49': { label: msg('Accelerator pedal, as the car reports it'), unit: '%', digits: 0, group: 'drive' },
  '01.05': { label: msg('Coolant temperature'), unit: '°C', digits: 0, group: 'engine' },
  '01.5C': { label: msg('Engine oil temperature'), unit: '°C', digits: 0, group: 'engine' },
  '01.04': { label: msg('Engine load'), unit: '%', digits: 0, group: 'engine' },
  power_kw: { label: msg('Engine power, from the car\'s torque values'), unit: 'kW', digits: 0, group: 'engine' },
  boost_asked_kpa: { label: msg('Boost the engine asked for (above the outside pressure)'), unit: '', digits: 0, group: 'engine', kind: 'pressure' },
  boost_kpa: { label: msg('Boost (above the outside pressure)'), unit: '', digits: 0, group: 'engine', kind: 'pressure' },
  '01.46': { label: msg('Outside air temperature'), unit: '°C', digits: 0, group: 'engine' },
  '01.0F': { label: msg('Intake air temperature'), unit: '°C', digits: 0, group: 'engine' },
  '01.77.1': { label: msg('Air temperature after the intercooler'), unit: '°C', digits: 0, group: 'engine' },
  '01.0E': { label: msg('Ignition timing advance'), unit: '°', digits: 0, group: 'engine' },
  '01.5E': { label: msg('Fuel rate'), unit: 'l/h', digits: 1, group: 'fuel' },
  fuel_lh: { label: msg('Fuel rate, estimated from the air flow'), unit: 'l/h', digits: 1, group: 'fuel' },
  '01.06': { label: msg('Short-term fuel trim'), unit: '%', digits: 1, group: 'fuel' },
  '01.07': { label: msg('Long-term fuel trim'), unit: '%', digits: 1, group: 'fuel' },
  '01.5B': { label: msg('Hybrid battery charge'), unit: '%', digits: 0, group: 'hybrid' },
  '01.9A.4': { label: msg('Hybrid battery current'), unit: 'A', digits: 0, group: 'hybrid' },
  '01.42': { label: msg('Engine module voltage'), unit: 'V', digits: 2, group: 'hybrid' },
  adapter_voltage: { label: msg('Voltage at the OBD port'), unit: 'V', digits: 1, group: 'hybrid' },
  '01.3C': { label: msg('Catalyst temperature'), unit: '°C', digits: 0, group: 'exhaust' },
  '01.78.1': { label: msg('Exhaust temperature, sensor 1'), unit: '°C', digits: 0, group: 'exhaust' },
  '01.78.2': { label: msg('Exhaust temperature, sensor 2'), unit: '°C', digits: 0, group: 'exhaust' },
  '01.78.3': { label: msg('Exhaust temperature, sensor 3'), unit: '°C', digits: 0, group: 'exhaust' },
  '01.78.4': { label: msg('Exhaust temperature, sensor 4'), unit: '°C', digits: 0, group: 'exhaust' },
  '01.83.1': { label: msg('NOx, sensor 1'), unit: 'ppm', digits: 0, group: 'exhaust' },
  '01.83.2': { label: msg('NOx, sensor 2'), unit: 'ppm', digits: 0, group: 'exhaust' },
  '01.8B.6': { label: msg('Particulate filter: the car\'s trigger for a regeneration'), unit: '%', digits: 1, group: 'exhaust' },
  '01.7A.1': { label: msg('Particulate filter: pressure across it'), unit: '', digits: 1, group: 'exhaust', kind: 'pressure' },
  '01.69.1': { label: msg('EGR valve, commanded'), unit: '%', digits: 0, group: 'exhaust' },
  '01.69.2': { label: msg('EGR valve, actual'), unit: '%', digits: 0, group: 'exhaust' },
}

export const NOX_NOTE = msg(
  'Left out: the zeros before a sensor is ready and its first value after them, a spike that can be the top of its scale.',
)

/** The charts that hold several lines (M84): what they are called and each line's short name. The lines of one chart
 * share a unit; a PID is in one chart only. A drive that has one of the lines shows it as a chart of its own. */
export const SHARED_CHARTS: { id: string; label: string; lines: Record<string, string>; note?: string }[] = [
  { id: 'fluids', label: msg('Coolant and oil temperature'), lines: { '01.05': msg('Coolant'), '01.5C': msg('Engine oil') } },
  { id: 'boost', label: msg('Boost, asked for and actual (above the outside pressure)'), lines: { boost_asked_kpa: msg('asked for'), boost_kpa: msg('actual') } },
  {
    id: 'air',
    label: msg('Air temperatures'),
    lines: { '01.46': msg('outside air'), '01.0F': msg('intake'), '01.77.1': msg('after the intercooler') },
  },
  {
    id: 'exhaust-temperature',
    label: msg('Exhaust temperatures'),
    lines: { '01.78.1': msg('sensor 1'), '01.78.2': msg('sensor 2'), '01.78.3': msg('sensor 3'), '01.78.4': msg('sensor 4') },
  },
  { id: 'nox', label: msg('NOx'), lines: { '01.83.1': msg('sensor 1'), '01.83.2': msg('sensor 2') }, note: NOX_NOTE },
  { id: 'egr', label: msg('EGR valve, commanded and actual'), lines: { '01.69.1': msg('commanded'), '01.69.2': msg('actual') } },
]

/** One chart of a drive: its lines, each with the name the legend gives it. */
export interface TripChart {
  id: string
  label: string
  lines: { name: string; series: ObdSeries }[]
  note: string | null
}

/** The charts a list of series makes, each where its first line is: shared ones together, the rest one each. */
export function chartsOf(series: readonly ObdSeries[]): TripChart[] {
  const out: TripChart[] = []
  for (const s of series) {
    const shared = SHARED_CHARTS.find((c) => s.pid in c.lines)
    const members = shared ? series.filter((x) => x.pid in shared.lines) : [s]
    if (members[0] !== s) continue // drawn with the first of its chart
    const note = shared?.note ? tr(shared.note) : null
    if (shared && members.length > 1) {
      out.push({ id: shared.id, label: tr(shared.label), lines: members.map((x) => ({ name: tr(shared.lines[x.pid]), series: x })), note })
    } else {
      out.push({ id: s.pid, label: seriesLabel(s), lines: [{ name: seriesLabel(s), series: s }], note })
    }
  }
  return out
}

/** A chart's rows: one per moment any line has a reading, each line's value under its PID (the lines are read at
 * slightly different moments of a pass, so a row often holds only some of them). */
export function chartRows(chart: TripChart): Record<string, number>[] {
  const rows = new Map<number, Record<string, number>>()
  for (const { series } of chart.lines) {
    for (const p of chartPoints(series)) {
      const row = rows.get(p.minute) ?? { minute: p.minute }
      row[series.pid] = p.value
      rows.set(p.minute, row)
    }
  }
  return [...rows.values()].sort((a, b) => a.minute - b.minute)
}

const kindOf = (s: ObdSeries): Kind => SERIES[s.pid]?.kind ?? 'plain'
export const seriesLabel = (s: ObdSeries): string => tr(SERIES[s.pid]?.label ?? s.name ?? s.pid)
export const seriesDigits = (s: ObdSeries): number => (kindOf(s) === 'pressure' ? Math.max(pressureDigits(), SERIES[s.pid].digits) : (SERIES[s.pid]?.digits ?? 1))
export function seriesUnit(s: ObdSeries): string {
  const kind = kindOf(s)
  return kind === 'speed' ? speedLabel() : kind === 'pressure' ? pressureLabel() : (SERIES[s.pid]?.unit ?? s.unit ?? '')
}

/** The groups that have a chart in this drive, each with its charts, in the switch's order. */
export function seriesGroups(series: readonly ObdSeries[]): { id: ChartGroup; label: string; charts: TripChart[] }[] {
  return CHART_GROUPS.map((g) => ({ id: g.id, label: tr(g.label), charts: chartsOf(series.filter((s) => SERIES[s.pid]?.group === g.id)) })).filter((g) => g.charts.length > 0)
}

/** A chart's points: minutes from the start, the value in the unit shown. */
export function chartPoints(s: ObdSeries): { minute: number; value: number }[] {
  const kind = kindOf(s)
  return s.points.map((p) => ({
    minute: Math.round((p.t_s / 60) * 100) / 100,
    value: kind === 'speed' ? (toSpeed(p.value) ?? p.value) : kind === 'pressure' ? (toPressure(p.value) ?? p.value) : p.value,
  }))
}

const signed = (v: number, digits = 0): string => `${v > 0 ? '+' : ''}${fmtNum(v, digits)}`

/** The drive's further figures (M78), each only when the car sent what it needs; words as "the log recorded". */
export function moreFigures(m: ObdTripMore): Figure[] {
  const out: Figure[] = []
  const add = (label: string, value: string | null, when: boolean) => {
    if (when && value !== null) out.push({ label: tr(label), value })
  }
  add(
    msg('Fuel standing and moving'),
    tr('{standing} l standing, {moving} l moving', { standing: fmtNum(m.litres_standing, 2), moving: fmtNum(m.litres_moving, 2) }),
    has(m.litres_standing) && has(m.litres_moving),
  )
  add(
    msg('No fuel going in while slowing down'),
    has(m.slowing_s) && m.slowing_s > 0
      ? tr('{time} of {total} slowing down ({pct} %)', { time: duration(m.fuel_cut_s), total: duration(m.slowing_s), pct: fmtNum((100 * (m.fuel_cut_s ?? 0)) / m.slowing_s) })
      : null,
    has(m.fuel_cut_s),
  )
  add(msg('Highest engine power'), tr('{kw} kW, from the car\'s own torque values', { kw: fmtNum(m.power_max_kw) }), has(m.power_max_kw) && m.power_max_kw! > 0)
  add(msg('Highest boost'), fmtPressure(m.boost_max_kpa), has(m.boost_max_kpa))
  add(
    msg('Hybrid battery current'),
    tr('{pos} Ah positive, {neg} Ah negative', { pos: fmtNum(m.ah_positive, 1), neg: fmtNum(m.ah_negative, 1) }),
    has(m.ah_positive) || has(m.ah_negative),
  )
  add(
    msg('Hybrid battery current, typical'),
    tr('{slowing} A while slowing down, {speeding} A while speeding up', { slowing: signed(m.current_slowing_a ?? 0), speeding: signed(m.current_speeding_up_a ?? 0) }),
    has(m.current_slowing_a) && has(m.current_speeding_up_a),
  )
  add(
    msg('Particulate filter'),
    m.dpf_start === m.dpf_end
      ? tr('{v} % of the way to a regeneration, as the car counts it (100 % = it starts one)', { v: fmtNum(m.dpf_end, 1) })
      : tr('{a} % to {b} % of the way to a regeneration, as the car counts it (100 % = it starts one)', { a: fmtNum(m.dpf_start, 1), b: fmtNum(m.dpf_end, 1) }),
    has(m.dpf_end),
  )
  add(msg('Particulate filter regeneration'), m.dpf_regen ? tr('one was running during this drive') : tr('none during this drive'), m.dpf_regen !== null && m.dpf_regen !== undefined)
  add(msg('Pressure across the particulate filter'), tr('up to {p}', { p: fmtPressure(m.dpf_dp_max) }), has(m.dpf_dp_max))
  add(msg('Catalyst temperature'), tr('up to {c} °C', { c: fmtNum(m.catalyst_max_c) }), has(m.catalyst_max_c))
  add(msg('Intake air at the start'), `${fmtNum(m.intake_start_c)} °C`, has(m.intake_start_c))
  add(
    msg('Driven since the previous log, without a log'),
    tr('about {distance} (PID 01.31 rose by that much between the two drives)', { distance: distanceText(m.unlogged_km_before) }),
    has(m.unlogged_km_before) && m.unlogged_km_before! > 0,
  )
  add(
    msg('Since the diagnostic codes were last cleared'),
    tr('{distance} and {n} warm-ups', { distance: distanceText(m.since_clear_km), n: fmtNum(m.since_clear_warmups) }),
    has(m.since_clear_km) && has(m.since_clear_warmups),
  )
  return out
}

const BAND_EDGES = [0, 30, 60, 90]

/** The speed bands of a drive: the band in the reader's units, its time, distance and fuel (consumption from 0.5 km). */
export function bandRows(bands: readonly ObdBand[]): { band: number; label: string; time: string; distance: string; fuel: string | null; consumption: string | null; pct: number }[] {
  const total = bands.reduce((sum, b) => sum + b.seconds, 0)
  return bands.map((b) => {
    const label =
      b.band === 0
        ? tr('standing')
        : b.band === 4
          ? tr('{from} and over', { from: fmtSpeed(90, 0) })
          : tr('{from} to {to}', { from: fmtSpeed(BAND_EDGES[b.band - 1], 0), to: fmtSpeed(BAND_EDGES[b.band], 0) })
    return {
      band: b.band,
      label,
      time: duration(b.seconds),
      distance: b.band === 0 ? '—' : distanceText(b.km, 1),
      fuel: b.has_fuel && has(b.litres) ? tr('{n} l', { n: fmtNum(b.litres, 2) }) : null,
      consumption: b.has_fuel && has(b.litres) && b.km >= 0.5 ? `${fmtConsumption((100 * b.litres) / b.km, 1)} ${consumptionLabel()}` : null,
      pct: total > 0 ? Math.round((1000 * b.seconds) / total) / 10 : 0,
    }
  })
}

/** Shares of the time at each pedal position (5-point steps as the car reports them). */
export function pedalShares(bins: readonly ObdPedalBin[]): { label: string; pct: number }[] {
  const total = bins.reduce((sum, b) => sum + b.seconds, 0)
  return total > 0 ? bins.map((b) => ({ label: `${b.pedal_from}–${b.pedal_from + 5} %`, pct: Math.round((1000 * b.seconds) / total) / 10 })) : []
}

/** The engine map as a grid: engine speed columns, load rows (highest first), each cell's share of the time. */
export function engineGrid(cells: readonly ObdMapCell[]): { rpms: number[]; loads: number[]; share: (rpm: number, load: number) => number } {
  const total = cells.reduce((sum, c) => sum + c.seconds, 0)
  const rpms = [...new Set(cells.map((c) => c.rpm_from))].sort((a, b) => a - b)
  const top = Math.max(0, ...cells.map((c) => c.load_from))
  const loads: number[] = []
  for (let l = top; l >= 0; l -= 10) loads.push(l)
  const at = new Map(cells.map((c) => [`${c.rpm_from}|${c.load_from}`, c.seconds]))
  return { rpms, loads, share: (rpm, load) => (total > 0 ? (at.get(`${rpm}|${load}`) ?? 0) / total : 0) }
}

/** Gears estimated from speed and engine speed (a car that does not report its gear): shown only when clear. */
export function estimatedGears(groups: readonly ObdGearGroup[]): { label: string; ratio: string; pct: number }[] {
  if (groups.length < 2 || !groups.every((g) => g.clear)) return []
  const total = groups.reduce((sum, g) => sum + g.seconds, 0)
  return groups.map((g) => ({
    label: tr('gear {k}?', { k: g.k }),
    ratio: tr('{speed} per 1000 rpm', { speed: fmtSpeed(g.kmh_per_1000rpm, 1) }),
    pct: total > 0 ? Math.round((1000 * g.seconds) / total) / 10 : 0,
  }))
}

export const GEAR_ESTIMATE_NOTE = msg(
  "This car does not report its gear: each group is a ratio of speed to engine speed the drive kept coming back to, numbered from the lowest. An estimate; the clutch, coasting and the first metres in a gear are left out.",
)

/** Each gear's share of the time moving, in gear order. */
export function gearShares(gears: readonly ObdGear[]): { gear: number; seconds: number; pct: number }[] {
  const total = gears.reduce((sum, g) => sum + g.seconds, 0)
  return total > 0 ? gears.map((g) => ({ gear: g.gear, seconds: g.seconds, pct: Math.round((1000 * g.seconds) / total) / 10 })) : []
}

/** One line for the list of drives. */
export function tripLine(t: ObdTrip): string {
  return [fuelText(t), warmUp(t)].filter(Boolean).join(' · ')
}
