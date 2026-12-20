/**
 * What the native app's screens show, composed here so that nothing is decided or worded in Swift (PLAN.md M87): the
 * same answers, sentences and rules as the web pages (`frontend/src/pages/Overview.tsx`, `Garage.tsx`). Every text
 * is ready to show, in the reader's language and units; numbers are only for drawing. The Swift side of these
 * types is `ios/MazdaDash/Model/Screens.swift`: change both together (the app's tests decode every screen).
 */
import type {
  Alert, CarWarnings, DoorPoint, FrameVoltage, StatusPoint, TireReading, DiagReportInfo, DtcFrequency, Forecast, FuelMonth, Garage, MonthForecast, OdometerDay, OilService, Overview,
  Refuels, SignalValues, TireForecast,
} from '@frontend/api/types'
import {
  LOWEST_SPREAD_KPA, SCRUB_NOTE, alertCounts, alertsText, carHeadline, carNotes, carState, carStateAt, listedParts, reportText, stateBadge,
  type CarState, type PartGroup, type PartId, type PartState,
} from '@frontend/car'
import { profile, type Profile } from '@frontend/car3d/profile'
import { bodyOfModel } from '@frontend/car3d/shapes/common'
import { aheadBasis, monthAhead, monthBasis, oilAhead, oilWhen, yearAhead } from '@frontend/forecast'
import { FUEL_CAUTION, LOGS_ONLY_CARD, alertsLabel, costBlock, faultsLabel, fuelBlock, oilLine, staleNote, tripsBlock } from '@frontend/garage'
import { getLang, msg, setLang, t, tr, trn } from '@frontend/i18n'
import {
  PRESETS, carWarningHeadline, daysInRange, fmtAgo, fmtDate, fmtDateTime, fmtNum, matchPreset, oilTile, resolvePreset,
  shortModelName, tireMeasuredNote, type PresetId,
} from '@frontend/lib'
import { FROM_TRIP_LOGS, TRIP_LOG_SOURCE, fedByTripLogs } from '@frontend/obd'
import { lastFillUp } from '@frontend/refuels'
import { alarmText, meanings } from '@frontend/signals'
import { forecastLines, notesByPart } from '@frontend/tires'
import { engineNote } from '@frontend/voltage'
import { unconfirmedLabel, unconfirmedLine } from '@frontend/unconfirmed'
import {
  consumptionLabel, distanceLabel, distanceText, fmtConsumption, fmtDistance, fmtPressure, parseUnits, per100Label, pressureLabel, setUnits,
  toConsumption, toDistance, toPer100,
} from '@frontend/units'
import type { Api } from '../src/engine/api'
import type { Manifest } from '../src/engine/pack'

/** `bad` and `warn` ask for attention, `ok` is all clear, `info` and `neutral` are neither. */
export type Tone = 'bad' | 'warn' | 'ok' | 'info' | 'neutral'

export interface Reader {
  lang: string
  units: unknown
}
/** A preset, or (with none) the days given. */
export interface Period {
  preset: PresetId | null
  from: string | null
  to: string | null
}

export interface Car {
  id: string
  name: string
  short: string
  /** the outline to draw; the nose is at the left */
  profile: Profile
  /** a tag such as "from trip logs", or null */
  tag: string | null
}
export interface Notice { id: string; tone: Tone; title: string; detail: string | null }
export interface Figure {
  id: string
  label: string
  value: string
  unit: string | null
  sub: string | null
  alert: boolean
  /** 0 to 1, for a gauge */
  fraction: number | null
}
export interface Wheel { id: 'fl' | 'fr' | 'rl' | 'rr'; name: string; value: string; low: boolean }
export interface Point { t: number; v: number | null }
export interface Chart { title: string; hint: string; unit: string; points: Point[] }

export interface PeriodShown {
  choices: { id: PresetId; label: string }[]
  preset: PresetId | null
  label: string
  days: string
  from: string | null
  to: string | null
  first: string | null
  last: string | null
  /** said when the period holds no data */
  empty: string | null
}

export interface OverviewScreen {
  car: Car
  subtitle: string
  source: string | null
  period: PeriodShown | null
  odometer: Figure | null
  notices: Notice[]
  figures: Figure[]
  tires: { title: string; unit: string; wheels: Wheel[]; note: string | null; stale: boolean } | null
  ahead: { title: string; lines: string[]; notes: string[] } | null
  /** for the badge of the Alerts tab */
  alertsNew: number
  charts: { distance: Chart | null; economy: Chart | null }
}

export interface CardScreen {
  car: Car
  /** null: the car has no data */
  notices: Notice[]
  stale: string | null
  odometer: Figure | null
  figures: Figure[]
  note: string | null
}

const figure = (id: string, label: string, value: string, more: Partial<Figure> = {}): Figure => ({
  id, label, value, unit: null, sub: null, alert: false, fraction: null, ...more,
})

export function setReader(reader: Reader): void {
  setLang(reader.lang === 'pt' ? 'pt' : 'en')
  setUnits(parseUnits(reader.units))
}

function carOf(manifest: Manifest): Car {
  const m = manifest.model
  return {
    id: m.id,
    name: m.name,
    short: shortModelName(m.name),
    profile: profile(bodyOfModel(m.body as Parameters<typeof bodyOfModel>[0])),
    tag: fedByTripLogs(m) ? tr(FROM_TRIP_LOGS) : null,
  }
}

const time = (iso: string): number => Date.parse(iso)

async function read<T>(api: Api, path: string, query: Record<string, string | undefined> = {}): Promise<T> {
  const q = Object.entries(query).filter((e): e is [string, string] => !!e[1]).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')
  const { status, body } = await api.handle('GET', `/api/${path}${q ? `?${q}` : ''}`)
  if (status !== 200) throw new Error(`${path}: ${JSON.stringify((body as { detail?: unknown })?.detail ?? status)}`)
  return body as T
}

function periodShown(asked: Period, span: { first_day?: string | null; last_day?: string | null }, hasData: boolean, range: { from?: string; to?: string }): PeriodShown {
  const first = span.first_day ?? null
  const last = span.last_day ?? null
  const from = range.from ?? first
  const to = range.to ?? last
  const preset = matchPreset(range, first ?? undefined, last ?? undefined) ?? null
  return {
    choices: PRESETS.map((p) => ({ id: p.id, label: t(`range.${p.id}`) })),
    // the preset the reader chose wins when two of them cover the same days
    preset: asked.preset ?? preset,
    label: asked.preset ? t(`range.${asked.preset}`) : preset ? t(`range.${preset}`) : tr('Custom range'),
    days: from && to ? `${fmtDate(from)} – ${fmtDate(to)} · ${trn('{n} day', '{n} days', daysInRange(from, to) ?? 0)}` : tr('no data yet'),
    from, to, first, last,
    empty: hasData ? null : tr('No data in this period. The data covers {from} – {to}.', { from: fmtDate(first), to: fmtDate(last) }),
  }
}

/** The Overview of the loaded car. A car known only from its trip logs has its card instead (M75). */
export async function overviewScreen(api: Api, manifest: Manifest, asked: Period): Promise<OverviewScreen> {
  const car = carOf(manifest)
  if (!manifest.first_data_day) {
    const card = await cardScreen(api, manifest)
    return {
      car, subtitle: card.note ?? tr('No data for this car yet.'), source: null, period: null, odometer: null, notices: [], figures: card.figures,
      tires: null, ahead: null, charts: { distance: null, economy: null }, alertsNew: 0,
    }
  }
  const span = await read<{ first_day?: string | null; last_day?: string | null }>(api, 'span')
  const range = asked.preset
    ? span.first_day && span.last_day ? resolvePreset(asked.preset, span.first_day, span.last_day) : {}
    : { from: asked.from ?? undefined, to: asked.to ?? undefined }

  const o = await read<Overview>(api, 'overview', range)
  const faults = await read<DtcFrequency[]>(api, 'dtcs/frequency', range)
  const documented = meanings(await read<SignalValues>(api, 'signals/values'))
  const reports = await read<DiagReportInfo[]>(api, 'diag/reports')
  const warnings = await read<CarWarnings>(api, 'status/car-warnings')
  const oil = oilTile(await read<OilService>(api, 'maintenance/oil'))
  const filled = lastFillUp(await read<Refuels>(api, 'fuel/refuels', range))
  const odometer = await read<OdometerDay[]>(api, 'odometer/daily', range)
  const months = await read<FuelMonth[]>(api, 'fuel/monthly', range)
  const fromLogs = fedByTripLogs(manifest.model)

  return {
    car,
    subtitle: fromLogs
      ? tr('Data from {from} to {to} · last drive logged {ago}', { from: fmtDate(o.data_from), to: fmtDate(o.data_to), ago: fmtAgo(o.data_to) })
      : tr('Data from {from} to {to} · last reading {ago} · {n} warning events in this period', {
          from: fmtDate(o.data_from), to: fmtDate(o.data_to), ago: fmtAgo(o.data_to), n: fmtNum(o.warnings_in_range),
        }),
    source: fromLogs ? tr(TRIP_LOG_SOURCE) : null,
    period: periodShown(asked, span, o.has_data_in_range, range),
    odometer: figure('odometer', tr('Odometer'), fmtDistance(o.odometer_km, 0, false), {
      unit: distanceLabel(),
      sub: o.odometer_at ? tr('as of {when}', { when: fmtDateTime(o.odometer_at) }) : tr('no reading in this period'),
    }),
    notices: overviewNotices(o, {
      // a car fed by its trip logs has a fault read-out only once it has an OBDLink report (M81)
      readOut: !fromLogs || reports.some((r) => r.obdlink),
      notConfirmed: unconfirmedLine(faults),
      carWarning: carWarningHeadline(warnings.flags),
      alarm: o.last_alarm ? alarmText(documented, o.last_alarm.burglar_status, o.last_alarm.alarm_reason) : null,
    }),
    figures: overviewFigures(o, oil, filled),
    tires: tiresOf(o),
    ahead: await aheadOf(api),
    alertsNew: o.alerts_new,
    charts: {
      distance: odometer.length > 1
        ? {
            title: tr('Distance'), hint: tr('odometer, daily maximum'), unit: distanceLabel(),
            points: odometer.map((d) => ({ t: time(`${d.day}T00:00:00Z`), v: toDistance(d.odometer_km) })),
          }
        : null,
      economy: months.some((m) => m.l_per_100km != null)
        ? {
            title: tr('Fuel economy by month'), hint: tr("{unit}, from the car's trip counters", { unit: consumptionLabel() }), unit: consumptionLabel(),
            points: months.map((m) => ({ t: time(`${m.month}-01T00:00:00Z`), v: toConsumption(m.l_per_100km) })),
          }
        : null,
    },
  }
}

function overviewNotices(o: Overview, more: { readOut: boolean; notConfirmed: string | null; carWarning: string | null; alarm: string | null }): Notice[] {
  const out: Notice[] = []
  if (more.carWarning) out.push({ id: 'car-warning', tone: 'bad', title: more.carWarning, detail: null })
  if (o.active_faults > 0) {
    out.push({ id: 'faults', tone: 'bad', title: trn('{n} fault still listed in the latest read-out', '{n} faults still listed in the latest read-out', o.active_faults), detail: null })
  }
  if (o.unconfirmed_faults > 0 && more.notConfirmed) out.push({ id: 'unconfirmed', tone: 'info', title: more.notConfirmed, detail: null })
  if (o.alerts_new > 0) out.push({ id: 'alerts', tone: 'warn', title: trn('{n} new alert', '{n} new alerts', o.alerts_new), detail: null })
  if (o.last_alarm) out.push({ id: 'alarm', tone: 'warn', title: tr('Burglar alarm event'), detail: `${more.alarm} · ${fmtDateTime(o.last_alarm.created_at)}` })
  if (o.active_faults === 0 && o.unconfirmed_faults === 0 && more.readOut) {
    out.push({ id: 'no-faults', tone: 'ok', title: tr('No active faults in the latest read-out'), detail: null })
  }
  return out
}

function overviewFigures(o: Overview, oil: ReturnType<typeof oilTile>, filled: string | null | undefined): Figure[] {
  const cost = o.cost_per_100km_in_range != null && o.currency
    ? tr('about {cost} {currency} per {distance} (estimate)', { cost: fmtNum(toPer100(o.cost_per_100km_in_range), 2), currency: o.currency, distance: per100Label() })
    : null
  const level = o.status.fuel_level_pct
  const range = o.status.range_km != null ? tr('range ≈ {distance}', { distance: `${fmtDistance(o.status.range_km, 0, false)} ${distanceLabel()}` }) : null
  const join = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(' · ') || null
  const out = [
    figure('fuel', tr('Fuel level'), fmtNum(level), { unit: '%', sub: join(range, filled), alert: (level ?? 100) < 15, fraction: level == null ? null : Math.min(1, Math.max(0, level / 100)) }),
    figure('distance', tr('Distance driven'), fmtDistance(o.km_in_range, 0, false), { unit: distanceLabel(), sub: `${fmtDate(o.range_from)} – ${fmtDate(o.range_to)}` }),
    figure('economy', tr('Fuel economy'), fmtConsumption(o.l_per_100km_in_range, 1), {
      unit: consumptionLabel(), sub: join(tr('in this period · lifetime {value}', { value: fmtConsumption(o.lifetime_l_per_100km, 1) }), cost),
    }),
  ]
  if (oil) out.push(figure('oil', tr('Next oil change'), oil.value, { unit: tr('{unit} left', { unit: distanceLabel() }), sub: oil.sub, alert: oil.soon }))
  return out
}

function tiresOf(o: Overview): OverviewScreen['tires'] {
  const s = o.status
  const kpa = { fl: s.tire_fl_kpa, fr: s.tire_fr_kpa, rl: s.tire_rl_kpa, rr: s.tire_rr_kpa }
  const known = Object.values(kpa).filter((v): v is number => v != null)
  if (known.length === 0) return null
  const lowest = Math.min(...known)
  const marked = Math.max(...known) - lowest >= LOWEST_SPREAD_KPA
  const names = { fl: tr('Front left'), fr: tr('Front right'), rl: tr('Rear left'), rr: tr('Rear right') }
  const note = tireMeasuredNote(s)
  return {
    title: tr('Tire pressure'),
    unit: pressureLabel(),
    wheels: (['fl', 'fr', 'rl', 'rr'] as const).map((id) => ({ id, name: names[id], value: fmtPressure(kpa[id], false), low: marked && kpa[id] === lowest })),
    note: note ? `${note.text}${note.stale ? ` · ${tr('old: the car had not measured since')}` : ''}` : null,
    stale: note?.stale ?? false,
  }
}

async function aheadOf(api: Api): Promise<OverviewScreen['ahead']> {
  const forecast = await read<Forecast>(api, 'forecast')
  if (!forecast.has_data) return null
  const month = await read<MonthForecast>(api, 'forecast/month')
  const tires = await read<TireForecast>(api, 'status/tire-forecast')
  const given = (lines: (string | null)[]) => lines.filter((l): l is string => !!l)
  const lines = given([monthAhead(month), oilAhead(forecast), yearAhead(forecast), ...forecastLines(tires)])
  if (lines.length === 0) return null
  return { title: tr('Looking ahead'), lines, notes: given([monthBasis(month), aheadBasis(forecast)]) }
}

/** The loaded car's card on All cars. */
export async function cardScreen(api: Api, manifest: Manifest): Promise<CardScreen> {
  const g = await read<Garage>(api, 'garage')
  const car = carOf(manifest)
  const trips = tripsBlock(g)
  const logs = trips ? figure('trips', tr('Trip logs'), trips.value, { sub: trips.sub }) : null
  if (!g.has_data) {
    return { car, notices: [], stale: null, odometer: null, figures: logs ? [logs] : [], note: logs ? tr(LOGS_ONLY_CARD) : tr('No data for this car yet.') }
  }
  const fuel = fuelBlock(g)
  const cost = costBlock(g)
  const level = g.fuel_level_pct
  const notices: Notice[] = g.car_warnings_on.map((label) => ({ id: `car-${label}`, tone: 'bad' as Tone, title: tr('car warning: {label}', { label: tr(label) }), detail: null }))
  notices.push({ id: 'faults', tone: g.active_faults > 0 ? 'bad' : 'ok', title: faultsLabel(g.active_faults), detail: null })
  if (g.unconfirmed_faults > 0) notices.push({ id: 'unconfirmed', tone: 'info', title: unconfirmedLabel(g.unconfirmed_faults), detail: null })
  notices.push({ id: 'alerts', tone: g.alerts_new > 0 ? 'warn' : 'ok', title: alertsLabel(g.alerts_new), detail: null })
  const figures = [
    figure('fuel', tr('Fuel level'), fmtNum(level), {
      unit: '%', fraction: level == null ? null : Math.min(1, Math.max(0, level / 100)), alert: (level ?? 100) < 15,
      sub: g.range_km != null ? tr('range ≈ {n} {unit}', { n: fmtDistance(g.range_km, 0, false), unit: distanceLabel() }) : null,
    }),
    figure('distance', tr('Last 30 days'), fmtDistance(g.km_last_30_days, 0, false), {
      unit: distanceLabel(), sub: g.from_day && g.to_day ? `${fmtDate(g.from_day)} – ${fmtDate(g.to_day)}` : null,
    }),
    fuel && figure('fuel-used', tr('Fuel used, last 30 days'), fuel.value, { sub: fuel.sub }),
    cost && figure('cost', tr('Fuel cost, last 30 days'), cost.value, { sub: cost.sub }),
    figure('oil', tr('Next oil change'), oilLine(g), { sub: oilWhen(g) ?? (g.oil_read_at ? tr('as reported {date}', { date: fmtDate(g.oil_read_at) }) : null) }),
    logs,
  ].filter((f): f is Figure => !!f)
  return {
    car,
    notices,
    stale: staleNote(g.last_reading_at),
    odometer: figure('odometer', tr('Odometer'), fmtDistance(g.odometer_km, 0, false), {
      unit: distanceLabel(), sub: g.odometer_at ? tr('as of {at}', { at: fmtDate(g.odometer_at) }) : null,
    }),
    figures,
    note: null,
  }
}

/** What stands under the title of All cars. */
export const garageNote = (): string => tr(FUEL_CAUTION)

/** What a car was before its pack was replaced, to tell what the new pack brought. */
export interface Before { last_reading_at: string | null; odometer_km: number | null; alerts_new: number; active_faults: number; trips: number }

export async function beforeOf(api: Api): Promise<Before> {
  const g = await read<Garage>(api, 'garage')
  return {
    last_reading_at: g.last_reading_at ?? null, odometer_km: g.odometer_km ?? null, alerts_new: g.alerts_new, active_faults: g.active_faults, trips: g.trips ?? 0,
  }
}

/** One fact per line about the pack just loaded, against the same car's earlier one (none: its first). */
export async function importedLines(api: Api, before: Before | null): Promise<string[]> {
  const card = await read<Garage>(api, 'garage')
  if (!card.has_data) {
    // only trip logs: nothing was read about faults or alerts, so nothing is said about them
    const trips = tripsBlock(card)
    return [trips ? `${trips.value}: ${trips.sub}.` : tr('No data for this car yet.')]
  }
  const now = await beforeOf(api)
  const day = (iso: string | null) => iso?.slice(0, 10) ?? null
  const out: string[] = []
  if (now.last_reading_at && day(now.last_reading_at) !== day(before?.last_reading_at ?? null)) {
    out.push(
      before?.last_reading_at
        ? tr('The data now reaches {to} (it reached {from}).', { to: fmtDate(now.last_reading_at), from: fmtDate(before.last_reading_at) })
        : tr('The data runs to {to}.', { to: fmtDate(now.last_reading_at) }),
    )
  }
  const km = before?.odometer_km != null && now.odometer_km != null ? now.odometer_km - before.odometer_km : 0
  if (km >= 1) out.push(tr('{distance} driven since the load before.', { distance: distanceText(km) }))
  if (before && now.trips > before.trips) out.push(trn('{n} logged drive more.', '{n} logged drives more.', now.trips - before.trips))
  if (!before || now.active_faults !== before.active_faults) out.push(`${sentence(faultsLabel(now.active_faults))}.`)
  if (!before || now.alerts_new !== before.alerts_new) out.push(`${sentence(alertsLabel(now.alerts_new))}.`)
  return out.length ? out : [tr('The same figures as before.')]
}

const sentence = (text: string): string => `${text.charAt(0).toLocaleUpperCase(getLang())}${text.slice(1)}`

// ---------------------------------------------------------------- the car, part by part (M88)

export interface PartShown {
  id: PartId
  name: string
  value: string
  state: PartState
  badge: { tone: Tone; text: string } | null
  alerts: string | null
  notes: string[]
}
export interface CarScreen {
  car: Car
  headline: string
  /** when the figures are from, or which report is shown while looking back */
  asOf: string | null
  groups: { title: string; parts: PartShown[] }[]
  notes: string[]
  /** the status reports of the period: how many, and the one shown (from 0) */
  reports: { total: number; index: number; text: string; looking: string | null }
}

const GROUPS: { group: PartGroup; title: string }[] = [
  { group: 'wheels', title: msg('Wheels') },
  { group: 'doors', title: msg('Doors, trunk and hood') },
  { group: 'other', title: msg('Fuel, engine and dashboard') },
]

function groupsOf(car: CarState): CarScreen['groups'] {
  return GROUPS.map(({ group, title }) => ({
    title: tr(title),
    parts: listedParts(car, group).map((p) => {
      const badge = stateBadge(p)
      return {
        id: p.id, name: p.name, value: p.value, state: p.state, notes: p.notes,
        badge: badge ? { tone: badge.kind === 'critical' ? ('bad' as Tone) : ('warn' as Tone), text: badge.text } : null,
        alerts: p.alerts ? alertsText(p.alerts) : null,
      }
    }),
  })).filter((g) => g.parts.length > 0)
}

/** The car as its newest reports say, or as status report `index` of the period showed it (as `CarPanel.tsx`). */
export async function carScreen(api: Api, manifest: Manifest, asked: Period & { index: number | null }): Promise<CarScreen> {
  const car = carOf(manifest)
  const none = { total: 0, index: 0, text: '', looking: null }
  if (!manifest.first_data_day) return { car, headline: tr(LOGS_ONLY_CARD), asOf: null, groups: [], notes: [], reports: none }
  const span = await read<{ first_day?: string | null; last_day?: string | null }>(api, 'span')
  const range = asked.preset
    ? span.first_day && span.last_day ? resolvePreset(asked.preset, span.first_day, span.last_day) : {}
    : { from: asked.from ?? undefined, to: asked.to ?? undefined }
  const documented = meanings(await read<SignalValues>(api, 'signals/values'))
  const reports = await read<StatusPoint[]>(api, 'status/timeline', range)
  const total = reports.length
  if (asked.index !== null && asked.index < total - 1) {
    const doors = await read<DoorPoint[]>(api, 'doors/timeline', { ...range, limit: '5000' })
    const tires = await read<TireReading[]>(api, 'status/tires', range)
    const back = carStateAt(asked.index, reports, doors, tires, documented)
    return {
      car, headline: carHeadline(back.car), asOf: fmtDateTime(back.at), groups: groupsOf(back.car), notes: carNotes(documented).map((n) => tr(n)),
      reports: { total, index: back.index - 1, text: reportText(back), looking: tr(SCRUB_NOTE) },
    }
  }
  const o = await read<Overview>(api, 'overview', range)
  const doors = await read<DoorPoint[]>(api, 'doors/timeline', { ...range, limit: '1' })
  const oil = await read<OilService>(api, 'maintenance/oil')
  const warnings = await read<CarWarnings>(api, 'status/car-warnings')
  const battery = engineNote(await read<FrameVoltage>(api, 'dtcs/frame-voltage'))
  const notes = { ...notesByPart(await read<TireForecast>(api, 'status/tire-forecast')), ...(battery ? { engine: battery } : {}) }
  const open = alertCounts(await read<Alert[]>(api, 'alerts', { status: 'new' }))
  const state = carState(o, doors[0], oil, warnings, notes, open, documented)
  return {
    car,
    headline: carHeadline(state),
    asOf: state.asOf ? tr('as of {at}', { at: fmtDateTime(state.asOf) }) : null,
    groups: groupsOf(state),
    notes: carNotes(documented).map((n) => tr(n)),
    reports: { total, index: Math.max(0, total - 1), text: tr('the newest report'), looking: null },
  }
}
