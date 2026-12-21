/**
 * The remaining pages of the native app (PLAN.md M93): Trends, Data health, Trips, Diagnostics, Compare and the
 * report for the workshop. Each is the web page of the same name (`frontend/src/pages/`) told in blocks
 * (`blocks.ts`), with the web's own wording modules, as `pages.ts` does for the daily pages.
 */
import type { components } from '@frontend/api/schema'
import { tr, trn } from '@frontend/i18n'
import { faultCode, fmtDate, fmtDateTime, fmtNum, pickReport, shortModelName } from '@frontend/lib'
import { DIFFERENT_KINDS, isMixed, reportKind } from '@frontend/reports'
import {
  COMPARABILITY, LEVEL_LABEL, alignMonths, compareMetric, comparePeriods, describeBasis, describeDifference, periodLabel, periodPresets, pickPair, validatePeriods,
  type Basis,
} from '@frontend/compare'
import { HEALTH_NOTE, KINDS, coverageLine, gapLength, gapsNote, invalidLine, kindLabel, share as healthShare, usualLine } from '@frontend/health'
import { bandLabel, describeMix, drivingNotes, headline, mixChanges, pct, share, shortShare, unclassifiedNote } from '@frontend/driving'
import { ROUTINES_NOTE, otherLine, routineLine, routineTitle, summaryLine as routinesLine } from '@frontend/routines'
import { STEPS_NOTE, mixLine, serviceLine, stepLine, steps, summaryLine as stepsLine } from '@frontend/steps'
import {
  ARROW, METRICS, compare, currencyOf, describeChange, digitsFor, latestIndex, metricValue, monthLabel, monthShort, unitFor, unitLabel,
} from '@frontend/trends'
import {
  GEAR_ESTIMATE_NOTE, LOGS_ONLY_NOTE, TRIPS_NOTE, bandRows, chartPoints, estimatedGears, figures, fuelText, gearShares, localText, moreFigures, pedalShares,
  MIXED_SOURCES, fedByTripLogs, seriesGroups, seriesUnit, stretchText, tripTitle, unloggedText, warmUp,
} from '@frontend/obd'
import { consumptionLabel, distanceLabel, distanceText, fmtConsumption, fmtDistance, fmtSpeed, toConsumption } from '@frontend/units'
import { REPORT_FOOTER, SECTION_IDS, SECTION_TITLE, buildReport, isEmpty } from '@frontend/report'
import { FEW_FRAMES, hintLine } from '@frontend/frames'
import { comebackOf, reportLine as comebackReportLine } from '@frontend/comeback'
import type { Api } from '../src/engine/api'
import type { Manifest } from '../src/engine/pack'
import { notes, text, type Block, type Row, type Section } from './blocks'
import type { Tone } from './screens'
import { type Range, read } from './pages'

type S = components['schemas']

const TREND_TONE = { good: 'ok', bad: 'bad', neutral: 'neutral' } as const satisfies Record<string, Tone>

// ---------------------------------------------------------------- Trends

export async function trendsPage(api: Api, range: Range, input: { perday?: string }): Promise<Section[]> {
  const perDay = input.perday === 'true'
  const rows = await read<S['MonthMetrics'][]>(api, 'trends/monthly', range)
  const currency = currencyOf(rows)
  const metrics = METRICS.filter((d) => !d.money || currency !== null)
  const partial = rows.filter((r) => r.partial)
  const sections: Section[] = [{
    id: 'intro', title: null,
    blocks: [
      ...text(tr('How each figure changed from month to month. The newest month is in red; the arrow compares it with the month before.'), { muted: true }),
      { type: 'toggle', name: 'perday', label: tr('per day'), on: perDay, whenOn: 'true', whenOff: '' },
      ...text(partial.length === 0 ? null : `${trn('{n} month is not complete', '{n} months are not complete', partial.length)}: ${partial.map((m) => tr('{month} ({covered}/{days} days)', { month: monthLabel(m.month), covered: m.days_covered, days: m.days_in_month })).join(', ')}.${perDay ? '' : ` ${tr('Totals are lower for them; tick “per day” to compare fairly.')}`}`, { muted: true }),
    ],
  }]
  if (!rows.length) {
    sections.push({ id: 'none', title: null, blocks: text(tr('No months in this period.'), { muted: true }) })
    return sections
  }
  sections.push({
    id: 'metrics', title: null,
    blocks: metrics.map((def): Block => {
      const values = rows.map((r) => metricValue(r, def, perDay))
      const last = latestIndex(values)
      const digits = digitsFor(def, perDay)
      const c = last >= 0 ? compare(def, values, rows.map((r) => r.partial), last, perDay) : null
      return {
        type: 'metric',
        label: tr(def.label),
        value: last < 0 ? null : fmtNum(values[last], digits),
        unit: unitFor(def, perDay, currency),
        sub: last < 0 ? tr('no data') : `${unitLabel(def, perDay, values[last], currency)} · ${monthLabel(rows[last].month)}`,
        change: c ? { text: `${c.kind === 'ok' ? `${ARROW[c.direction]} ` : ''}${describeChange(c, rows[last - 1]?.month)}${c.kind === 'ok' && c.partialCaveat ? ` · ${tr('partial month')}` : ''}`, tone: c.kind === 'ok' ? TREND_TONE[c.tone] : 'neutral' } : null,
        bars: rows.map((r, i) => ({ label: monthShort(r.month), v: values[i], last: i === last, partial: r.partial })),
      }
    }),
  })
  sections.push(await stepsSection(api), await drivingSection(api, range), await routinesSection(api))
  if (currency === null) {
    sections.push({ id: 'price', title: null, blocks: text(tr('No fuel price is set, so the estimated fuel cost is not shown. Set it in the car\'s settings on the Mac and make a new data pack.'), { muted: true }) })
  }
  return sections
}

async function stepsSection(api: Api): Promise<Section> {
  const cp = await read<S['ChangePoints']>(api, 'trends/change-points')
  const service = await read<S['ServiceLog']>(api, 'service-log')
  const found = steps(cp)
  return {
    id: 'steps', title: tr('Steps in consumption'), hint: tr('all the data, not just the period'),
    blocks: [
      ...text(stepsLine(cp)),
      ...(found.length ? [{
        type: 'chart', kind: 'line', x: 'time', unit: consumptionLabel(),
        series: [{ name: consumptionLabel(), ink: 'soul', points: cp.segments.flatMap((s) => [{ t: Date.parse(s.from_at), v: toConsumption(s.l_per_100km) }, { t: Date.parse(s.to_at), v: toConsumption(s.l_per_100km) }]) }],
      } satisfies Block] : []),
      ...(found.length ? [{ type: 'rows', rows: found.map((s): Row => ({ id: s.at, title: stepLine(s), lines: [mixLine(s, cp.stretch_km), serviceLine(s, service.entries)].filter((l): l is string => !!l) })) } satisfies Block] : []),
    ],
    notes: notes(tr(STEPS_NOTE, { stretch: distanceText(cp.stretch_km), step: `${fmtConsumption(cp.min_step)} ${consumptionLabel()}`, n: cp.min_stretches, km: distanceText(cp.min_km) })),
  }
}

async function drivingSection(api: Api, range: Range): Promise<Section> {
  const d = await read<S['DrivingPattern']>(api, 'trips/pattern', range)
  const blocks: Block[] = [...text(headline(d))]
  if (d.stretches > 0) {
    blocks.push({
      type: 'rows',
      rows: d.bands.map((b): Row => ({
        id: b.band, title: bandLabel(b), value: pct(share(b.km, d.km)),
        lines: [
          `${trn('{n} stretch', '{n} stretches', b.stretches)} · ${fmtDistance(b.km)} · ${fmtNum(b.fuel_l, 1)} l`,
          `${fmtConsumption(b.l_per_100km, 1)} ${consumptionLabel()} · ${fmtSpeed(b.avg_speed_kmh)}`,
        ],
      })),
    })
    blocks.push(...text(unclassifiedNote(d), { muted: true }))
    if (d.months.length > 1) {
      blocks.push({
        type: 'chart', kind: 'bar', x: 'category', unit: tr('Short, of the distance'), fromZero: true,
        series: [{ name: tr('Short, of the distance'), ink: 'steel', points: d.months.map((m) => ({ label: monthShort(m.month), v: shortShare(m.bands) })) }],
      })
      for (const c of mixChanges(d.months)) blocks.push(...text(describeMix(c)))
    }
  }
  return {
    id: 'driving', title: tr('How the car is driven'), hint: tr('stretches of driving between two status reports, by length'),
    blocks, notes: d.stretches > 0 ? drivingNotes(d.min_km) : [],
  }
}

async function routinesSection(api: Api): Promise<Section> {
  const r = await read<S['Routines']>(api, 'trips/routines')
  return {
    id: 'routines', title: tr('Routines'), hint: tr('all the data, not just the period'),
    blocks: [
      ...text(routinesLine(r)),
      ...(r.routines.length ? [{ type: 'rows', rows: r.routines.map((x): Row => ({ id: String(x.routine), title: routineTitle(x), lines: [routineLine(x)] })) } satisfies Block] : []),
      ...text(otherLine(r), { muted: true }),
    ],
    notes: notes(tr(ROUTINES_NOTE, { n: r.min_stretches, days: r.min_days })),
  }
}

// ---------------------------------------------------------------- Data health

export async function healthPage(api: Api, range: Range): Promise<Section[]> {
  const h = await read<S['DataHealth']>(api, 'data/health', range)
  const sections: Section[] = [{
    id: 'intro', title: null,
    blocks: [
      ...text(tr('What the exports cover, where the status reports fall silent and what the car flagged as Invalid.'), { muted: true }),
      ...text(coverageLine(h)),
      ...text(usualLine(h), { muted: true }),
    ],
  }]
  if (!h.has_data) return sections
  const covered = healthShare(h.days_with_status, h.days_in_range)
  const invalidPct = healthShare(h.invalid_readings, h.readings_checked)
  sections.push({
    id: 'figures', title: null,
    blocks: [{
      type: 'figures',
      figures: [
        {
          label: tr('Days with a status report'), value: fmtNum(h.days_with_status), unit: tr('of {n}', { n: fmtNum(h.days_in_range) }),
          sub: covered === null ? null : tr('{pct}% of the days from {from} to {to}', { pct: fmtNum(covered, 1), from: fmtDate(h.range_from), to: fmtDate(h.range_to) }),
        },
        { label: tr('Status reports'), value: fmtNum(h.snapshots), sub: h.median_gap_hours != null ? tr('usually {gap} apart', { gap: gapLength(h.median_gap_hours) }) : null },
        {
          label: tr('Longest silence'),
          value: h.longest_gap_hours != null ? fmtNum(h.longest_gap_hours < 48 ? h.longest_gap_hours : h.longest_gap_hours / 24, 1) : '—',
          unit: h.longest_gap_hours != null ? (h.longest_gap_hours < 48 ? tr('h') : tr('days')) : null,
          sub: tr('{n} of {hours} hours or more', { n: fmtNum(h.gaps_total), hours: fmtNum(h.gap_threshold_hours) }),
        },
        {
          label: tr('Invalid readings'), unit: '%',
          value: invalidPct === null ? '—' : invalidPct < 0.1 && h.invalid_readings > 0 ? '<0.1' : fmtNum(invalidPct, 1),
          sub: tr('{n} of {total} readings', { n: fmtNum(h.invalid_readings), total: fmtNum(h.readings_checked) }),
        },
      ],
    }],
  })
  sections.push({
    id: 'kinds', title: tr('What each export covers'), hint: `${fmtDate(h.range_from)} – ${fmtDate(h.range_to)}`,
    blocks: [{
      type: 'rows',
      rows: h.kinds.map((k): Row => ({
        id: k.kind, title: kindLabel(k.kind), value: fmtNum(k.records),
        lines: [KINDS[k.kind]?.file ?? '', k.first_at ? `${fmtDate(k.first_at)} – ${fmtDate(k.last_at)} · ${trn('{n} day', '{n} days', k.days)}` : tr('nothing in this period')].filter(Boolean),
      })),
    }],
    notes: [tr("An export is one kind of file in Mazda's download, recognised by the part of its name shown. For the three kinds of report a record is one report, whatever the number of signals in it.")],
  })
  sections.push({
    id: 'gaps', title: tr('Silences between status reports'), hint: tr('{n} hours or more', { n: fmtNum(h.gap_threshold_hours) }),
    blocks: h.gaps.length ? [{ type: 'rows', rows: h.gaps.map((g): Row => ({ id: g.from_at, title: gapLength(g.hours), lines: [`${fmtDateTime(g.from_at)} → ${fmtDateTime(g.to_at)}`] })) }] : [],
    notes: notes(gapsNote(h), tr(HEALTH_NOTE)),
  })
  if (h.obd_pids.length) {
    sections.push({
      id: 'pids', title: tr('What the trip logs carry'), hint: tr('PIDs the OBD adapter read from this car'),
      blocks: [
        { type: 'rows', rows: h.obd_pids.map((p): Row => ({ id: p.pid, title: p.name ?? p.pid, value: p.unit || null, mono: false, lines: [`${p.pid} · ${trn('{n} drive', '{n} drives', p.trips)} · ${trn('{n} reading', '{n} readings', p.readings)}`] })) },
        ...text(h.obd_unlogged_km != null ? unloggedText(h.obd_unlogged_km) : null),
      ],
      notes: [tr("A PID is a value the car answers through its OBD port; which ones it answers depends on the car. The names are the OBDLink app's.")],
    })
  }
  sections.push({
    id: 'invalid', title: tr('Signals the car flagged Invalid'), hint: tr('of the signals the dashboard reads'),
    blocks: [
      ...text(invalidLine(h)),
      ...(h.invalid.length ? [{ type: 'rows', rows: h.invalid.map((s): Row => ({ id: `${s.source}/${s.signal}`, title: s.signal, mono: true, value: `${fmtNum(s.pct, 1)}%`, lines: [`${kindLabel(s.source)} · ${tr('{n} of {total} readings', { n: fmtNum(s.invalid), total: fmtNum(s.readings) })}`] })) } satisfies Block] : []),
    ],
    notes: [tr("The names are the car's own. Of the status reports only the signals a page reads are counted; the door and alarm reports are counted whole.")],
  })
  return sections
}

// ---------------------------------------------------------------- Trips

/** Neutral inks for the lines of a drive's chart (red and amber mean something here). */
const TRIP_INKS = ['mint', 'steel', 'sand', 'muted'] as const
/** A drive's chart keeps at most this many points a line: enough for a phone's width. */
const MAX_POINTS = 600

const thin = <T,>(list: T[]): T[] => (list.length <= MAX_POINTS ? list : list.filter((_, i) => i % Math.ceil(list.length / MAX_POINTS) === 0))

export async function tripsPage(api: Api, input: { trip?: string; group?: string }, logsOnly: boolean): Promise<Section[]> {
  const { trips } = await read<S['ObdTrips']>(api, 'obd/trips')
  const sections: Section[] = [{
    id: 'intro', title: null,
    blocks: [...text(tr(TRIPS_NOTE), { muted: true }), ...text(logsOnly ? tr(LOGS_ONLY_NOTE) : null, { muted: true })],
  }]
  if (!trips.length) {
    sections.push({ id: 'none', title: null, blocks: text(tr('No trip logs for this car yet. Export a drive from the OBDLink app as a .dlg file, load it on the Mac and make a new data pack.'), { muted: true }) })
    return sections
  }
  const chosen = trips.find((x) => x.trip_id === input.trip) ?? trips[0]
  sections.push({
    id: 'trips', title: tr('Logged drives'), hint: tr('newest first'),
    blocks: [{
      type: 'rows',
      rows: trips.map((x): Row => ({
        id: x.trip_id, title: tripTitle(x), value: localText(x.local), selected: x.trip_id === chosen.trip_id,
        lines: [fuelText(x), warmUp(x), x.stretch_start ? `${tr("Mazda's stretch")}: ${distanceText(x.stretch_km, 1)}, ${fmtConsumption(x.stretch_l_per_100km, 1)} ${consumptionLabel()}` : null].filter((l): l is string => !!l),
        set: { name: 'trip', value: x.trip_id },
      })),
    }],
  })
  const d = await read<S['ObdTripDetail']>(api, 'obd/trip', { trip_id: chosen.trip_id })
  sections.push({
    id: 'drive', title: tripTitle(chosen), hint: `${localText(chosen.local)} – ${chosen.local_until.slice(11, 16)}`,
    blocks: [
      { type: 'figures', figures: figures(chosen).map((f) => ({ label: f.label, value: f.value })) },
      ...text(stretchText(chosen), { muted: true }),
      { type: 'rows', rows: [{ id: 'day', title: tr('Show the day'), link: { page: 'day', arg: chosen.local.slice(0, 10) } }] },
    ],
  })
  const more = moreFigures(d.more)
  if (more.length) sections.push({ id: 'more', title: tr('More from this drive'), hint: tr('what the trip log recorded'), blocks: [{ type: 'figures', figures: more.map((f) => ({ label: f.label, value: f.value })) }] })
  const groups = seriesGroups(d.series)
  const shown = groups.find((g) => g.id === input.group) ?? groups[0]
  if (shown) {
    sections.push({
      id: 'charts', title: null,
      blocks: [
        { type: 'choice', name: 'group', label: tr('Which charts'), options: groups.map((g) => ({ id: g.id, label: g.label })), selected: shown.id },
      ],
    })
    for (const c of shown.charts) {
      sections.push({
        id: `chart-${c.id}`, title: c.label, hint: seriesUnit(c.lines[0].series),
        blocks: [{
          type: 'chart', kind: 'line', x: 'number', xUnit: tr('min'), unit: seriesUnit(c.lines[0].series),
          series: c.lines.map((l, i) => ({ name: l.name, ink: TRIP_INKS[i % TRIP_INKS.length], points: thin(chartPoints(l.series)).map((p) => ({ t: p.minute, v: p.value })) })),
        }],
        notes: notes(c.note),
      })
    }
  }
  const bands = bandRows(d.bands)
  if (bands.length) {
    sections.push({
      id: 'bands', title: tr('By speed'), hint: tr('time, distance and fuel in each speed band'),
      blocks: [{ type: 'rows', rows: bands.map((b): Row => ({ id: String(b.band), title: b.label, value: `${fmtNum(b.pct, 1)}%`, lines: [[b.time, b.band === 0 ? null : b.distance, b.fuel, b.consumption].filter(Boolean).join(' · ')] })) }],
    })
  }
  const pedal = pedalShares(d.pedal)
  if (pedal.length) {
    sections.push({
      id: 'pedal', title: tr('Accelerator pedal'), hint: tr('position as the car reports it, with the engine turning'),
      blocks: [{ type: 'chart', kind: 'bar', x: 'category', unit: '%', fromZero: true, series: [{ name: tr('Accelerator pedal'), ink: 'steel', points: pedal.map((p) => ({ label: p.label, v: p.pct })) }] }],
    })
  }
  if (d.gears.length) {
    sections.push({
      id: 'gears', title: tr('Time in each gear'), hint: tr('while moving'),
      blocks: [{ type: 'chart', kind: 'bar', x: 'category', unit: '%', fromZero: true, series: [{ name: tr('Time in each gear'), ink: 'steel', points: gearShares(d.gears).map((g) => ({ label: String(g.gear), v: g.pct })) }] }],
    })
  } else {
    const estimated = estimatedGears(d.gear_estimate)
    if (estimated.length) {
      sections.push({
        id: 'gears', title: tr('Gears, estimated'), hint: tr('steady driving'),
        blocks: [{ type: 'rows', rows: estimated.map((g): Row => ({ id: g.label, title: g.label, value: `${fmtNum(g.pct, 1)}%`, lines: [g.ratio] })) }],
        notes: [tr(GEAR_ESTIMATE_NOTE)],
      })
    }
  }
  sections.push({
    id: 'pids', title: tr('Every PID in the log'), hint: tr("the app's names, as read"),
    blocks: [{
      type: 'rows',
      rows: d.pids.map((p): Row => ({
        id: p.pid, title: p.name ?? p.pid, value: p.unit || null,
        lines: [`${p.pid} · ${trn('{n} reading', '{n} readings', p.readings)} · ${fmtNum(p.min, 2)} … ${fmtNum(p.median, 2)} … ${fmtNum(p.max, 2)}`],
      })),
    }],
  })
  return sections
}

// ---------------------------------------------------------------- Diagnostics

export async function diagnosticsPage(api: Api, input: { report?: string; compare?: string; all?: string }, obdlinkCar: boolean): Promise<Section[]> {
  const list = await read<S['DiagReportInfo'][]>(api, 'diag/reports')
  if (!list.length) {
    return [{
      id: 'none', title: null,
      blocks: text(obdlinkCar
        ? tr("No OBDLink report for this car yet. Share the app's diagnostic report to the Mac, load it there and make a new data pack.")
        : tr('No diagnostic-tool report for this car yet. Load the tool\'s report on the Mac and make a new data pack.'), { muted: true }),
    }]
  }
  const { report: picked, notFound } = pickReport(list, input.report)
  const r = await read<S['DiagReport']>(api, `diag/reports/${encodeURIComponent(picked!.report_id)}`)
  const s = r.summary
  const failed = r.obd_tests.filter((t) => t.in_range === false).length
  const activeAes = r.aes.filter((a) => a.state && a.state !== 'Not Active').length
  const title = r.info.obdlink
    ? r.info.odometer_km == null
      ? tr('OBDLink report from {date}', { date: fmtDateTime(r.info.taken_at) })
      : tr('OBDLink report from {date} at {distance}', { date: fmtDateTime(r.info.taken_at), distance: fmtDistance(r.info.odometer_km) })
    : tr('Diagnostic tool report from {date} at {distance}', { date: fmtDateTime(r.info.taken_at), distance: fmtDistance(r.info.odometer_km) })
  const others = list.filter((x) => x.report_id !== picked!.report_id)
  // a report by its date and odometer: the web's label adds the file name, too long for a phone
  const reportLabel = (x: S['DiagReportInfo']) => (x.odometer_km == null ? fmtDateTime(x.taken_at) : `${fmtDateTime(x.taken_at)} · ${fmtDistance(x.odometer_km)}`)
  const sections: Section[] = [{
    id: 'intro', title: null,
    blocks: [
      ...text(title),
      ...(list.length > 1 ? [{ type: 'choice', name: 'report', label: tr('Report'), options: list.map((x) => ({ id: x.report_id, label: reportLabel(x) })), selected: picked!.report_id } satisfies Block] : []),
      ...(others.length ? [{ type: 'choice', name: 'compare', label: tr('Compare with'), options: [{ id: '', label: '—' }, ...others.map((x) => ({ id: x.report_id, label: reportLabel(x) }))], selected: others.some((x) => x.report_id === input.compare) ? input.compare! : '' } satisfies Block] : []),
      ...text(notFound ? `${tr('That report is not in the database')}. ${tr('Showing the newest one instead.')}` : null, { tone: 'warn' }),
    ],
  }]
  sections.push({
    id: 'figures', title: null,
    blocks: [{
      type: 'figures',
      figures: r.info.obdlink
        ? [
            { label: tr('Check-engine light'), value: s.mil_on ? tr('on') : tr('off'), sub: tr('{n} confirmed codes', { n: fmtNum(s.confirmed_codes) }), tone: s.mil_on ? 'bad' : null },
            { label: tr('Since codes were cleared'), value: fmtDistance(s.codes_cleared_km, 0, false), unit: distanceLabel(), sub: tr('{n} warm-ups', { n: fmtNum(s.warmups) }) },
            { label: tr('Engine unit voltage'), value: fmtNum(s.module_voltage, 2), unit: 'V', sub: tr('{n} ignition cycles', { n: fmtNum(s.ignition_cycles) }) },
            { label: tr('On-board tests'), value: `${r.obd_tests.length - failed}/${r.obd_tests.length}`, unit: tr('pass'), sub: tr('Mode 6, limits set by the car'), tone: failed > 0 ? 'bad' : null },
          ]
        : [
            { label: tr('Lifetime economy'), value: fmtConsumption(s.lifetime_l_per_100km, 2), unit: consumptionLabel(), sub: tr('{litres} l over {distance}', { litres: fmtNum(s.lifetime_fuel_l, 0), distance: `${fmtDistance(s.lifetime_km, 0, false)} ${distanceLabel()}` }) },
            { label: tr('Since last reset'), value: fmtConsumption(s.recent_l_per_100km, 2), unit: consumptionLabel(), sub: tr('{litres} l over {distance}', { litres: fmtNum(s.recent_fuel_l, 1), distance: `${fmtDistance(s.recent_km, 0, false)} ${distanceLabel()}` }) },
            { label: tr('Engine running'), value: fmtNum(s.engine_hours, 0), unit: 'h', sub: tr('{n} ignition cycles', { n: fmtNum(s.ignition_cycles) }) },
            { label: tr('Emission monitors'), value: `${r.obd_tests.length - failed}/${r.obd_tests.length}`, unit: tr('pass'), sub: tr('{n} of {total} AES active', { n: activeAes, total: r.aes.length }) },
          ],
    }],
  })
  const history = await read<S['DiagHistoryPoint'][]>(api, 'diag/history')
  if (history.length) {
    const economy = history.filter((p) => p.taken_at && p.lifetime_l_per_100km != null)
    sections.push({
      id: 'history', title: tr('Report history'), hint: history.length > 1 ? tr('tap a report to open it') : null,
      blocks: [
        {
          type: 'rows',
          rows: [...history].reverse().map((p): Row => ({
            id: p.report_id, title: fmtDate(p.taken_at), value: fmtDistance(p.odometer_km), selected: p.report_id === picked!.report_id,
            lines: [[isMixed(history) ? tr(reportKind(p)) : null, `${tr('Monitors')} ${p.monitors_passed}/${p.monitors_total}`, `${tr('Faults listed')} ${fmtNum(p.dtcs_listed)}`, p.ignition_cycles != null ? `${tr('Ignitions')} ${fmtNum(p.ignition_cycles)}` : null].filter(Boolean).join(' · ')],
            set: { name: 'report', value: p.report_id },
          })),
        },
        ...(economy.length > 1 ? [{
          type: 'chart', kind: 'line', x: 'time', unit: tr('Lifetime fuel economy ({unit})', { unit: consumptionLabel() }),
          series: [{ name: tr('Lifetime fuel economy ({unit})', { unit: consumptionLabel() }), ink: 'steel', points: economy.map((p) => ({ t: Date.parse(p.taken_at!), v: toConsumption(p.lifetime_l_per_100km) })) }],
        } satisfies Block] : []),
      ],
    })
  }
  const other = others.find((x) => x.report_id === input.compare)
  if (other) {
    const earlierFirst = (other.taken_at ?? '') <= (picked!.taken_at ?? '')
    const [a, b] = earlierFirst ? [other, picked!] : [picked!, other]
    const changedOnly = input.all !== 'true'
    const blocks: Block[] = [{ type: 'toggle', name: 'all', label: tr('only changed values'), on: changedOnly }]
    if (!!a.obdlink !== !!b.obdlink) {
      blocks.push(...text(tr(DIFFERENT_KINDS), { muted: true }))
    } else {
      const deltas = (await read<S['DiagDelta'][]>(api, 'diag/compare', { a: a.report_id, b: b.report_id })).filter((d) => !changedOnly || d.delta !== 0)
      blocks.push(deltas.length
        ? { type: 'rows', rows: deltas.map((d): Row => ({ id: `${d.section}|${d.key}`, title: d.key, mono: true, value: `${d.delta > 0 ? '+' : ''}${fmtNum(d.delta, 2)}`, lines: [`${d.section} · ${fmtNum(d.a, 2, d.unit ?? '')} → ${fmtNum(d.b, 2, d.unit ?? '')}`] })) }
        : { type: 'text', text: tr('No numeric value changed'), muted: true })
    }
    sections.push({ id: 'compare', title: `${fmtDateTime(a.taken_at)} → ${fmtDateTime(b.taken_at)}`, blocks })
  }
  sections.push({
    id: 'tests', title: tr('Emission monitors'), hint: tr('Mode 6 results; a value outside its limits is a failed test'),
    blocks: [{
      type: 'rows',
      rows: r.obd_tests.map((t): Row => ({
        id: `${t.ecu}|${t.obdmid}|${t.test}`, title: r.info.obdlink ? `${t.obdmid} · ${t.test}` : `${t.obdmid}/${t.test}`, mono: true,
        value: `${fmtNum(t.value, 2)}${t.unit ? ` ${t.unit}` : ''}`,
        lines: [`${t.ecu ?? '—'} · ${fmtNum(t.min_value, 2)} … ${fmtNum(t.max_value, 2)}`],
        badge: t.in_range ? { tone: 'ok', text: tr('pass') } : { tone: 'bad', text: tr('out of range') },
      })),
    }],
  })
  sections.push({
    id: 'lists', title: tr('Stored fault lists'), hint: r.info.obdlink ? tr('pending, stored and permanent codes, from the OBDLink report') : tr('from the tool, per control unit'),
    blocks: r.dtc_lists.length
      ? r.dtc_lists.flatMap((g): Block[] => [
          { type: 'text', text: `${g.ecu} · ${g.list_name.replace('_', ' ')} · ${g.dtcs.length}`, muted: true },
          { type: 'chips', chips: g.dtcs.map((d) => ({ text: faultCode(d.dtc_code, d.failure_type) })) },
        ])
      : text(tr('No trouble code listed.'), { muted: true }),
  })
  for (const sec of r.sections.filter((x) => x.items.length > 0)) {
    sections.push({
      id: `sec-${sec.ecu}-${sec.name}`, title: sec.name, hint: `${sec.ecu} · ${sec.items.length}`,
      blocks: [{ type: 'rows', rows: sec.items.map((it): Row => ({ id: it.key, title: it.key, mono: true, value: it.value_num == null ? (it.value ?? 'n/a') : (it.value ?? '') })) }],
    })
  }
  const frames = await read<S['DiagFrame'][]>(api, `diag/reports/${encodeURIComponent(picked!.report_id)}/frames`)
  for (const f of frames) {
    sections.push({
      id: `frame-${f.ecu}-${f.dtc_code}-${f.record_number}`,
      title: `${faultCode(f.dtc_code ?? '', f.failure_type)} ${tr('on {unit}', { unit: f.ecu ?? '' })}`, hint: tr('record {n}', { n: f.record_number ?? '' }),
      blocks: [{ type: 'rows', rows: f.signals.map((sig): Row => ({ id: sig.key, title: sig.key, mono: true, value: sig.value ?? '' })) }],
    })
  }
  return sections
}

// ---------------------------------------------------------------- Compare

/** Another car the native app has a pack of, with its monthly figures over all its data (from the garage's engine). */
export interface OtherCar {
  id: string
  name: string
  data_source?: string | null
  hidden_pages: string[]
  monthly: S['MonthMetrics'][]
}

export async function comparePage(
  api: Api, manifest: Manifest,
  input: { mode?: string; a?: string; b?: string; basis?: string; perday?: string; partial?: string; preset?: string },
  others: OtherCar[],
): Promise<Section[]> {
  const me: OtherCar = {
    id: manifest.model.id, name: manifest.model.name, data_source: manifest.model.data_source, hidden_pages: manifest.model.hidden_pages,
    monthly: await read<S['MonthMetrics'][]>(api, 'trends/monthly'),
  }
  const choices = [me, ...others].filter((c) => c.monthly.length > 0 && !c.hidden_pages.includes('trends'))
  const mode = input.mode === 'periods' || (input.mode !== 'cars' && choices.length < 2) ? 'periods' : 'cars'
  const perDay = input.perday !== '0'
  const head: Block[] = [{ type: 'choice', name: 'mode', label: tr('What to compare'), options: [{ id: 'cars', label: tr('Two cars') }, { id: 'periods', label: tr('Two periods') }], selected: mode }]
  if (mode === 'periods') return [{ id: 'mode', title: null, blocks: head }, ...(await periodsSections(api, manifest, input, perDay))]

  const { a, b } = pickPair(choices, { a: input.a, b: input.b }, me.id)
  const sections: Section[] = [{
    id: 'mode', title: null,
    blocks: [
      ...head,
      ...text(tr('Two cars side by side, month by month. A different car is not a better or a worse one, so this only says higher and lower, and marks every figure that is not fair to compare.'), { muted: true }),
    ],
  }]
  if (!a || !b) {
    sections.push({ id: 'none', title: null, blocks: text(tr('Comparing needs two car models with data.'), { muted: true }) })
    return sections
  }
  const basis: Basis = input.basis === 'all' ? 'all' : 'overlap'
  const includePartial = input.partial === '1'
  const names = { a: shortModelName(a.name), b: shortModelName(b.name) }
  const aligned = alignMonths({ label: names.a, rows: a.monthly }, { label: names.b, rows: b.monthly }, basis, includePartial)
  const currencies = { a: currencyOf(a.monthly), b: currencyOf(b.monthly) }
  sections[0].blocks.push(
    ...text(fedByTripLogs(a) !== fedByTripLogs(b) ? tr(MIXED_SOURCES) : null, { tone: 'warn' }),
    { type: 'choice', name: 'a', label: tr('Car'), options: choices.filter((c) => c.id !== b.id).map((c) => ({ id: c.id, label: c.name })), selected: a.id },
    { type: 'choice', name: 'b', label: tr('Against'), options: choices.filter((c) => c.id !== a.id).map((c) => ({ id: c.id, label: c.name })), selected: b.id },
    { type: 'choice', name: 'basis', label: tr('Months'), options: [{ id: 'overlap', label: tr('Months in common') }, { id: 'all', label: tr('All data') }], selected: basis },
    { type: 'toggle', name: 'perday', label: tr('per day'), on: perDay, whenOn: '', whenOff: '0' },
    { type: 'toggle', name: 'partial', label: tr('incomplete months'), on: includePartial, whenOn: '1', whenOff: '' },
    ...text(`${describeBasis(aligned, basis, includePartial)} ${perDay ? tr('Totals are shown per day, so months of unequal length compare fairly.') : tr('Totals are the average of a month.')}${includePartial ? '' : ` ${tr('Months that are not complete are left out.')}`}`, { muted: true }),
  )
  if (!aligned.length) {
    sections.push({
      id: 'none', title: null,
      blocks: text(includePartial
        ? tr('{a} and {b} have no month in common. Show “All data” to look at each car on its own.', names)
        : tr('{a} and {b} have no complete month in common. Show “All data” to look at each car on its own.', names), { muted: true }),
    })
    return sections
  }
  const metrics = METRICS.filter((d) => !d.money || currencies.a !== null || currencies.b !== null)
  sections.push({
    id: 'metrics', title: null,
    blocks: [{
      type: 'rows',
      rows: metrics.map((def): Row => {
        const c = compareMetric(def, aligned, perDay, basis, currencies)
        const level = COMPARABILITY[def.key]
        const digits = digitsFor(def, perDay)
        const figure = (v: number | null) => (v === null ? tr('no data') : `${fmtNum(v, digits)} ${unitLabel(def, perDay, v, currencies.a ?? currencies.b)}`)
        return {
          id: def.key, title: tr(def.label),
          badge: { tone: level.level === 'comparable' ? 'neutral' : level.level === 'caution' ? 'info' : 'neutral', text: tr(LEVEL_LABEL[level.level]) },
          lines: [
            `${names.a}: ${figure(c.a.value)} · ${names.b}: ${figure(c.b.value)}`,
            `${c.kind === 'ok' && c.direction !== 'flat' ? `${c.direction === 'up' ? '▲' : '▼'} ` : ''}${describeDifference(def, names, c, perDay, currencies.a)}${c.kind !== 'none' ? ` · ${c.a.months === c.b.months ? trn('{n} month', '{n} months', c.a.months) : tr('{a} and {b} months', { a: c.a.months, b: c.b.months })}` : ''}`,
            tr(level.why),
          ],
        }
      }),
    }],
  })
  return sections
}

async function periodsSections(api: Api, manifest: Manifest, input: { preset?: string }, perDay: boolean): Promise<Section[]> {
  const first = manifest.first_data_day
  const last = manifest.last_data_day
  if (!first || !last) return [{ id: 'none', title: null, blocks: text(tr('No data for this car yet.'), { muted: true }) }]
  const presets = periodPresets(first, last)
  const preset = presets.find((p) => p.id === input.preset && p.available) ?? presets.find((p) => p.available) ?? presets[0]
  const [rowsA, rowsB] = [
    await read<S['MonthMetrics'][]>(api, 'trends/monthly', { from: preset.a.from, to: preset.a.to }),
    await read<S['MonthMetrics'][]>(api, 'trends/monthly', { from: preset.b.from, to: preset.b.to }),
  ]
  const names = { a: periodLabel(preset.a), b: periodLabel(preset.b) }
  const currency = currencyOf([...rowsA, ...rowsB])
  const problems = validatePeriods(preset.a, preset.b, first, last)
  const sections: Section[] = [{
    id: 'periods', title: null,
    blocks: [
      ...text(tr('Two periods of {name}. The earlier one comes first, and since it is the same car, the colours say whether a change is good (teal) or bad (red) for that figure.', { name: manifest.model.name }), { muted: true }),
      { type: 'choice', name: 'preset', label: tr('Compare'), options: presets.map((p) => ({ id: p.id, label: p.available ? tr(p.label) : `${tr(p.label)} (${tr('no data then')})` })), selected: preset.id },
      { type: 'toggle', name: 'perday', label: tr('per day'), on: perDay, whenOn: '', whenOff: '0' },
      ...problems.flatMap((p) => text(p, { tone: 'warn' })),
    ],
  }]
  const metrics = METRICS.filter((d) => !d.money || currency !== null)
  sections.push({
    id: 'metrics', title: null,
    blocks: [{
      type: 'rows',
      rows: metrics.map((def): Row => {
        const c = comparePeriods(def, rowsA, rowsB, perDay)
        const digits = digitsFor(def, perDay)
        const figure = (v: number | null) => (v === null ? '–' : `${fmtNum(v, digits)} ${unitLabel(def, perDay, v, currency)}`)
        return {
          id: def.key, title: tr(def.label), tone: c.tone === 'neutral' ? null : TREND_TONE[c.tone],
          lines: [
            `${names.a}: ${figure(c.a.value)}`, `${names.b}: ${figure(c.b.value)}`,
            `${c.kind === 'ok' && c.direction !== 'flat' ? `${c.direction === 'up' ? '▲' : '▼'} ` : ''}${describeDifference(def, names, c, perDay, currency)}`,
          ],
        }
      }),
    }],
  })
  return sections
}

// ---------------------------------------------------------------- Report for the workshop

export interface ReportScreen {
  title: string
  made: string
  sections: Section[]
  footer: string[]
}

/** The web's report (`buildReport`) in blocks, with the same freeze-frame and comeback lines; the app makes the PDF. */
export async function reportPage(api: Api, manifest: Manifest, range: Range, input: Record<string, string | undefined>): Promise<ReportScreen> {
  const include = new Set(SECTION_IDS.filter((id) => input[`off_${id}`] !== 'true'))
  const showVin = input.vin === 'true'
  const report = buildReport({
    car: { id: manifest.model.id, name: manifest.model.name },
    period: range,
    showVin,
    overview: await read<S['Overview']>(api, 'overview', range),
    faults: await read<S['DtcFrequency'][]>(api, 'dtcs/frequency', range),
    carWarnings: await read<S['CarWarnings']>(api, 'status/car-warnings'),
    lamps: await read<S['WarningFlags']>(api, 'status/warning-flags'),
    tireForecast: await read<S['TireForecast']>(api, 'status/tire-forecast'),
    forecast: await read<S['Forecast']>(api, 'forecast'),
    diagnostics: await read<S['DiagHistoryPoint'][]>(api, 'diag/history'),
    service: await read<S['ServiceLog']>(api, 'service-log'),
    alerts: await read<S['Alert'][]>(api, 'alerts', { status: 'new' }),
  }, include)
  const comeback = await read<S['Comeback']>(api, 'dtcs/comeback')
  const options: Section = {
    id: 'options', title: tr('What to include'),
    blocks: [
      ...SECTION_IDS.map((id): Block => ({ type: 'toggle', name: `off_${id}`, label: tr(SECTION_TITLE[id]), on: include.has(id), whenOn: '', whenOff: 'true' })),
      { type: 'toggle', name: 'vin', label: tr('Show the VIN'), on: showVin, whenOn: 'true', whenOff: '' },
    ],
  }
  const sections: Section[] = []
  for (const s of report) {
    const blocks: Block[] = [...(isEmpty(s) && s.empty ? text(s.empty, { muted: true }) : []), ...s.lines.flatMap((l) => text(l))]
    if (s.table) {
      blocks.push({
        type: 'rows',
        rows: s.table.rows.map((row, i): Row => ({
          id: String(i), title: row[0] ?? '',
          lines: row.slice(1).map((cell, j) => (cell ? `${s.table!.head[j + 1]}: ${cell}` : '')).filter(Boolean),
        })),
      })
    }
    const notes: string[] = []
    if (s.faults?.length) {
      for (const f of s.faults.slice(0, 12)) {
        const frames = await read<S['FaultFrameSummary']>(api, 'dtcs/frame-summary', { ecu: f.ecu, dtc_code: f.dtc_code })
        if (frames.frames > 0) {
          blocks.push(...text(`${f.dtc_code} (${f.ecu}): ${hintLine(frames) ?? tr('Nothing stands out in its freeze frames against the other faults.')} ${trn('{n} frame', '{n} frames', frames.frames)}${frames.frames < FEW_FRAMES ? tr(': a hint, not a pattern') : ''}.`))
        }
        const back = comebackOf(comeback, f.ecu, f.dtc_code)
        if (back) blocks.push(...text(`${f.dtc_code} (${f.ecu}): ${comebackReportLine(back, comeback.min_ended)}.`))
      }
      notes.push(
        tr('Freeze frames describe the car at the moment a fault was recorded, set against the frames of its other faults; they do not say what caused it.'),
        tr('Read-outs happen only when the car is read, so a fault may have come back before the read-out that lists it again.'),
      )
    }
    sections.push({ id: s.id, title: s.title, blocks, notes })
  }
  return {
    title: tr('{name}: report for the workshop', { name: manifest.model.name }),
    made: tr('Made on {date}', { date: fmtDate(new Date().toISOString()) }),
    sections: [options, ...sections],
    footer: REPORT_FOOTER.map((l) => tr(l)),
  }
}
