// Formatting helpers. Timestamps come from the API as ISO strings in UTC and render in
// the browser's local timezone.

import { locale, msg, tr, trn } from './i18n'
import { distanceText, fmtDistance } from './units'
import type { CarWarningFlag, LatestStatus, OilService, TireReading, WarningFlag, WarningFlagEpisode } from './api/types'

const num = (digits: number) =>
  new Intl.NumberFormat(locale(), { minimumFractionDigits: digits, maximumFractionDigits: digits })

// one set of formatters per language (M62), made when first needed
const made = new Map<string, Intl.NumberFormat[]>()
function formatsNow(): Intl.NumberFormat[] {
  const key = locale()
  if (!made.has(key)) made.set(key, [num(0), num(1), num(2)])
  return made.get(key)!
}

export function fmtNum(v: number | null | undefined, digits = 0, unit = ''): string {
  if (v === null || v === undefined || Number.isNaN(v)) return '—'
  return formatsNow()[digits].format(v) + (unit ? ` ${unit}` : '')
}

export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '—'
  return new Date(iso.length === 10 ? `${iso}T00:00:00` : iso).toLocaleDateString(locale(), {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  })
}

export function fmtTick(v: number): string {
  return new Date(v).toLocaleDateString(locale(), { day: '2-digit', month: 'short' })
}

export function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleString(locale(), {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function fmtDateTimeSec(iso: string | null | undefined): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleString(locale(), {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}

export function fmtAgo(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '—'
  const minutes = Math.floor((now - new Date(iso).getTime()) / 60000)
  if (minutes < 1) return tr('just now')
  if (minutes < 60) return tr('{n} min ago', { n: minutes })
  const hours = Math.round(minutes / 60)
  if (hours < 48) return tr('{n} h ago', { n: hours })
  return tr('{n} days ago', { n: Math.round(hours / 24) })
}

export const ts = (iso: string): number => new Date(iso).getTime()

/**
 * Pivot long (day, code, events) rows into one row per calendar day (gaps filled with
 * zeros) with a column per chosen code, so a category axis spaces bars evenly.
 */
export function pivotDaily(
  rows: { day: string; code: string; events: number }[],
  codes: string[],
): Record<string, number | string>[] {
  const byDay = new Map<string, Record<string, number>>()
  for (const r of rows) {
    if (!codes.includes(r.code)) continue
    const row = byDay.get(r.day) ?? {}
    row[r.code] = r.events
    byDay.set(r.day, row)
  }
  const days = [...byDay.keys()].sort()
  if (days.length === 0) return []
  const out: Record<string, number | string>[] = []
  const end = ts(`${days[days.length - 1]}T00:00:00Z`)
  for (let t = ts(`${days[0]}T00:00:00Z`); t <= end; t += 86_400_000) {
    const day = new Date(t).toISOString().slice(0, 10)
    out.push({ day, ...Object.fromEntries(codes.map((c) => [c, 0])), ...byDay.get(day) })
  }
  return out
}

/** The severity words a code or an alert carries, declared so they are translated where shown (`tr(severity)`). */
export const SEVERITY_WORDS = [msg('critical'), msg('warning'), msg('info'), msg('unknown')]
/** The states an alert is listed under. */
export const ALERT_TABS = [msg('new'), msg('acknowledged')]

export const SEVERITY_BADGE: Record<string, string> = {
  critical: 'critical',
  warning: 'warning',
  info: 'info',
  unknown: 'dim',
}

// Units of the freeze-frame signals in the snapshot CSV. They match the diagnostic tool's own
// printout of the same frames (e.g. Vehicle_Speed = VSS in km/h); signals not listed have no
// known unit and are shown raw.
const SIGNAL_UNITS: Record<string, string> = {
  Vehicle_Speed: 'km/h',
  Engine_RPM: 'rpm',
  Ambient_Air_Temperature: '°C',
  Engine_Coolant_Temperature: '°C',
  SOC_StateOfCharge: '%',
  Main_ECU_Voltage_Supply: 'V',
  ECU_Power_Voltage: 'V',
  Vehicle_Odometer_Information: 'km',
  IG_OnTimer: 'min',
  Global_Real_Time: 'min',
  Time_Since_Engine_Start: 's',
  Relative_Accelerator_Pedal_Position: '%',
}

export function signalLabel(signal: string): string {
  const text = signal.replaceAll('_', ' ')
  return text.length > 60 ? `${text.slice(0, 57)}…` : text
}

export function signalValue(signal: string, value: string | null | undefined): string {
  if (value === null || value === undefined) return '—'
  const unit = SIGNAL_UNITS[signal]
  return unit ? `${value}\u202f${unit}` : value
}

/** Charts skip their draw-in animation when the user asks for reduced motion. */
export const ANIMATE =
  typeof window === 'undefined' || !window.matchMedia('(prefers-reduced-motion: reduce)').matches

// ---- date range (calendar days in UTC, "YYYY-MM-DD") ----

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

/** The string if it is a real calendar day, otherwise undefined. */
export function parseDay(value: string | null | undefined): string | undefined {
  if (!value || !DAY_RE.test(value)) return undefined
  const d = new Date(`${value}T00:00:00Z`)
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value ? undefined : value
}

export type DayRange = { from?: string; to?: string }

/** Drops invalid days and swaps the bounds if they were given the wrong way round. */
export function sanitizeRange(from: string | null | undefined, to: string | null | undefined): DayRange {
  const a = parseDay(from)
  const b = parseDay(to)
  if (a && b && a > b) return { from: b, to: a }
  return { from: a, to: b }
}

/** Number of calendar days in the range, both ends included. */
export function daysInRange(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1
}

/** Keeps `from <= to` after the user edits one of the two bounds. */
export function editRange(range: DayRange, edited: 'from' | 'to', value: string): DayRange {
  const day = parseDay(value)
  const next = { ...range, [edited]: day }
  if (day && edited === 'from' && next.to && day > next.to) next.to = day
  if (day && edited === 'to' && next.from && day < next.from) next.from = day
  return next
}

// ---- quick ranges ----
// Presets count back from the most recent day with data, not from today: an export is a
// snapshot, so "last 30 days" counted from today would be empty a few weeks after the export.

export type PresetId = 'week' | 'fortnight' | '30d' | '60d' | '90d' | 'all'

export const PRESETS: { id: PresetId; label: string; days: number | null }[] = [
  { id: 'week', label: 'Last week', days: 7 },
  { id: 'fortnight', label: 'Last 2 weeks', days: 14 },
  { id: '30d', label: 'Last 30 days', days: 30 },
  { id: '60d', label: 'Last 60 days', days: 60 },
  { id: '90d', label: 'Last 90 days', days: 90 },
  { id: 'all', label: 'All time', days: null },
]

/** `day` shifted by `delta` calendar days (UTC, so daylight saving cannot interfere). */
export function addDays(day: string, delta: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + delta * 86_400_000).toISOString().slice(0, 10)
}

/**
 * The range a preset stands for: its last `days` days ending on the latest day with data,
 * never starting before the first day with data. "All time" has no bounds.
 */
export function resolvePreset(id: PresetId, first: string, last: string): DayRange {
  const days = PRESETS.find((p) => p.id === id)?.days
  if (!days) return {}
  const start = addDays(last, -(days - 1))
  return { from: start < first ? first : start, to: last }
}

/**
 * Which preset the current range is, if any. A range without bounds is "All time". Otherwise
 * the shortest preset that resolves to exactly these days wins (with very little data several
 * presets coincide); anything else is a custom range.
 */
export function matchPreset(range: DayRange, first?: string, last?: string): PresetId | undefined {
  if (!range.from && !range.to) return 'all'
  if (!first || !last) return undefined
  return PRESETS.find((p) => {
    if (p.id === 'all') return false
    const r = resolvePreset(p.id, first, last)
    return r.from === range.from && r.to === range.to
  })?.id
}

/** What to restore on load from the saved choice: only presets are rolling and worth keeping. */
export function restoreRange(saved: string | null, first?: string | null, last?: string | null): DayRange | undefined {
  const preset = PRESETS.find((p) => p.id === saved)
  if (!preset || preset.id === 'all' || !first || !last) return undefined
  return resolvePreset(preset.id, first, last)
}

// ---- diagnostic-tool reports ----

/**
 * The report to show: the one asked for in the address, else the newest (the list is newest
 * first). `notFound` is true when something was asked for that does not exist.
 */
export function pickReport<T extends { report_id: string }>(
  list: T[],
  requested: string | null | undefined,
): { report: T | undefined; notFound: boolean } {
  if (list.length === 0) return { report: undefined, notFound: false }
  const found = requested ? list.find((r) => r.report_id === requested) : undefined
  return { report: found ?? list[0], notFound: Boolean(requested) && !found }
}

/** "15 Oct 2026, 09:56 · 5,781 km · file name": how a report is named in lists. */
export function reportLabel(r: { taken_at?: string | null; odometer_km?: number | null; source_file: string }): string {
  const when = r.taken_at
    ? new Date(r.taken_at).toLocaleString(locale(), { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    : tr('unknown date')
  return `${when} · ${fmtDistance(r.odometer_km)} · ${r.source_file}`
}

/** A fault as written: Mazda's `U2701:89` (code and failure type), or an OBD-II code alone (an OBDLink report, M81). */
export const faultCode = (code: string, failureType?: string | null): string => (failureType ? `${code}:${failureType}` : code)

/** Shown as "due soon" at or below this many km left (the default of the oil_change_due alert rule). */
export const OIL_SOON_KM = 1000

/** Wording for the oil-change tile. The number is the car's own, not a calculation. */
export function oilTile(o: OilService | undefined): { value: string; sub: string; soon: boolean } | null {
  if (!o?.has_data || o.remaining_km === null || o.remaining_km === undefined) return null
  const parts = [`${tr('reported {date}', { date: fmtDate(o.read_at) })}${o.odometer_km != null ? ` ${tr('at {distance}', { distance: distanceText(o.odometer_km) })}` : ''}`]
  if (o.km_since_reading != null && o.km_since_reading >= 50) parts.push(tr('{distance} driven since', { distance: distanceText(o.km_since_reading) }))
  parts.push(tr('the car counts in steps of 1,000 km or more'))
  return { value: fmtDistance(o.remaining_km, 0, false), sub: parts.join(' · '), soon: o.remaining_km <= OIL_SOON_KM }
}

/** One line for the Overview alert strip about the flags that are on now; null when all clear. */
export function carWarningHeadline(flags: readonly CarWarningFlag[] | undefined): string | null {
  const on = (flags ?? []).filter((f) => f.is_on)
  if (on.length === 0) return null
  if (on.length === 1) return tr('The car reports a warning: {label}', { label: tr(on[0].label) })
  return tr('The car reports {n} warnings: {labels}', { n: on.length, labels: on.map((f) => tr(f.label)).join('; ') })
}

/** "8 min", "3 h 05 min", "2.6 days": how old something is. */
export function fmtAge(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined || Number.isNaN(minutes)) return tr('unknown')
  if (Math.abs(minutes) < 1) return tr('under a minute')
  const total = Math.round(Math.abs(minutes)) // whole minutes first, so 59.6 becomes "1 h 00 min", not "60 min"
  if (total < 60) return `${total} min`
  if (total < 48 * 60) return `${Math.floor(total / 60)} h ${String(total % 60).padStart(2, '0')} min`
  return tr('{n} days', { n: (total / 1440).toFixed(1) })
}

/** What the tire panel says about the measurement behind the pressures it shows. */
export function tireMeasuredNote(s: LatestStatus | undefined): { text: string; stale: boolean } | null {
  if (!s || s.tire_fl_kpa == null) return null
  if (!s.tire_measured_at) return { text: tr('measurement time unknown'), stale: false }
  const text = tr('measured {at}, {age} before this snapshot', { at: fmtDateTime(s.tire_measured_at), age: fmtAge(s.tire_age_minutes) })
  return { text, stale: s.tire_stale === true }
}

/** Summary line under the tire chart. */
export function tireReadingsNote(readings: readonly TireReading[] | undefined): string | null {
  if (!readings?.length) return null
  const stale = readings.filter((r) => r.stale).length
  const unknown = readings.filter((r) => !r.time_known).length
  const parts = [
    trn('{n} measurement, each at the time the car took it', '{n} measurements, each at the time the car took it', readings.length),
  ]
  if (stale) parts.push(tr("{n} still shown by the car long after (stale, see tire_stale_hours in the model's settings.yaml)", { n: stale }))
  if (unknown) parts.push(tr('{n} without a valid measurement time (placed at the snapshot time)', { n: unknown }))
  return parts.join('; ')
}

/** What to call a warning-lamp flag: your description, or where it sits (the car's names are bit numbers). */
export function lampLabel(f: Pick<WarningFlag, 'title' | 'area' | 'bit'>): string {
  return f.title ?? (f.area === 'powertrain' ? tr('Power train flag {bit}', { bit: f.bit }) : tr('Body flag {bit}', { bit: f.bit }))
}

/** Bars of a flag's timeline as percentages of the data span; a bar is never thinner than `minWidth` %. */
export function lampBars(
  episodes: readonly Pick<WarningFlagEpisode, 'started_at' | 'last_on_at'>[],
  from: string | null | undefined,
  to: string | null | undefined,
  minWidth = 0.7,
): { left: number; width: number }[] {
  if (!from || !to) return []
  const a = Date.parse(from)
  const span = Date.parse(to) - a
  if (!(span > 0)) return []
  return episodes.map((e) => {
    const left = ((Date.parse(e.started_at) - a) / span) * 100
    const width = ((Date.parse(e.last_on_at) - Date.parse(e.started_at)) / span) * 100
    return { left: Math.min(Math.max(left, 0), 100 - minWidth), width: Math.max(width, minWidth) }
  })
}

/** "69% of the readings with it on, 58% with it off" for a hint. */
export function fmtShares(on: number | null | undefined, off: number | null | undefined): string {
  const pct = (v: number | null | undefined) => `${Math.round((v ?? 0) * 100)}%`
  return tr('near in {on} of the readings with the flag on, {off} with it off', { on: pct(on), off: pct(off) })
}

// ---- car models ----

/** The pages of the dashboard, by the ids a model's `pages` list can hide. */
export const PAGE_PATHS: Record<string, string> = {
  overview: '/',
  trends: '/trends',
  alerts: '/alerts',
  warnings: '/warnings',
  faults: '/faults',
  status: '/status',
  diagnostics: '/diagnostics',
}

/** Is this address one of the pages the model hides? */
export function isPageHidden(path: string, hidden: readonly string[] | undefined): boolean {
  return (hidden ?? []).some((id) => PAGE_PATHS[id] === path)
}

/** The pages a car known only from its trip logs has something on (M75); the phone's More and Data screens too. */
export const LOGS_ONLY_PATHS = ['/trips', '/day', '/health', '/garage', '/import', '/more', '/data']

/** A car whose database holds trip logs (M74) and no status report of Mazda's yet (M75). */
export function isLogsOnly(m: { has_data: boolean; first_day?: string | null; trip_logs?: boolean } | undefined): boolean {
  return !!m && m.has_data && !m.first_day && !!m.trip_logs
}

/**
 * Is this page off for this car: hidden by its model.yaml, or one a car known only from its logs has nothing on?
 * Such a car has Diagnostics once a diagnostic report of it is loaded (`reports`, M83).
 */
export function isPageOff(path: string, hidden: readonly string[] | undefined, logsOnly: boolean, reports = false): boolean {
  if (logsOnly && reports && path === '/diagnostics') return isPageHidden(path, hidden)
  return logsOnly ? !LOGS_ONLY_PATHS.includes(path) : isPageHidden(path, hidden)
}

/** Where a page that is off sends you: the overview, or Trips for a car known only from its logs. */
export function homePath(logsOnly: boolean): string {
  return logsOnly ? '/trips' : '/'
}

/** "Mazda CX-5" -> "CX-5": the brand is shown short next to the logo. */
export function shortModelName(name: string): string {
  return name.replace(/^Mazda\s+/i, '').trim() || name
}

type ModelLike = { id: string }

/** The model the address asks for (none = the default one, the server's choice); `notFound` when it names an unknown one. */
export function pickModel<T extends ModelLike & { default: boolean }>(
  models: readonly T[] | undefined,
  requested: string | null | undefined,
): { model: T | undefined; notFound: boolean } {
  if (!models?.length) return { model: undefined, notFound: false }
  if (!requested) return { model: models.find((m) => m.default) ?? models[0], notFound: false }
  const found = models.find((m) => m.id === requested)
  return { model: found, notFound: !found }
}

/**
 * The model to bring back from the saved choice: only when the address names none, the saved one
 * still exists and it is not simply the default (which the address already stands for).
 */
export function restoreModel<T extends ModelLike & { default: boolean }>(
  saved: string | null,
  models: readonly T[] | undefined,
  requested: string | null | undefined,
): string | undefined {
  if (requested || !saved) return undefined
  const found = models?.find((m) => m.id === saved)
  return found && !found.default ? found.id : undefined
}

type Span = { first?: string | null; last?: string | null }

/**
 * The period to show after switching models. A preset ("Last 30 days") means the same thing in the
 * new model, counted from its newest day; typed dates are kept as far as the new model has data, and
 * a range wholly outside it falls back to all time (an empty page would be a puzzle).
 */
export function rangeForModel(range: DayRange, from: Span, to: Span): DayRange {
  if (!range.from && !range.to) return {}
  if (!to.first || !to.last) return {}
  const preset = matchPreset(range, from.first ?? undefined, from.last ?? undefined)
  if (preset && preset !== 'all') return resolvePreset(preset, to.first, to.last)
  const start = range.from && range.from > to.first ? range.from : to.first
  const end = range.to && range.to < to.last ? range.to : to.last
  return start > end ? {} : { from: start, to: end }
}

/** "a", "a and b", "a, b and c", in the reader's language. */
export function andList(items: readonly string[]): string {
  if (items.length <= 1) return items.join('')
  return tr('{list} and {last}', { list: items.slice(0, -1).join(', '), last: items[items.length - 1] })
}
