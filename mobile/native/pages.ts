/**
 * The daily pages of the native app (PLAN.md M89): Alerts, Faults and a fault, Warnings, Day, and the rest of Status
 * under the car. Each is the web page of the same name (`frontend/src/pages/`) told in blocks (`blocks.ts`), with the
 * web's own wording modules, so both apps say the same things.
 */
import type { components } from '@frontend/api/schema'
import { alertDetail, alertTitle, ruleName } from '@frontend/alerttext'
import { alertPart, partName } from '@frontend/car'
import { COMEBACK_NOTE, comebackOf, estimateLine, historyLine, nowLine, serviceBefore, waitsLine } from '@frontend/comeback'
import { KIND_LABEL, addDays, dayShort, dayTitle, describe, isDay, placedAt, summary, when } from '@frontend/day'
import { EPISODES_NOTE, codeHint, commonLine, faultLine, oneOffLine, patternCodes, patternLine, recurring, summaryLine as episodesLine } from '@frontend/episodes'
import { POSITION_TEXT, baselineRange, cautionNote, faultRange, hintLine } from '@frontend/frames'
import { msg, tr, trn } from '@frontend/i18n'
import {
  faultCode, fmtDate, resolvePreset, fmtDateTime, fmtDateTimeSec, fmtNum, fmtTick, signalLabel, signalValue, tireReadingsNote,
} from '@frontend/lib'
import { ACTIVITY_NOTE, hourBars, summaryLine as activityLine, weekdayBars } from '@frontend/activity'
import { OCCUPANCY_NOTE, SENSORS_NOTE, monthBars, sensorRows, shares, summaryLine as occupancyLine } from '@frontend/occupancy'
import { REFUEL_NOTES, amount, doubt, levels, matchLine, missingSetting, paidCell, sincePrevious, summaryLine as refuelsLine } from '@frontend/refuels'
import { routineOf } from '@frontend/routines'
import { kindLabel, suggestionText } from '@frontend/service'
import { documents, meaningOf, meanings, valueText } from '@frontend/signals'
import { forecastBasis, forecastLines } from '@frontend/tires'
import { faultState, stateRank, unconfirmedLine } from '@frontend/unconfirmed'
import { UNUSUAL_NOTE, moments, reasonText, standsOut, summaryLine as unusualLine } from '@frontend/unusual'
import { STATE_LABEL, VOLTAGE_NOTE, groupLine } from '@frontend/voltage'
import {
  consumptionLabel, distanceLabel, distanceText, fmtConsumption, fmtDistance, pressureLabel, toDistance, toPressure,
} from '@frontend/units'
import type { Api } from '../src/engine/api'
import { INKS, SEVERITY_TONE, notes, text, type Block, type Ink, type Link, type Row, type Section } from './blocks'
import type { Period, Tone } from './screens'

type S = components['schemas']
type Query = Record<string, string | undefined>

export async function read<T>(api: Api, path: string, query: Query = {}): Promise<T> {
  const q = Object.entries(query).filter((e): e is [string, string] => e[1] !== undefined && e[1] !== '').map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')
  const { status, body } = await api.handle('GET', `/api/${path}${q ? `?${q}` : ''}`)
  if (status !== 200) throw new Error(`${path}: ${JSON.stringify((body as { detail?: unknown })?.detail ?? status)}`)
  return body as T
}

/** The period as the API takes it. */
export type Range = { from?: string; to?: string }

const time = (iso: string) => Date.parse(iso.length === 10 ? `${iso}T00:00:00Z` : iso)

/** The page a web address of an alert or a day entry leads to, where the native app has it. */
function linkOf(to: string | null | undefined, arg?: string): Link | null {
  const path = (to ?? '').split('?')[0]
  const page = ({ '/alerts': 'alerts', '/faults': 'faults', '/warnings': 'warnings', '/day': 'day', '/status': 'car' } as const)[path]
  return page ? { page, arg } : null
}

// ---------------------------------------------------------------- Alerts

export interface AlertItem {
  id: number
  tone: Tone
  severity: string
  title: string
  detail: string | null
  meta: string
  link: Link | null
  open: boolean
}

export interface AlertsPage {
  tabs: { id: string; label: string }[]
  tab: string
  part: string | null
  items: AlertItem[]
  empty: string
  notes: string[]
}

export async function alertsPage(api: Api, input: { tab?: string; part?: string | null }): Promise<AlertsPage> {
  const tab = input.tab === 'acknowledged' ? 'acknowledged' : 'new'
  const part = partName(input.part) ? input.part! : null
  const all = await read<S['Alert'][]>(api, 'alerts', { status: tab })
  const list = all.filter((a) => !part || alertPart(a) === part)
  return {
    tabs: [{ id: 'new', label: tr('new') }, { id: 'acknowledged', label: tr('acknowledged') }],
    tab,
    part: part ? tr('About: {part}', { part: partName(part) ?? '' }) : null,
    items: list.map((a) => ({
      id: a.alert_id,
      tone: SEVERITY_TONE[a.severity] ?? 'info',
      severity: tr(a.severity),
      title: alertTitle(a.title),
      detail: a.detail ? alertDetail(a.detail) : null,
      meta: [fmtDateTime(a.occurred_at), ruleName(a.rule), a.acknowledged_at ? tr('acknowledged {at}', { at: fmtDateTime(a.acknowledged_at) }) : null].filter(Boolean).join(' · '),
      link: a.link && a.link !== '/alerts' ? linkOf(a.link) : null,
      open: a.status === 'new',
    })),
    empty: part
      ? tab === 'new' ? tr('No open alert about this part.') : tr('No acknowledged alert about this part.')
      : tab === 'new' ? tr('All clear: no unacknowledged alerts.') : tr('Nothing acknowledged yet.'),
    notes: [tr(ALERTS_NOTE), tr('An alert\'s text is written when the data is loaded, so its figures stay in kPa, km and l/100 km whatever units you chose.')],
  }
}

const ALERTS_NOTE = msg('Raised by the rules of this car each time its data is loaded on the Mac. An alert acknowledged here stays acknowledged on this device, also after a new data pack.')

// ---------------------------------------------------------------- Faults

const faultKey = (f: S['DtcFrequency']) => `${f.ecu}|${f.dtc_code}|${f.failure_type ?? ''}`

export async function faultsPage(api: Api, range: Range): Promise<Section[]> {
  const freq = await read<S['DtcFrequency'][]>(api, 'dtcs/frequency', range)
  const readouts = await read<S['Readout'][]>(api, 'dtcs/readouts', range)
  const notConfirmed = unconfirmedLine(freq)
  const rows: Row[] = [...freq].sort((a, b) => stateRank(b) - stateRank(a)).map((f) => {
    const state = faultState(f)
    const unknown = f.title.startsWith('Unknown')
    return {
      id: faultKey(f),
      title: `${f.ecu} · ${faultCode(f.dtc_code, f.failure_type)}`,
      mono: true,
      lines: [unknown ? tr('not described yet') : f.title, `${tr(f.severity)} · ${trn('seen in {n} read-out', 'seen in {n} read-outs', f.readouts)} · ${tr('last {date}', { date: fmtTick(time(f.last_seen)) })}`],
      badge: state === 'active' ? { tone: 'bad', text: tr('active') } : state === 'unconfirmed' ? { tone: 'info', text: tr('not confirmed') } : { tone: 'ok', text: tr('cleared') },
      link: { page: 'faults', arg: faultKey(f) },
    }
  })
  const sections: Section[] = [
    {
      id: 'intro', title: null,
      blocks: [
        ...text(tr('Diagnostic trouble codes reported by the car\'s control units. “Active” means the latest read-out still lists it.'), { muted: true }),
        ...text(notConfirmed && `${notConfirmed}. ${tr('That is what the unit listed the last time it answered; nothing says whether it still holds.')}`),
      ],
    },
    { id: 'codes', title: tr('Trouble codes'), hint: tr('tap a code for its history and freeze frames'), blocks: rows.length ? [{ type: 'rows', rows }] : text(tr('No fault in this period.'), { muted: true }) },
  ]
  if (readouts.length) {
    const sorted = [...readouts].reverse()
    sections.push({
      id: 'readouts', title: tr('Read-outs'), hint: tr('faults and failed reads per diagnostic read-out'),
      blocks: [{
        type: 'chart', kind: 'bar', x: 'time', unit: '', stacked: true, fromZero: true,
        series: [
          { name: tr('faults'), ink: 'soul', points: sorted.map((r) => ({ t: time(r.event_at), v: r.faults })) },
          { name: tr('read errors'), ink: 'steel', points: sorted.map((r) => ({ t: time(r.event_at), v: r.read_errors })) },
        ],
      }],
    })
  }
  sections.push(await voltageSection(api))
  return sections
}

async function voltageSection(api: Api): Promise<Section> {
  const f = await read<S['FrameVoltage']>(api, 'dtcs/frame-voltage')
  const states = ['running', 'off', 'starting', 'unknown'].filter((s) => f.frames.some((x) => x.state === s))
  const ink: Record<string, Ink> = { running: 'calm', off: 'steel', starting: 'sand', unknown: 'muted' }
  return {
    id: 'voltage', title: tr('Battery voltage in the freeze frames'), hint: tr('the supply voltage recorded with faults'),
    blocks: f.frames.length
      ? [
          {
            type: 'chart', kind: 'dots', x: 'time', unit: 'V',
            series: states.map((s) => ({ name: tr(STATE_LABEL[s]), ink: ink[s], points: f.frames.filter((x) => x.state === s).map((x) => ({ t: time(x.at), v: x.voltage })) })),
          },
          ...f.groups.flatMap((g) => text(groupLine(g, f))),
        ]
      : text(tr('No freeze frame records a supply voltage.'), { muted: true }),
    notes: [tr(VOLTAGE_NOTE, { seconds: f.starting_seconds ?? 60 })],
  }
}

/** One fault: its history, what its freeze frames recorded, and what surrounded a read-out of it (`FaultDetail.tsx`). */
export async function faultPage(api: Api, range: Range, input: { key?: string; readout?: string; frame?: string }): Promise<{ title: string; sections: Section[] }> {
  const freq = await read<S['DtcFrequency'][]>(api, 'dtcs/frequency', range)
  const fault = freq.find((f) => faultKey(f) === input.key)
  if (!fault) return { title: tr('Faults'), sections: [{ id: 'gone', title: null, blocks: text(tr('This fault is not in the period shown.'), { muted: true }) }] }
  const q = { ecu: fault.ecu, dtc_code: fault.dtc_code }
  const sections: Section[] = []

  // what its freeze frames recorded, against the other faults' (M36)
  const summary = await read<S['FaultFrameSummary']>(api, 'dtcs/frame-summary', q)
  if (summary.signals.length) {
    sections.push({
      id: 'frames-summary', title: tr('In the freeze frames'), hint: trn('{n} frame of this fault', '{n} frames of this fault', summary.frames),
      blocks: [
        ...text(hintLine(summary)),
        {
          type: 'rows',
          rows: summary.signals.map((x) => ({
            id: x.signal, title: tr(x.label), value: faultRange(x),
            lines: [tr('other faults’ frames: {range}', { range: baselineRange(x) })],
            badge: x.position ? { tone: 'info', text: tr(POSITION_TEXT[x.position]) } : null,
          })),
        },
      ],
      notes: [cautionNote(summary)],
    })
  }

  // whether it came back after it stopped being listed (M67)
  const comeback = comebackOf(await read<S['Comeback']>(api, 'dtcs/comeback'), fault.ecu, fault.dtc_code)
  const service = await read<S['ServiceLog']>(api, 'service-log')
  const minEnded = (await read<S['Comeback']>(api, 'dtcs/comeback')).min_ended
  sections.push({
    id: 'comeback', title: tr('Comes back?'), hint: tr('when it stopped being listed, and when it was listed again'),
    blocks: !comeback
      ? text(tr('Its unit has no read-out that answered.'), { muted: true })
      : [
          ...text(`${historyLine(comeback)} ${nowLine(comeback)}`),
          ...text(waitsLine(comeback)),
          ...comeback.waits.flatMap((w) => {
            const near = serviceBefore(w.from_at, service.entries)
            return near ? text(tr('Stopped being listed by {date}, {near}.', { date: fmtDate(w.from_at), near }), { muted: true }) : []
          }),
          ...text(estimateLine(comeback, minEnded), { muted: !comeback.enough }),
        ],
    notes: [tr(COMEBACK_NOTE)],
  })

  // the read-outs that listed it; one of them is looked at more closely below
  const events = await read<S['DtcEvent'][]>(api, 'dtcs/events', { ...q, ...range })
  const readout = events.find((e) => e.transaction_id === input.readout)?.transaction_id ?? events[0]?.transaction_id
  const yes = (v: boolean | null | undefined) => (v == null ? '—' : v ? tr('yes') : tr('no'))
  sections.push({
    id: 'events', title: `${fault.ecu} · ${faultCode(fault.dtc_code, fault.failure_type)}`, hint: tr('tap a read-out to see what surrounded it'),
    blocks: [{
      type: 'rows',
      rows: events.map((e) => ({
        id: e.transaction_id, title: fmtDateTime(e.event_at), value: fmtDistance(e.odometer_km),
        lines: [`${tr('Confirmed')}: ${yes(e.confirmed)} · ${tr('Pending')}: ${yes(e.pending)}`],
        selected: e.transaction_id === readout, set: { name: 'readout', value: e.transaction_id },
      })),
    }],
  })

  // the freeze frames, one at a time
  const frames = await read<S['FreezeFrame'][]>(api, 'dtcs/frames', q)
  const label = (f: S['FreezeFrame']) =>
    `${tr('record {n}', { n: f.record_number ?? '' })} · ${f.snapshot_at ? fmtDateTimeSec(f.snapshot_at) : tr('unknown time')} · ${tr('reported {n}×', { n: f.times_reported })}`
  const index = Math.min(Math.max(0, Number(input.frame ?? 0) || 0), Math.max(0, frames.length - 1))
  const frame = frames[index]
  sections.push({
    id: 'frame', title: tr('Freeze frame'), hint: frame ? null : tr('none stored'),
    blocks: !frame
      ? text(tr('The car stored no freeze frame for this code'), { muted: true })
      : [
          ...(frames.length > 1
            ? [{ type: 'choice', name: 'frame', label: tr('Freeze frame'), options: frames.map((f, i) => ({ id: String(i), label: label(f) })), selected: String(index) } as Block]
            : text(label(frame), { muted: true })),
          { type: 'rows', rows: frame.signals.map((s) => ({ id: s.signal, title: signalLabel(s.signal), value: signalValue(s.signal, s.value) })) },
        ],
  })
  if (frames.length > 1) {
    const differ = [...new Set(frames.flatMap((f) => f.signals.map((s) => s.signal)))].filter(
      (sig) => new Set(frames.map((f) => f.signals.find((s) => s.signal === sig)?.value)).size > 1,
    )
    if (differ.length) {
      sections.push({
        id: 'changed', title: tr('What changed between frames'), hint: tr('{n} frames, signals that differ', { n: frames.length }),
        blocks: [{
          type: 'rows',
          rows: differ.map((sig) => ({
            id: sig, title: signalLabel(sig),
            lines: [frames.map((f) => `${tr('rec {n}', { n: f.record_number ?? '' })} ${signalValue(sig, f.signals.find((s) => s.signal === sig)?.value)}`).join(' · ')],
          })),
        }],
      })
    }
  }

  // what surrounded the read-out
  if (readout) {
    const ctx = await read<S['FaultContext']>(api, 'dtcs/context', { transaction_id: readout })
    const documented = meanings(await read<S['SignalValues']>(api, 'signals/values'))
    const counts = new Map<string, { title: string; n: number }>()
    for (const w of ctx.warnings) counts.set(w.code, { title: w.title, n: (counts.get(w.code)?.n ?? 0) + 1 })
    sections.push({
      id: 'around', title: tr('Around this fault'), hint: `${fmtDateTime(ctx.event_at)} · ±${ctx.window_hours} h`,
      blocks: [
        ...text(tr('Warnings nearby'), { muted: true }),
        ...(counts.size
          ? [{ type: 'chips', chips: [...counts].sort((a, b) => b[1].n - a[1].n).map(([code, c]) => ({ text: `${code} ×${c.n}`, set: null })) } as Block]
          : text(tr('none in the window'), { muted: true })),
        ...text(tr('Other faults in the same read-out'), { muted: true }),
        ...(ctx.other_faults.length ? [{ type: 'chips', chips: ctx.other_faults.map((f) => ({ text: `${f.ecu} ${f.dtc_code}` })) } as Block] : text('—', { muted: true })),
        ...text(tr('Car status'), { muted: true }),
        ...(ctx.status
          ? [{
              type: 'rows',
              rows: [
                { id: 'at', title: tr('Snapshot'), value: tr('{n} min away', { n: fmtNum(ctx.status_offset_minutes) }) },
                { id: 'fuel', title: tr('Fuel'), value: fmtNum(ctx.status.fuel_level_pct, 0, '%') },
                { id: 'odo', title: tr('Odometer'), value: fmtDistance(ctx.status.odometer_km) },
                { id: 'engine', title: tr('Engine state'), value: valueText(documented, 'enginestate', ctx.status.engine_state) },
              ],
            } as Block]
          : text(`${tr('no snapshot')} ${tr('within 3 h')}`, { muted: true })),
      ],
    })
  }
  return { title: `${fault.ecu} ${faultCode(fault.dtc_code, fault.failure_type)}`, sections }
}

// ---------------------------------------------------------------- Warnings

const PAGE = 25

export async function warningsPage(api: Api, range: Range, input: { all?: string; code?: string; offset?: string }): Promise<Section[]> {
  const freq = await read<S['WarningFrequency'][]>(api, 'warnings/frequency', range)
  const daily = await read<S['WarningDay'][]>(api, 'warnings/daily', range)
  const episodes = await read<S['WarningEpisodes']>(api, 'warnings/episodes', range)
  const hideNoisy = input.all !== 'true'
  const code = freq.some((w) => w.code === input.code) ? input.code! : null
  const offset = Math.max(0, Number(input.offset ?? 0) || 0)
  const shown = freq.filter((w) => !hideNoisy || w.pct_of_events < 50).slice(0, 6).map((w) => w.code)

  const sections: Section[] = [{
    id: 'daily', title: tr('Events per day'), hint: tr('tap a day to open it'),
    blocks: [
      { type: 'toggle', name: 'all', label: tr('hide codes in over half of all events'), on: hideNoisy },
      {
        type: 'chart', kind: 'bar', x: 'day', unit: '', stacked: true, fromZero: true, daysOpen: true,
        series: shown.map((c, i) => ({ name: c, ink: INKS[i % INKS.length], points: daily.filter((d) => d.code === c).map((d) => ({ t: time(d.day), v: d.events })) })),
      },
    ],
  }]

  // which codes turn up together (M63)
  const pats = recurring(episodes)
  const summaryText = episodesLine(episodes)
  sections.push({
    id: 'patterns', title: tr('Patterns'), hint: tr('which warning codes usually turn up together'),
    blocks: !summaryText
      ? text(tr('No warnings in this period.'), { muted: true })
      : [
          ...text(summaryText),
          {
            type: 'rows',
            rows: pats.map((p) => {
              const { core, sometimes, rarer } = patternCodes(p)
              const codes = [
                ...core.map((c) => `${c.code} ${tr('always')}`),
                ...sometimes.map((c) => `${c.code} ${tr('sometimes')} · ${fmtNum(c.pct, 0)}%`),
                ...(rarer ? [tr('+{n} rarer', { n: rarer })] : []),
              ]
              const faults = p.faults.map((f) => `${f.ecu} ${f.dtc_code} ${faultLine(f, p.episodes, episodes.fault_hours)}`)
              return {
                id: String(p.pattern), title: tr('Pattern {n}', { n: p.pattern }), value: fmtDate(p.last_at),
                lines: [patternLine(p), codes.length ? codes.join(' · ') : tr('only codes that are in nearly every episode'), ...(faults.length ? [`${tr('Faults read out nearby')}: ${faults.join('; ')}`] : [])],
              }
            }),
          },
          ...text(commonLine(episodes), { muted: true }),
          ...text(oneOffLine(episodes), { muted: true }),
        ],
    notes: [tr(EPISODES_NOTE, { gap: episodes.gap_minutes ?? 10 })],
  })

  sections.push({
    id: 'codes', title: tr('Codes'), hint: tr('tap a code to see its events'),
    blocks: freq.length
      ? [{
          type: 'rows',
          rows: freq.map((w) => {
            const hint = w.known ? null : codeHint(w.code, episodes)
            return {
              id: w.code, title: w.code, mono: true, value: fmtNum(w.events),
              lines: [
                w.known ? w.title : `${tr('not described yet')}${hint ? ` · ${hint}` : ''}`,
                `${fmtNum(w.pct_of_events, 1)}% · ${trn('{n} day', '{n} days', w.days_seen)} · ${tr('last {date}', { date: fmtTick(time(w.last_seen)) })}`,
              ],
              badge: { tone: SEVERITY_TONE[w.severity] ?? 'info', text: tr(w.severity) },
              selected: w.code === code,
              set: { name: 'code', value: w.code === code ? '' : w.code },
            }
          }),
        }]
      : text(tr('No warnings in this period.'), { muted: true }),
  })

  const page = await read<S['WarningPage']>(api, 'warnings/events', { ...range, code: code ?? undefined, offset: String(offset), limit: String(PAGE) })
  sections.push({
    id: 'events', title: code ? tr('Events · {code}', { code }) : tr('Latest events'), hint: tr('{n} total', { n: fmtNum(page.total) }),
    blocks: [
      { type: 'rows', rows: page.items.map((e) => ({ id: `${e.transaction_id}-${e.code}`, title: fmtDateTime(e.triggered_at), value: e.code, lines: [fmtDistance(e.odometer_km)], link: e.triggered_at ? { page: 'day', arg: e.triggered_at.slice(0, 10) } : null })) },
      {
        type: 'pager', name: 'offset',
        text: page.total ? tr('{from}–{to} of {total}', { from: offset + 1, to: Math.min(offset + PAGE, page.total), total: fmtNum(page.total) }) : '',
        previous: offset > 0 ? String(Math.max(0, offset - PAGE)) : null,
        next: offset + PAGE < page.total ? String(offset + PAGE) : null,
      },
    ],
  })
  return sections
}

// ---------------------------------------------------------------- Day

export interface DayPage {
  day: string | null
  title: string
  zone: string | null
  previous: { day: string; label: string } | null
  next: { day: string; label: string } | null
  first: string | null
  last: string | null
  summary: string | null
  rows: Row[]
  empty: string | null
  notes: string[]
}

export async function dayPage(api: Api, input: { day?: string }): Promise<DayPage> {
  const d = await read<S['Day']>(api, 'day', { date: isDay(input.day) ? input.day : undefined })
  const day = d.date ?? null
  const unusual = day ? await read<S['UnusualReports']>(api, 'status/unusual', { from: addDays(day, -1), to: addDays(day, 1) }) : null
  const routines = await read<S['Routines']>(api, 'trips/routines')
  const documented = meanings(await read<S['SignalValues']>(api, 'signals/values'))
  const step = (to: string | null | undefined) => (to ? { day: to, label: dayShort(to) } : null)
  const rows: Row[] = day
    ? d.entries.map((e, i) => {
        const line = describe(e, documented)
        const at = when(e, day)
        const placed = placedAt(e, day)
        const odd = standsOut(e.kind, e.at, unusual?.reports)
        const routine = e.kind === 'drive' ? routineOf(e.until, routines) : null
        return {
          id: `${e.kind}-${e.at}-${e.code ?? e.ref ?? i}`,
          title: line.title,
          value: placed,
          badge: { tone: e.kind === 'alert' ? (SEVERITY_TONE[e.severity ?? ''] ?? 'info') : 'neutral', text: tr(KIND_LABEL[e.kind] ?? e.kind) },
          lines: [[at !== placed ? at : null, line.detail].filter(Boolean).join(' · '), odd, routine].filter((l): l is string => !!l),
          tone: odd ? 'warn' : null,
          link: linkOf(line.to, line.params?.code),
        }
      })
    : []
  return {
    day,
    title: day ? dayTitle(day) : tr('Day'),
    zone: d.time_zone ?? null,
    previous: step(d.previous),
    next: step(d.next),
    first: d.first_day ?? null,
    last: d.last_day ?? null,
    summary: summary(d),
    rows,
    empty: !day ? tr('No data yet.') : d.entries.length === 0 ? tr('Nothing in the exports for this day.') : null,
    notes: [tr("Everything the exports say about one day, in the car's own time{zone}. A drive and a fill-up are known only as “between two status reports”.", { zone: d.time_zone ? ` (${d.time_zone})` : '' })],
  }
}

// ---------------------------------------------------------------- the rest of Status, under the car

export async function statusPage(api: Api, range: Range): Promise<Section[]> {
  const status = await read<S['StatusPoint'][]>(api, 'status/timeline', range)
  const tires = await read<S['TireReading'][]>(api, 'status/tires', range)
  const forecast = await read<S['TireForecast']>(api, 'status/tire-forecast')
  const documented = meanings(await read<S['SignalValues']>(api, 'signals/values'))
  const sections: Section[] = []

  if (status.length > 1) {
    sections.push({
      id: 'fuel', title: tr('Fuel level and range'), hint: tr('gauge % and estimated {unit}', { unit: distanceLabel() }),
      blocks: [
        { type: 'chart', kind: 'line', x: 'time', unit: '%', fromZero: true, series: [{ name: tr('fuel %'), ink: 'calm', points: status.map((s) => ({ t: time(s.created_at), v: s.fuel_level_pct ?? null })) }] },
        { type: 'chart', kind: 'line', x: 'time', unit: distanceLabel(), series: [{ name: tr('range {unit}', { unit: distanceLabel() }), ink: 'steel', points: status.map((s) => ({ t: time(s.created_at), v: toDistance(s.range_km) })) }] },
      ],
    })
  }
  if (tires.length > 1) {
    const wheel = (name: string, ink: Ink, key: 'tire_fl_kpa' | 'tire_fr_kpa' | 'tire_rl_kpa' | 'tire_rr_kpa') =>
      ({ name, ink, points: tires.map((r) => ({ t: time(r.reading_at), v: toPressure(r[key]) })) })
    const lines = forecastLines(forecast)
    sections.push({
      id: 'tires', title: tr('Tire pressure'), hint: tr('{unit} per wheel, at the time measured', { unit: pressureLabel() }),
      blocks: [
        {
          type: 'chart', kind: 'line', x: 'time', unit: pressureLabel(),
          series: [wheel(tr('front left'), 'violet', 'tire_fl_kpa'), wheel(tr('front right'), 'caution', 'tire_fr_kpa'), wheel(tr('rear left'), 'calm', 'tire_rl_kpa'), wheel(tr('rear right'), 'steel', 'tire_rr_kpa')],
        },
        ...text(tireReadingsNote(tires), { muted: true }),
        ...lines.flatMap((l) => text(l)),
      ],
      notes: notes(lines.length > 0 && forecastBasis(forecast)),
    })
  }

  const refuels = await read<S['Refuels']>(api, 'fuel/refuels', range)
  if (refuels.refuels.length || refuels.unmatched.length) {
    sections.push({
      id: 'refuels', title: tr('Fill-ups'), hint: tr('rises of the fuel level between two status reports'),
      blocks: [
        ...text(refuelsLine(refuels)),
        {
          type: 'rows',
          rows: refuels.refuels.map((r) => ({
            id: r.after_at, title: fmtDate(r.after_at), value: amount(r),
            lines: [levels(r), sincePrevious(r), r.est_cost == null ? null : `${tr('Estimated cost')}: ${fmtNum(r.est_cost, 2)}${refuels.currency ? ` ${refuels.currency}` : ''}`, r.paid == null ? null : `${tr('Paid')}: ${paidCell(r, refuels.currency)}`, matchLine(r)].filter((l): l is string => !!l),
            badge: r.doubtful ? { tone: 'warn', text: tr('doubtful') } : null,
            link: { page: 'day', arg: r.after_at.slice(0, 10) },
          })),
        },
        ...refuels.refuels.flatMap((r) => {
          const why = doubt(r, refuels.min_points ?? 15)
          return why ? text(`${fmtDate(r.after_at)}: ${why}.`, { muted: true }) : []
        }),
        ...text(
          refuels.unmatched.length
            ? `${tr('Payments in your fuel log with no fill-up seen around their date:')} ${refuels.unmatched.map((p) => `${fmtDate(p.paid_on)} (${fmtNum(p.paid, 2)}${refuels.currency ? ` ${refuels.currency}` : ''})`).join(', ')}.`
            : null,
          { muted: true },
        ),
      ],
      notes: refuels.refuels.length ? REFUEL_NOTES.map((n) => tr(n)) : [],
    })
  }
  void missingSetting // it names a file on the Mac: not said here

  const service = await read<S['ServiceLog']>(api, 'service-log')
  if (service.entries.length || service.suggestions.length) {
    sections.push({
      id: 'service', title: tr('Service log'), hint: tr('what you noted was done to the car'),
      blocks: [
        { type: 'rows', rows: service.entries.map((e) => ({ id: `${e.date}|${e.kind}|${e.note}`, title: e.note || kindLabel(e.kind), value: fmtDate(e.date), lines: [[kindLabel(e.kind), e.odometer_km == null ? null : fmtDistance(e.odometer_km)].filter(Boolean).join(' · ')], link: { page: 'day', arg: e.date } })) },
        ...(service.suggestions.length ? [...text(tr('Not in the log'), { muted: true }), ...service.suggestions.flatMap((s) => text(suggestionText(s)))] : []),
      ],
    })
  }

  const warnings = await read<S['CarWarnings']>(api, 'status/car-warnings')
  if (warnings.has_data) {
    sections.push({
      id: 'car-warnings', title: tr('Car warnings'), hint: tr('the car\'s own warning flags'),
      blocks: [
        ...text(warnings.all_clear ? tr('None of the {n} flags is on in the latest readings.', { n: warnings.flags.length }) : tr('The car itself reports the flags marked ON below.'), { tone: warnings.all_clear ? 'ok' : 'bad' }),
        {
          type: 'rows',
          rows: warnings.flags.map((f) => {
            const m = meaningOf(documented, f.flag, f.value)
            return {
              id: f.flag, title: tr(f.label), tone: f.is_on ? 'bad' : null,
              value: f.is_on ? tr('ON since {date} ({value})', { date: fmtDate(f.since), value: m?.label.toLowerCase() ?? tr('raw {value}', { value: fmtNum(f.value) }) }) : m?.state === 'unknown' ? m.label : tr('clear'),
            }
          }),
        },
        ...(warnings.episodes.length
          ? [
              ...text(tr('Every time a flag was on'), { muted: true }),
              {
                type: 'rows',
                rows: warnings.episodes.map((e) => ({
                  id: `${e.flag}${e.started_at}`, title: tr(e.label), value: fmtDateTime(e.started_at),
                  lines: [`${tr('Until')} ${e.ongoing ? tr('still on') : fmtDateTime(e.last_on_at)} · ${tr('Readings')} ${fmtNum(e.readings)} · ${tr('Raw value')} ${fmtNum(e.max_value)}`],
                })),
              } as Block,
            ]
          : []),
      ],
      notes: [documents(documented, 'oillevelwarning')
        ? tr('These are flags the car sends. Mazda documents their values for this car’s platform: a flag counts as on when its value is documented as a warning, and a value documented as not available counts as nothing.')
        : tr('These are flags the car sends. Mazda does not publish what a non-zero value means, so any value other than 0 is treated as a warning.')],
    })
  }

  const unusual = await read<S['UnusualReports']>(api, 'status/unusual', range)
  sections.push({
    id: 'unusual', title: tr('Unusual reports'), hint: tr('reports least like this car’s others'),
    blocks: [
      ...text(unusualLine(unusual)),
      { type: 'rows', rows: moments(unusual.reports).map((m) => ({ id: m.at, title: m.local, mono: true, lines: [m.reasons.map(reasonText).join('; ')], link: { page: 'day', arg: m.local.slice(0, 10) } })) },
    ],
    notes: [tr(UNUSUAL_NOTE, { z: unusual.threshold_z ?? 3.5, pct: unusual.rare_pct ?? 1 })],
  })

  const pattern = await read<S['ActivityPattern']>(api, 'activity/pattern', range)
  const hours = hourBars(pattern)
  const days = weekdayBars(pattern)
  sections.push({
    id: 'when', title: tr('When the car is used'), hint: `${tr('car time')} · ${pattern.time_zone ?? ''}`,
    blocks: hours.length === 0
      ? text(tr('No warnings or drives in this period.'), { muted: true })
      : [
          ...text(activityLine(hours, days)),
          ...text(tr('Days with activity, by hour'), { muted: true }),
          { type: 'chart', kind: 'bar', x: 'category', unit: '', fromZero: true, series: [{ name: tr('Days'), ink: 'steel', points: hours.map((h) => ({ label: h.label, v: h.days })) }] },
          ...text(tr('Share of each weekday with activity'), { muted: true }),
          { type: 'chart', kind: 'bar', x: 'category', unit: '%', fromZero: true, series: [{ name: tr('Days with activity'), ink: 'steel', points: days.map((d) => ({ label: d.short, v: d.pctOfDays })) }] },
        ],
    notes: [tr(ACTIVITY_NOTE)],
  })

  const occupancy = await read<S['Occupancy']>(api, 'status/occupancy', range)
  if (occupancy.available) {
    const sensors = sensorRows(occupancy)
    sections.push({
      id: 'who', title: tr('Who rides'), hint: tr('from the seat belts'),
      blocks: [
        ...text(occupancyLine(occupancy)),
        { type: 'rows', rows: shares(occupancy).map((s) => ({ id: s.key, title: s.label, value: s.pct === null ? '—' : `${s.pct}%`, lines: [trn('{n} snapshot', '{n} snapshots', s.readings)] })) },
        ...text(tr('Front passenger belted, by month'), { muted: true }),
        { type: 'chart', kind: 'bar', x: 'category', unit: '%', fromZero: true, series: [{ name: tr('Front passenger'), ink: 'steel', points: monthBars(occupancy).map((b) => ({ label: b.month.slice(5), v: b.passengerPct })) }] },
        ...(sensors.length
          ? [{ type: 'rows', rows: sensors.map((r) => ({ id: r.seat, title: r.label, value: r.pct === null ? '—' : `${r.pct}%`, lines: r.latest ? [r.latest] : [], tone: r.attention ? 'bad' : null })) } as Block]
          : []),
      ],
      notes: notes(tr(OCCUPANCY_NOTE), sensors.length > 0 && tr(SENSORS_NOTE)),
    })
  }

  const oil = await read<S['OilService']>(api, 'maintenance/oil')
  if (oil.has_data && oil.steps.length) {
    const points = oil.steps.map((s) => ({ t: time(s.read_at), v: toDistance(s.remaining_km) }))
    if (oil.read_at && oil.remaining_km != null && time(oil.read_at) !== points.at(-1)?.t) points.push({ t: time(oil.read_at), v: toDistance(oil.remaining_km) })
    sections.push({
      id: 'oil', title: tr('Oil change countdown'), hint: tr('{unit} left until the next oil change, as the car reports it', { unit: distanceLabel() }),
      blocks: [{ type: 'chart', kind: 'step', x: 'time', unit: distanceLabel(), fromZero: true, series: [{ name: tr('{unit} left', { unit: distanceLabel() }), ink: 'caution', points }] }],
      notes: [`${tr("This is the car's own countdown, not a calculation. It moves in steps of {step} or more, and a jump up means the oil was changed.", { step: distanceText(1000) })} ${trn('{n} service interval in the data.', '{n} service intervals in the data.', oil.intervals)}`],
    })
  }

  const trips = await read<S['TripSegment'][]>(api, 'trips/segments', { ...range, limit: '60' })
  if (trips.length) {
    sections.push({
      id: 'trips', title: tr('Recent trips'), hint: tr('between status snapshots'),
      blocks: [{
        type: 'rows',
        rows: trips.map((t) => ({
          id: t.end_at, title: fmtDateTime(t.end_at), value: fmtDistance(t.km, 1),
          lines: [`${fmtNum(Math.max(0, t.fuel_l), 2, 'l')} · ${fmtConsumption(t.l_per_100km, 1)} ${consumptionLabel()} · ${tr('Gap')} ${fmtNum(t.gap_hours, 1, 'h')}`],
          link: { page: 'day', arg: t.end_at.slice(0, 10) },
        })),
      }],
    })
  }

  const alarms = await read<S['AlarmEvent'][]>(api, 'alarms', range)
  if (alarms.length) {
    sections.push({
      id: 'alarms', title: tr('Alarm history'),
      blocks: [{
        type: 'rows',
        rows: alarms.map((a) => ({
          id: a.created_at, title: fmtDateTime(a.created_at),
          lines: [`${tr('Burglar status')}: ${valueText(documented, 'burglarstatus', a.burglar_status)} · ${tr('Reason')}: ${valueText(documented, 'balarmreasondactl', a.alarm_reason)}`],
          link: { page: 'day', arg: a.created_at.slice(0, 10) },
        })),
      }],
    })
  }
  return sections
}

/** The period of a page, as the API takes it. */
export async function rangeOf(api: Api, period: Period): Promise<Range> {
  if (!period.preset) return { from: period.from ?? undefined, to: period.to ?? undefined }
  const span = await read<{ first_day?: string | null; last_day?: string | null }>(api, 'span')
  return span.first_day && span.last_day ? resolvePreset(period.preset, span.first_day, span.last_day) : {}
}
