/**
 * What the native app's widgets, Siri and the watch know of a car (PLAN.md M90): a small summary per car, made when
 * the app has the car's data loaded and kept by the app where they can read it. They never run the engine. And the
 * reminders the device schedules from the forecasts: the events of the web's calendar file (`calendarEvents`), plus
 * one for data a month old. All words are the web's or in `i18n/pt/native.ts`.
 */
import type { Alert, Day, Forecast, Garage, TireForecast } from '@frontend/api/types'
import { alertDetail, alertTitle } from '@frontend/alerttext'
import { describe } from '@frontend/day'
import { calendarEvents, dateSpan } from '@frontend/forecast'
import { msg, tr, trn } from '@frontend/i18n'
import { addDays, fmtDate, fmtDateTime, fmtNum } from '@frontend/lib'
import { distanceLabel, distanceText, fmtDistance } from '@frontend/units'
import type { Api } from '../src/engine/api'
import type { Manifest } from '../src/engine/pack'
import { cardScreen, overviewScreen, type Car, type Notice } from './screens'
import { noteForm, type NoteForm } from './notes'

export interface CarSummary {
  car: Car
  /** when the newest figures are from: the day (`YYYY-MM-DD`) and in words */
  asOf: { day: string | null; text: string }
  /** said when the data is more than a week older than the day the summary was made */
  stale: string | null
  odometer: { value: string; unit: string } | null
  fuel: { pct: number | null; value: string; sub: string | null } | null
  oil: { value: string; unit: string; when: string | null } | null
  tires: { unit: string; wheels: { id: string; name: string; value: string; low: boolean }[] } | null
  alertsNew: number
  faults: number
  /** what needs a look, most important first */
  attention: Notice[]
  /** the new alerts, newest first (at most `WATCH_ALERTS`): the watch shows and acknowledges them */
  alerts: WatchAlert[]
  /** what the watch's forms offer for this car */
  form: Pick<NoteForm, 'currency' | 'kinds'>
  /** the newest drive or logged trip, in words */
  drive: { title: string; detail: string | null; when: string } | null
  /** for Siri: the car in one sentence, and its oil change in one */
  said: { status: string; oil: string }
}

export interface WatchAlert {
  id: number
  /** stable across packs: an acknowledgement made on the watch finds the alert again in a newer pack */
  key: string | null
  tone: 'bad' | 'warn' | 'info'
  title: string
  detail: string | null
  at: string
}

/** The watch shows the newest new alerts only: a few KB per car is the budget. */
export const WATCH_ALERTS = 20

const TONE: Record<string, WatchAlert['tone']> = { critical: 'bad', warning: 'warn', info: 'info' }

async function newAlerts(api: Api): Promise<WatchAlert[]> {
  const list = (await api.handle('GET', '/api/alerts?status=new')).body as Alert[]
  return [...list]
    .sort((a, b) => (b.occurred_at ?? '').localeCompare(a.occurred_at ?? '') || b.alert_id - a.alert_id)
    .slice(0, WATCH_ALERTS)
    .map((a) => ({
      id: a.alert_id, key: a.dedup_key ?? null, tone: TONE[a.severity] ?? 'info',
      title: alertTitle(a.title), detail: a.detail ? alertDetail(a.detail) : null, at: a.occurred_at ? fmtDateTime(a.occurred_at) : '',
    }))
}

/** The newest drive between two status reports, or logged trip, looking back over the last days with anything. */
async function newestDrive(api: Api): Promise<CarSummary['drive']> {
  let date: string | undefined
  for (let i = 0; i < 10; i++) {
    const d = (await api.handle('GET', `/api/day${date ? `?date=${date}` : ''}`)).body as Day
    const drive = [...d.entries].reverse().find((e) => e.kind === 'drive' || e.kind === 'obd_trip')
    if (drive && d.date) {
      const line = describe(drive)
      return { title: line.title, detail: line.detail ?? null, when: fmtDate(d.date) }
    }
    if (!d.previous) return null
    date = d.previous
  }
  return null
}

export async function carSummary(api: Api, manifest: Manifest): Promise<CarSummary> {
  const card = await cardScreen(api, manifest)
  const { currency, kinds } = await noteForm(api, manifest)
  const form = { currency, kinds }
  const g = (await api.handle('GET', '/api/garage')).body as Garage
  const name = card.car.short
  if (!g.has_data) {
    const day = g.last_trip_local?.slice(0, 10) ?? null
    const logs = card.figures[0]
    return {
      car: card.car, asOf: { day, text: day ? tr('as of {at}', { at: fmtDate(day) }) : tr('No data for this car yet.') }, stale: null,
      odometer: null, fuel: null, oil: null, tires: null, alertsNew: 0, faults: 0, attention: [], alerts: await newAlerts(api),
      drive: day ? await newestDrive(api) : null, form,
      said: {
        status: logs ? tr('{car}: {what}.', { car: name, what: `${logs.value}, ${logs.sub}` }) : tr('No data for this car yet.'),
        oil: tr('{car} does not report an oil countdown.', { car: name }),
      },
    }
  }
  const overview = await overviewScreen(api, manifest, { preset: 'all', from: null, to: null })
  const day = g.last_reading_at?.slice(0, 10) ?? null
  const when = dateSpan(g.oil_date_first, g.oil_date_last)
  const oil = g.oil_remaining_km == null ? null : { value: fmtDistance(g.oil_remaining_km, 0, false), unit: tr('{unit} left', { unit: distanceLabel() }), when }
  const facts = [
    g.odometer_km == null ? null : distanceText(g.odometer_km),
    g.fuel_level_pct == null ? null : tr('fuel {n} %', { n: fmtNum(g.fuel_level_pct) }),
    trn('{n} new alert', '{n} new alerts', g.alerts_new),
    g.active_faults ? trn('{n} fault listed', '{n} faults listed', g.active_faults) : tr('no faults listed'),
  ].filter(Boolean)
  return {
    car: card.car,
    asOf: { day, text: day ? tr('as of {at}', { at: fmtDate(day) }) : '' },
    stale: card.stale,
    odometer: card.odometer ? { value: card.odometer.value, unit: card.odometer.unit ?? '' } : null,
    fuel: g.fuel_level_pct == null ? null : {
      pct: g.fuel_level_pct, value: `${fmtNum(g.fuel_level_pct)} %`,
      sub: g.range_km == null ? null : tr('range ≈ {n} {unit}', { n: fmtDistance(g.range_km, 0, false), unit: distanceLabel() }),
    },
    oil,
    tires: overview.tires ? { unit: overview.tires.unit, wheels: overview.tires.wheels } : null,
    alertsNew: g.alerts_new,
    faults: g.active_faults,
    attention: card.notices.filter((n) => n.tone === 'bad' || n.tone === 'warn'),
    alerts: await newAlerts(api),
    drive: await newestDrive(api),
    form,
    said: {
      status: tr('{car}, {date}: {facts}.', { car: name, date: day ? fmtDate(day) : '—', facts: facts.join(', ') }),
      oil: oil
        ? when
          ? tr("{car}: {distance} left on the car's oil countdown; at the recent pace the change falls {when}.", { car: name, distance: distanceText(g.oil_remaining_km), when })
          : tr("{car}: {distance} left on the car's oil countdown.", { car: name, distance: distanceText(g.oil_remaining_km) })
        : tr('{car} does not report an oil countdown.', { car: name }),
    },
  }
}

export interface Reminder {
  /** stable per car and kind: scheduling again replaces it */
  id: string
  /** the local day it is for */
  day: string
  title: string
  body: string
}

/** A month after the newest data, with nothing newer loaded: a new export is probably there to make. */
export const STALE_AFTER = 30

export async function carReminders(api: Api, manifest: Manifest): Promise<Reminder[]> {
  const car = { id: manifest.model.id, name: manifest.model.name }
  const forecast = (await api.handle('GET', '/api/forecast')).body as Forecast
  const tires = (await api.handle('GET', '/api/status/tire-forecast')).body as TireForecast
  const out: Reminder[] = calendarEvents(car, forecast.has_data ? forecast : undefined, tires).map((e) => ({
    id: `${manifest.model.id}-${e.uid}`, day: e.date, title: e.summary, body: e.description,
  }))
  const newest = manifest.last_data_day
  if (newest) {
    out.push({
      id: `${manifest.model.id}-stale`, day: addDays(newest, STALE_AFTER),
      title: tr(STALE_TITLE, { car: manifest.model.name }),
      body: tr('The newest data of {car} is from {date}. When there is a new export, make a new data pack on the Mac and send it here.', { car: manifest.model.name, date: fmtDate(newest) }),
    })
  }
  return out
}

const STALE_TITLE = msg('{car}: no new data for a month')
