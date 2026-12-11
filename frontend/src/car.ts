// What the car's latest status reports say, part by part (PLAN.md M38). No React and no 3D in here: the list
// panel shows this as it is and the 3D scene (M39) draws the same parts, so the two can never disagree.
// Nothing is interpreted beyond what the other panels already assume: a door value of 0 is "closed", any other
// value is "open", a value the car flagged Invalid (null here) stays "unknown", and no pressure or fuel limit is
// invented (a wheel is marked only by the car's own flag or the "clearly the lowest" rule of the tire drawing).

import { msg, tr, trn } from './i18n'
import type { CarWarningFlag, CarWarnings, DoorPoint, OilService, Overview, StatusPoint, TireReading } from './api/types'
import { fmtAge, fmtDateTime, fmtNum, OIL_SOON_KM } from './lib'
import { distanceText, fmtDistance, fmtPressure, pressureText } from './units'
import { documents, engineStateNote, meaningOf, type Meanings } from './signals'

export type PartId =
  | 'wheel_fl' | 'wheel_fr' | 'wheel_rl' | 'wheel_rr'
  | 'door_driver' | 'door_passenger' | 'door_rear_left' | 'door_rear_right'
  | 'trunk' | 'hood' | 'fuel' | 'engine' | 'dash'

/** `absent` = this car does not send it (the part gets no label); `unknown` = sent, but not usable now. */
export type PartState = 'ok' | 'attention' | 'open' | 'unknown' | 'absent'

export type PartGroup = 'wheels' | 'doors' | 'other'

export interface Part {
  id: PartId
  name: string
  group: PartGroup
  state: PartState
  /** The figure shown next to the part, e.g. "230 kPa", "closed", "62 %". */
  value: string
  /** The shorter name and figure for a 3D label, when the full ones do not fit (set here so no language is parsed back). */
  short?: { name: string; value: string }
  /** Further lines of the label, most important first. */
  notes: string[]
  /** When the car reported it (ISO, UTC), when known. */
  at: string | null
  /** The figure is an old one the car kept showing (stale tire measurement). */
  old: boolean
  /** Open alerts that are about this part (M55); 0 when none, or when the caller gave no alerts. */
  alerts?: number
}

export interface CarState {
  /** Every part, always in the same order, `absent` ones included. */
  parts: Part[]
  /** False when no part has anything to show (an empty period or database). */
  hasData: boolean
  /** Time of the status snapshot most figures come from. */
  asOf: string | null
}

/** A wheel is "clearly the lowest" when it is the lowest and this far (kPa) under the highest: the rule of `Tires.tsx`.
 *  Rules are always applied in the data's units; only what is shown follows the reader's choice (`units.ts`). */
export const LOWEST_SPREAD_KPA = 20

export const CAR_NOTES = [
  msg('A door value of 0 is assumed to mean closed; any other value is shown as open with the raw value.'),
  msg('Lock codes are shown raw: their meaning is not documented.'),
  msg("Fuel, tires, doors and the odometer are the newest in the selected period; the warning flags and the oil countdown are the car's latest."),
] as const
const LOCK_NOTE = CAR_NOTES[1]

/** The notes under the panel: the one about raw lock codes only when the platform does not document them (M72). */
export const carNotes = (m?: Meanings): readonly string[] =>
  documents(m, 'locklinkswdrv') ? CAR_NOTES.filter((n) => n !== LOCK_NOTE) : CAR_NOTES

/** A flag of the car's own in words when its platform documents the value (M72), the raw value otherwise. */
function flagWords(f: CarWarningFlag, m: Meanings | undefined): string {
  return meaningOf(m, f.flag, f.value)?.label.toLowerCase() ?? tr('raw {value}', { value: fmtNum(f.value) })
}

const WHEELS: { id: PartId; name: string; short: string; key: 'tire_fl_kpa' | 'tire_fr_kpa' | 'tire_rl_kpa' | 'tire_rr_kpa'; flag: string }[] = [
  { id: 'wheel_fl', name: msg('Front left wheel'), short: msg('Front left'), key: 'tire_fl_kpa', flag: 'fltyrepresswarn' },
  { id: 'wheel_fr', name: msg('Front right wheel'), short: msg('Front right'), key: 'tire_fr_kpa', flag: 'frtyrepresswarn' },
  { id: 'wheel_rl', name: msg('Rear left wheel'), short: msg('Rear left'), key: 'tire_rl_kpa', flag: 'rltyrepresswarn' },
  { id: 'wheel_rr', name: msg('Rear right wheel'), short: msg('Rear right'), key: 'tire_rr_kpa', flag: 'rrtyrepresswarn' },
]

const DOORS: { id: PartId; name: string; key: 'door_driver' | 'door_passenger' | 'door_rear_left' | 'door_rear_right' | 'trunk' | 'hood'; lock?: 'lock_driver' | 'lock_passenger' }[] = [
  { id: 'door_driver', name: msg('Driver door'), key: 'door_driver', lock: 'lock_driver' },
  { id: 'door_passenger', name: msg('Passenger door'), key: 'door_passenger', lock: 'lock_passenger' },
  { id: 'door_rear_left', name: msg('Rear left door'), key: 'door_rear_left' },
  { id: 'door_rear_right', name: msg('Rear right door'), key: 'door_rear_right' },
  { id: 'trunk', name: msg('Trunk'), key: 'trunk' },
  { id: 'hood', name: msg('Hood'), key: 'hood' },
]

/** The car's flags that belong to one part; every other flag that is on is listed at the dashboard. */
const OIL_FLAG = 'oillevelwarning'
const PART_FLAGS = new Set([...WHEELS.map((w) => w.flag), OIL_FLAG])

const num = (v: number | null | undefined): v is number => typeof v === 'number' && !Number.isNaN(v)

function wheels(o: Overview | undefined, flags: Map<string, CarWarningFlag>, m?: Meanings): Part[] {
  const s = o?.status
  const values = WHEELS.map((w) => s?.[w.key]).filter(num)
  const lowest = values.length ? Math.min(...values) : null
  const spread = values.length ? Math.max(...values) - Math.min(...values) : 0
  // a car that has never sent a pressure nor a tire flag has no tire sensors to show
  const sends = values.length > 0 || WHEELS.some((w) => flags.has(w.flag))
  return WHEELS.map((w) => {
    const v = s?.[w.key]
    const flag = flags.get(w.flag)
    const notes: string[] = []
    let state: PartState = !sends ? 'absent' : num(v) ? 'ok' : 'unknown'
    if (flag?.is_on) {
      state = 'attention'
      notes.push(tr("the car's tire flag is on ({value})", { value: flagWords(flag, m) }))
    } else if (flag && meaningOf(m, flag.flag, flag.value)?.state === 'unknown') {
      notes.push(tr("the car's tire flag: {value}", { value: flagWords(flag, m) }))
    }
    if (num(v) && v === lowest && spread >= LOWEST_SPREAD_KPA) {
      state = 'attention'
      notes.push(tr('lowest of the four, {spread} under the highest', { spread: pressureText(spread) }))
    }
    const old = num(v) && s?.tire_stale === true
    if (num(v) && s?.tire_measured_at) {
      notes.push(
        old
          ? tr('old reading: measured {at}, {age} before this snapshot', { at: fmtDateTime(s.tire_measured_at), age: fmtAge(s.tire_age_minutes) })
          : tr('measured {at}', { at: fmtDateTime(s.tire_measured_at) }),
      )
    } else if (num(v)) notes.push(tr('measurement time unknown'))
    return {
      id: w.id, name: tr(w.name), short: { name: tr(w.short), value: num(v) ? fmtPressure(v) : state === 'absent' ? tr('not sent') : tr('unknown') }, group: 'wheels', state, old,
      value: num(v) ? fmtPressure(v) : state === 'absent' ? tr('not sent') : tr('unknown'),
      notes,
      at: num(v) ? (s?.tire_measured_at ?? s?.at ?? null) : (flag?.last_read_at ?? null),
    }
  })
}

/** Does the report carry this door at all (M76)? A two-door car sends no rear door: absent, not unknown. A report
 * that does not say (a phone pack's view before M76, test data) carries every part. */
function sends(d: DoorPoint, key: string): boolean {
  return d.parts_sent == null || d.parts_sent.split(',').includes(key)
}

function doors(d: DoorPoint | undefined, m?: Meanings): Part[] {
  return DOORS.map((def) => {
    if (!d || !sends(d, def.key)) return { id: def.id, name: tr(def.name), group: 'doors', state: 'absent', value: tr('not sent'), notes: [], at: null, old: false }
    const v = d[def.key]
    const notes: string[] = []
    // the two lock switches count the other way round from each other: only the documented words say which (M72)
    const lock = def.lock ? meaningOf(m, def.lock === 'lock_driver' ? 'locklinkswdrv' : 'locklinkswpsngr', d[def.lock]) : null
    if (lock) notes.push(tr('lock: {state}', { state: lock.label.toLowerCase() }))
    else if (def.lock && num(d[def.lock])) notes.push(tr('lock code {code}', { code: fmtNum(d[def.lock]) }))
    // a failure the lock switch itself reports marks the door, as the car's own flags mark a part
    const failed = lock?.state === 'attention'
    return {
      id: def.id, name: tr(def.name), group: 'doors', old: false, at: d.created_at, notes,
      state: failed ? 'attention' : !num(v) ? 'unknown' : v === 0 ? 'ok' : 'open',
      value: !num(v) ? tr('unknown') : v === 0 ? tr('closed') : tr('open (raw {value})', { value: fmtNum(v) }),
    }
  })
}

function fuel(o: Overview | undefined): Part {
  const s = o?.status
  const level = s?.fuel_level_pct
  const notes = num(s?.range_km) ? [tr('range {distance}', { distance: fmtDistance(s.range_km) })] : []
  return {
    id: 'fuel', name: tr('Fuel tank'), group: 'other', old: false, notes, at: num(level) ? (s?.at ?? null) : null,
    state: num(level) ? 'ok' : 'absent',
    value: num(level) ? `${fmtNum(level)} %` : tr('not sent'),
  }
}

function engine(o: Overview | undefined, oil: OilService | undefined, flags: Map<string, CarWarningFlag>, m?: Meanings): Part {
  const flag = flags.get(OIL_FLAG)
  const km = oil?.has_data ? oil.remaining_km : null
  // the engine state of the report shown (M72): a note, never a state
  const running = engineStateNote(m, o?.status.engine_state)
  const notes: string[] = running ? [running] : []
  let state: PartState = num(km) || flag || running ? 'ok' : 'absent'
  if (flag?.is_on) {
    state = 'attention'
    notes.push(tr("the car's oil level flag is on ({value})", { value: flagWords(flag, m) }))
  } else if (flag && meaningOf(m, flag.flag, flag.value)?.state === 'unknown') {
    notes.push(tr("the car's oil level flag: {value}", { value: flagWords(flag, m) }))
  }
  if (num(km)) {
    if (km <= OIL_SOON_KM) {
      state = 'attention'
      notes.push(tr('oil change due soon'))
    }
    notes.push(tr("the car's own countdown, in steps of 1,000 km or more"))
    if (num(oil?.km_since_reading) && oil.km_since_reading >= 50) notes.push(tr('{distance} driven since', { distance: distanceText(oil.km_since_reading) }))
  }
  return {
    id: 'engine', name: tr('Engine'), group: 'other', state, old: false, notes,
    short: num(km) ? { name: tr('Oil change in'), value: distanceText(km) } : flag ? { name: tr('Oil level flag'), value: flag.is_on ? tr('on') : tr('clear') } : undefined,
    value: num(km) ? tr('{distance} to oil change', { distance: distanceText(km) }) : flag ? (flag.is_on ? tr('oil level flag on') : tr('oil level flag clear')) : running ? (meaningOf(m, 'enginestate', o?.status.engine_state)?.label ?? '') : tr('not sent'),
    at: num(km) ? (oil?.read_at ?? null) : flag ? (flag.last_read_at ?? null) : (o?.status.at ?? null),
  }
}

function dash(o: Overview | undefined, flags: Map<string, CarWarningFlag>, m?: Meanings): Part {
  const on = [...flags.values()].filter((f) => f.is_on && !PART_FLAGS.has(f.flag))
  const km = o?.odometer_km
  return {
    id: 'dash', name: tr('Dashboard'), group: 'other', old: false,
    state: on.length ? 'attention' : num(km) ? 'ok' : 'absent',
    value: num(km) ? fmtDistance(km) : on.length ? tr('warning on') : tr('not sent'),
    notes: on.map((f) => tr('flag on: {label} ({value})', { label: tr(f.label), value: flagWords(f, m) })),
    at: num(km) ? (o?.odometer_at ?? null) : (on[0]?.last_read_at ?? null),
  }
}

/** The car, part by part, from the answers of the four endpoints the panel reads (any of them may be missing). */
export function carState(
  overview: Overview | undefined,
  door: DoorPoint | undefined,
  oil: OilService | undefined,
  carWarnings: CarWarnings | undefined,
  /** notes to add to parts by id (the tire leak forecast, M51): text only, a note never changes a state */
  extraNotes: Record<string, string> = {},
  /** open alerts by part (M55, `alertCounts`): a marker with the count, which never changes a state either */
  alertsBy: Partial<Record<PartId, number>> = {},
  /** what the platform documents its values to mean (M72, `meanings`); without it the raw values are shown */
  m?: Meanings,
): CarState {
  const flags = new Map((carWarnings?.has_data ? carWarnings.flags : []).map((f) => [f.flag, f]))
  const parts = [...wheels(overview, flags, m), ...doors(door, m), fuel(overview), engine(overview, oil, flags, m), dash(overview, flags, m)].map((p) =>
    extraNotes[p.id] && p.state !== 'absent' ? { ...p, notes: [...p.notes, extraNotes[p.id]] } : p,
  ).map((p) => (alertsBy[p.id] && p.state !== 'absent' ? { ...p, alerts: alertsBy[p.id] } : p))
  return {
    parts,
    hasData: parts.some((p) => p.state !== 'absent'),
    asOf: overview?.status.at ?? door?.created_at ?? null,
  }
}

/** The parts to list (those the car sends), by group. */
export function listedParts(car: CarState, group: PartGroup): Part[] {
  return car.parts.filter((p) => p.group === group && p.state !== 'absent')
}

/** The word on a part's badge; null for a part with nothing to remark (an unknown part says so as its value). */
export function stateBadge(p: Part): { kind: 'critical' | 'warning'; text: string } | null {
  if (p.state === 'attention') return { kind: 'critical', text: tr('check') }
  if (p.state === 'open') return { kind: 'warning', text: tr('open') }
  if (p.old) return { kind: 'warning', text: tr('old reading') }
  return null
}

/** One sentence above the list. */
export function carHeadline(car: CarState): string {
  if (!car.hasData) return tr('No status report in this period.')
  const shown = car.parts.filter((p) => p.state !== 'absent')
  const attention = shown.filter((p) => p.state === 'attention')
  const open = shown.filter((p) => p.state === 'open')
  const unknown = shown.filter((p) => p.state === 'unknown')
  const names = (ps: Part[]) => ps.map((p) => p.name.toLowerCase()).join(', ')
  const said: string[] = []
  if (attention.length) said.push(tr('To check: {parts}.', { parts: names(attention) }))
  if (open.length) said.push(tr('Open: {parts}.', { parts: names(open) }))
  if (unknown.length) said.push(tr('Unknown: {parts}.', { parts: names(unknown) }))
  return said.length ? said.join(' ') : tr('Nothing to remark in the latest reports.')
}

// ---- how the panel is shown ----

export type CarView = '3d' | 'list'
export const CAR_VIEW_KEY = 'cx5.car-view'

/** The remembered choice; anything but "list" means the 3D view. */
export const parseCarView = (value: unknown): CarView => (value === 'list' ? 'list' : '3d')

/** What the panel shows: the 3D view when it was chosen and nothing went wrong drawing it (`failed` = why it gave up). */
export function carView(choice: CarView, failed: string | null): CarView {
  return choice === '3d' && !failed ? '3d' : 'list'
}

// ------------------------------------------------------------ alerts on the car (M55)

const WHEEL_BY_NAME: Record<string, PartId> = { 'front left': 'wheel_fl', 'front right': 'wheel_fr', 'rear left': 'wheel_rl', 'rear right': 'wheel_rr' }
const WHEEL_BY_CODE: Record<string, PartId> = { fl: 'wheel_fl', fr: 'wheel_fr', rl: 'wheel_rl', rr: 'wheel_rr' }
const OPEN_PART_IDS: PartId[] = ['door_driver', 'door_passenger', 'door_rear_left', 'door_rear_right', 'trunk', 'hood']
const WHEEL_BY_FLAG: Record<string, PartId> = Object.fromEntries(WHEELS.map((w) => [w.flag, w.id]))

/**
 * The part each alert rule is about, from the rule and its `dedup_key` (never from the alert's text): a wheel
 * for the tire rules and the car's tire flags, the engine for oil, the fuel tank for fuel, the dashboard for
 * what the car tells the driver or a workshop reads out, and `null` for what is not about the car at all.
 * **Every rule of `alerts/detectors.py` needs an entry** (a test reads that file).
 */
export const ALERT_PART: Record<string, (key: string[]) => PartId | null> = {
  low_tire_pressure: (k) => WHEEL_BY_NAME[k[1]] ?? 'dash',
  tire_leak_forecast: (k) => WHEEL_BY_CODE[k[1]] ?? 'dash',
  car_warning_flag: (k) => WHEEL_BY_FLAG[k[1]] ?? (k[1] === OIL_FLAG ? 'engine' : 'dash'),
  oil_change_due: () => 'engine',
  low_fuel: () => 'fuel',
  high_consumption: () => 'fuel',
  new_warning_flag: () => 'dash',
  new_warning_code: () => 'dash',
  warning_spike: () => 'dash',
  new_dtc: () => 'dash',
  recurring_dtc: () => 'dash',
  low_battery_frame: () => 'dash',
  burglar_alarm: () => 'dash',
  // the part a report stood out for: the fuel tank, an open door (the first listed), or the dashboard for the
  // tire spread (no single wheel) and the hazard lights; a report's hour is not about a part
  unusual_report: (k) =>
    k[1] === 'fuel_drop_parked' ? 'fuel' : k[1] === 'open' ? (OPEN_PART_IDS.find((id) => id === (k[2] ?? '').split('+')[0]) ?? 'dash') : k[1] === 'tire_spread' ? 'dash' : null,
  data_gap: () => null, // about the exports, not the car
  check_engine_distance: () => 'dash', // the check-engine light (M80)
  codes_cleared: () => null, // about the car's diagnostic memory, not a part
  mil_on: () => 'dash', // the check-engine light, as an OBDLink report read it (M81)
  obd_test_failed: () => 'engine', // an engine unit's on-board test (M81)
}

/** The part an alert is about; null for a rule that is not about the car, or one this app does not know. */
export function alertPart(alert: { rule: string; dedup_key?: string | null }): PartId | null {
  const of = ALERT_PART[alert.rule]
  return of ? of((alert.dedup_key ?? '').split(':')) : null
}

/** How many of these alerts are about each part (pass the open ones). */
export function alertCounts(alerts: readonly { rule: string; dedup_key?: string | null }[] | undefined): Partial<Record<PartId, number>> {
  const out: Partial<Record<PartId, number>> = {}
  for (const a of alerts ?? []) {
    const part = alertPart(a)
    if (part) out[part] = (out[part] ?? 0) + 1
  }
  return out
}

/** "2 open alerts" */
export const alertsText = (n: number): string => trn('{n} open alert', '{n} open alerts', n)

const PART_NAMES: Record<PartId, string> = {
  wheel_fl: msg('Front left wheel'), wheel_fr: msg('Front right wheel'), wheel_rl: msg('Rear left wheel'), wheel_rr: msg('Rear right wheel'),
  door_driver: msg('Driver door'), door_passenger: msg('Passenger door'), door_rear_left: msg('Rear left door'), door_rear_right: msg('Rear right door'),
  trunk: msg('Trunk'), hood: msg('Hood'), fuel: msg('Fuel tank'), engine: msg('Engine'), dash: msg('Dashboard'),
}
/** A part's name from its id (for the Alerts page's filter); null for something that is not a part. */
export const partName = (id: string | null | undefined): string | null => (id && id in PART_NAMES ? tr(PART_NAMES[id as PartId]) : null)

// ------------------------------------------------------------ the car at an earlier report (M56)

export interface CarAt {
  car: CarState
  /** the report shown, counted from 1, and how many there are */
  index: number
  total: number
  /** when that report was made (ISO, UTC); null without reports */
  at: string | null
}

const byTime = <T,>(items: readonly T[] | undefined, time: (item: T) => string): T[] =>
  [...(items ?? [])].sort((a, b) => Date.parse(time(a)) - Date.parse(time(b)))

/** The last item made at or before `at` (ms); undefined when there is none yet. */
function lastBefore<T>(sorted: readonly T[], time: (item: T) => string, at: number): T | undefined {
  let found: T | undefined
  for (const item of sorted) {
    if (Date.parse(time(item)) > at) break
    found = item
  }
  return found
}

/**
 * The car as status report number `index` (0-based, in time order) showed it: that report's fuel, odometer
 * and tires, the newest door report made by then, and the tire measurement that report repeated (so an old
 * reading is still marked old). The car's own warning flags and the oil countdown are STATES of the newest
 * data and are left out: the panel says so while looking back. `index` is clamped to the reports there are.
 */
export function carStateAt(
  index: number,
  status: readonly StatusPoint[] | undefined,
  doorPoints: readonly DoorPoint[] | undefined,
  tires: readonly TireReading[] | undefined,
  m?: Meanings,
): CarAt {
  const reports = byTime(status, (p) => p.created_at)
  if (reports.length === 0) return { car: carState(undefined, undefined, undefined, undefined), index: 0, total: 0, at: null }
  const i = Math.min(Math.max(Math.round(index), 0), reports.length - 1)
  const report = reports[i]
  const at = Date.parse(report.created_at)
  const door = lastBefore(byTime(doorPoints, (p) => p.created_at), (p) => p.created_at, at)
  // the measurement this report showed: the one whose run of snapshots contains the report
  const reading = (tires ?? []).find((t) => Date.parse(t.first_snapshot_at) <= at && at <= Date.parse(t.last_snapshot_at))
  const measured = reading?.time_known ? reading.reading_at : null
  const age = measured ? (at - Date.parse(measured)) / 60_000 : null
  const overview = {
    odometer_km: report.odometer_km ?? null,
    odometer_at: report.created_at,
    status: {
      at: report.created_at,
      fuel_level_pct: report.fuel_level_pct ?? null,
      range_km: report.range_km ?? null,
      tire_fl_kpa: report.tire_fl_kpa ?? null,
      tire_fr_kpa: report.tire_fr_kpa ?? null,
      tire_rl_kpa: report.tire_rl_kpa ?? null,
      tire_rr_kpa: report.tire_rr_kpa ?? null,
      tire_measured_at: measured,
      tire_age_minutes: age,
      tire_stale: reading && age !== null ? oldBy(reading, age) : null,
      engine_state: report.engine_state ?? null,
    },
  } as unknown as Overview
  return { car: carState(overview, door, undefined, undefined, {}, {}, m), index: i + 1, total: reports.length, at: report.created_at }
}

/**
 * Whether a measurement was already an old one at a report made `ageMinutes` after it. The data marks a
 * reading stale by its LAST snapshot; an earlier report of the same reading is old once it is six hours past
 * the measurement (the default `tire_stale_hours`) or is that last snapshot itself.
 */
function oldBy(reading: TireReading, ageMinutes: number): boolean {
  return reading.stale === true && ageMinutes >= Math.min(reading.last_age_minutes ?? Infinity, 360)
}

/** "report 37 of 212" */
export const reportText = (a: Pick<CarAt, 'index' | 'total'>): string => tr('report {n} of {total}', { n: fmtNum(a.index), total: fmtNum(a.total) })

export const SCRUB_NOTE = msg(
  "Looking back: each step is one status report. The car's own warning flags, the oil countdown and the alert markers are states of the newest data, so they are not shown here.",
)
