/**
 * Fill-ups and service notes written on the iPhone, iPad or watch (PLAN.md M92): what the forms offer, what is
 * wrong with an entry, and the list of entries in words, with whether the loaded car's pack already holds each
 * one (then it is on the Mac). The entries themselves are kept by the app; the Mac takes them in with
 * `make import-notes` (backend/src/mazda_dash/notes.py, which checks them again).
 */
import type { Garage } from '@frontend/api/types'
import { msg, tr } from '@frontend/i18n'
import { fmtDate, fmtNum } from '@frontend/lib'
import { kindLabel, problems as serviceProblems } from '@frontend/service'
import { distanceLabel, distanceText, toDistance } from '@frontend/units'
import type { Api } from '../src/engine/api'
import { Con, type RawDb } from '../src/engine/db'
import type { Manifest } from '../src/engine/pack'

/** One entry as the app keeps it and the notes file carries it (format 1). */
export interface Note {
  id: string
  car: string
  kind: 'fill_up' | 'service'
  /** the day, YYYY-MM-DD */
  date: string
  paid?: number | null
  litres?: number | null
  currency?: string | null
  service_kind?: string | null
  note?: string | null
  odometer_km?: number | null
  made_on: string
  made_at: string
}

/** The service kinds, as the Mac's service log takes them (`SERVICE_KINDS`). */
export const SERVICE_KINDS = ['oil_change', 'tires', 'service', 'software', 'repair', 'other'] as const

export interface NoteForm {
  car: { id: string; name: string }
  /** the car's fuel currency on the Mac; without one a fill-up will be refused there */
  currency: string | null
  currencyNote: string | null
  kinds: { id: string; label: string }[]
  /** the newest odometer, in the reader's unit, to start the field with */
  odometer: number | null
  distanceUnit: string
  /** kilometres in one of the reader's distance unit */
  kmPerUnit: number
}

export async function noteForm(api: Api, manifest: Manifest): Promise<NoteForm> {
  const g = (await api.handle('GET', '/api/garage')).body as Garage
  const currency = g.currency ?? null
  return {
    car: { id: manifest.model.id, name: manifest.model.name },
    currency,
    currencyNote: currency ? null : tr(NO_CURRENCY),
    kinds: SERVICE_KINDS.map((k) => ({ id: k, label: kindLabel(k) })),
    odometer: g.odometer_km == null ? null : Math.round(toDistance(g.odometer_km) ?? 0),
    distanceUnit: distanceLabel(),
    kmPerUnit: 1 / (toDistance(1) ?? 1),
  }
}

const NO_CURRENCY = msg('This car has no fuel currency on the Mac yet: set fuel_currency in its settings.yaml, or the Mac will refuse the fill-up.')

/** What is wrong with an entry, in words; empty: it can be kept. `today` is the device's day, YYYY-MM-DD. */
export function checkNote(n: Note, today: string): string[] {
  const out: string[] = []
  if (n.date > today) out.push(tr('The day cannot be after today.'))
  if (n.kind === 'service') {
    out.push(...serviceProblems(
      { date: n.date, kind: n.service_kind ?? '', note: n.note ?? '', odometer: n.odometer_km == null ? '' : String(n.odometer_km) },
      SERVICE_KINDS,
    ))
    return out
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(n.date)) out.push(tr('Pick the day of the fill-up.'))
  if (n.paid == null || !(n.paid > 0) || n.paid > 10_000) out.push(tr('Enter the amount paid.'))
  if (n.litres != null && !(n.litres >= 1 && n.litres <= 200)) out.push(tr('The litres must be between 1 and 200, or left empty.'))
  if (n.odometer_km != null && !(n.odometer_km >= 0 && n.odometer_km <= 2_000_000)) out.push(tr('The odometer must be a number of kilometres, or left empty.'))
  return out
}

export interface NoteRow {
  id: string
  car: string
  title: string
  detail: string
  /** where and when it was written */
  made: string
  problems: string[]
  /** true: the loaded car's pack holds it, so it is on the Mac; false: not yet; null: another car */
  onMac: boolean | null
}

export interface NotesList {
  rows: NoteRow[]
  /** how many are not known to be on the Mac */
  toSend: number
  note: string
}

/** Every entry, newest day first, in words. Only the loaded car's can be looked up in its pack. */
export async function notesList(raw: RawDb, manifest: Manifest | null, notes: Note[], today: string): Promise<NotesList> {
  const paid = manifest ? await rows<{ d: string; paid: number; litres: number | null }>(raw, 'SELECT strftime(paid_on, \'%Y-%m-%d\') AS d, paid, litres FROM ref_fuel_paid') : []
  const done = manifest ? await rows<{ d: string; kind: string; note: string }>(raw, 'SELECT strftime(served_on, \'%Y-%m-%d\') AS d, kind, note FROM ref_service_log') : []
  const near = (a: number | null | undefined, b: number | null | undefined) => (a == null ? b == null : b != null && Math.abs(a - b) < 0.005)
  const list = [...notes]
    .sort((a, b) => b.date.localeCompare(a.date) || b.made_at.localeCompare(a.made_at))
    .map((n): NoteRow => {
      const onMac = !manifest || n.car !== manifest.model.id
        ? null
        : n.kind === 'fill_up'
          ? paid.some((p) => p.d === n.date && near(p.paid, n.paid) && near(p.litres, n.litres ?? null))
          : done.some((s) => s.d === n.date && s.kind === n.service_kind && s.note === (n.note ?? '').trim())
      const km = n.odometer_km == null ? null : tr('at {distance}', { distance: distanceText(n.odometer_km) })
      const title = n.kind === 'fill_up'
        ? tr('Fill-up: {amount}', { amount: `${fmtNum(n.paid ?? 0, 2)}${n.currency ? ` ${n.currency}` : ''}` })
        : `${kindLabel(n.service_kind ?? '')}: ${n.note ?? ''}`
      const detail = [
        fmtDate(n.date),
        n.kind === 'fill_up' && n.litres != null ? tr('{n} l', { n: fmtNum(n.litres, 1) }) : null,
        km,
      ].filter(Boolean).join(' · ')
      return {
        id: n.id, car: n.car, title, detail,
        made: tr('written on the {device}', { device: n.made_on }),
        problems: checkNote(n, today),
        onMac,
      }
    })
  return {
    rows: list,
    toSend: list.filter((r) => r.onMac !== true).length,
    note: tr(SEND_NOTE),
  }
}

const SEND_NOTE = msg('Send the entries to the Mac by AirDrop or Files and run make import-notes there: it lists them and adds them only when asked, and never twice. An entry shows as on the Mac once a newer data pack of the car holds it.')

async function rows<T>(raw: RawDb, sql: string): Promise<T[]> {
  const con = new Con(raw)
  const table = /FROM (\w+)/.exec(sql)?.[1] ?? ''
  // an older pack has no such table
  return (await con.hasTable(table)) ? ((await con.rows(sql)) as unknown as T[]) : []
}
