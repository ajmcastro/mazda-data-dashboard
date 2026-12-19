import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { t, tr } from '../i18n'
import { useObdTrip, useObdTrips } from '../api/hooks'
import type { ObdMapCell, ObdPidStats, ObdTrip } from '../api/types'
import { RouteMapBox } from '../components/RouteMapBox'
import { ChartTip, DataTable, Panel, QueryState, type Column } from '../components/ui'
import { ANIMATE, fmtNum, isLogsOnly } from '../lib'
import { useCurrentModel } from '../model'
import { useDayHref } from '../range'
import { GEAR_ESTIMATE_NOTE, LOGS_ONLY_NOTE, TRIPS_NOTE, bandRows, chartPoints, chartRows, engineGrid, estimatedGears, figures, fuelText, gearShares, localText, moreFigures, pedalShares, seriesDigits, seriesGroups, seriesUnit, stretchText, tripTitle, warmUp, type ChartGroup, type Figure, type TripChart } from '../obd'
import { valueAt } from '../route'
import { consumptionLabel, distanceText, fmtConsumption } from '../units'

const axis = { stroke: 'var(--muted)', fontSize: 11, fontFamily: 'var(--mono)' }

/** Drives logged with an OBD adapter (PLAN.md M74): every log of this car, and one drive in detail. */
export default function Trips() {
  const query = useObdTrips()
  const [params, setParams] = useSearchParams()
  const { id, model } = useCurrentModel()
  const trips = query.data?.trips ?? []
  const chosen = trips.find((x) => x.trip_id === params.get('trip')) ?? trips[0]
  const choose = (trip: ObdTrip) =>
    setParams((p) => {
      p.set('trip', trip.trip_id)
      return p
    })
  const columns: Column<ObdTrip>[] = [
    { key: 'start', header: tr('Started'), sort: (x) => x.start_utc, render: (x) => <span className="mono">{localText(x.local)}</span> },
    { key: 'drive', header: tr('Drive'), sort: (x) => x.km ?? -1, render: (x) => tripTitle(x) },
    { key: 'fuel', header: tr('Fuel used'), sort: (x) => x.litres ?? -1, render: (x) => fuelText(x) ?? '—' },
    { key: 'coolant', header: tr('Coolant'), render: (x) => warmUp(x) ?? '—' },
    {
      key: 'mazda', header: tr("Mazda's stretch"), sort: (x) => x.stretch_km ?? -1,
      render: (x) => (x.stretch_start ? `${distanceText(x.stretch_km, 1)}, ${fmtConsumption(x.stretch_l_per_100km, 1)} ${consumptionLabel()}` : tr('not yet')),
    },
  ]
  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('page.trips')}</h1>
          <p>{tr(TRIPS_NOTE)}</p>
        </div>
      </div>
      {isLogsOnly(model) && <div className="caveat">{tr(LOGS_ONLY_NOTE)}</div>}
      <QueryState query={query}>
        {trips.length === 0 ? (
          <Panel>
            <div className="state">
              {tr('No trip logs for this car yet. Export a drive from the OBDLink app as a .dlg file and load it on the Mac: put it in the data folder of {model} and run make ingest, or drop it on the Import page.', { model: id })}
            </div>
          </Panel>
        ) : (
          <>
            <Panel title={tr('Logged drives')} hint={tr('newest first')}>
              <DataTable rows={trips} columns={columns} rowKey={(x) => x.trip_id} selected={chosen?.trip_id} onSelect={choose} />
            </Panel>
            {chosen && <TripDetail key={chosen.trip_id} trip={chosen} />}
          </>
        )}
      </QueryState>
    </>
  )
}

function Figures({ list }: { list: Figure[] }) {
  return (
    <dl className="trip-figures">
      {list.map((f) => (
        <div key={f.label}>
          <dt>{f.label}</dt>
          <dd>{f.value}</dd>
        </div>
      ))}
    </dl>
  )
}

function Bars({ rows }: { rows: { key: string | number; label: string; pct: number; note?: string }[] }) {
  return (
    <div className="gear-bars">
      {rows.map((r) => (
        <div key={r.key} className="gear-bar wide">
          <span className="mono">{r.label}</span>
          <span className="gear-track"><span style={{ width: `${r.pct}%` }} /></span>
          <span className="mono muted">{fmtNum(r.pct, 1)}%</span>
          {r.note && <span className="muted gear-note">{r.note}</span>}
        </div>
      ))}
    </div>
  )
}

function TripDetail({ trip }: { trip: ObdTrip }) {
  const query = useObdTrip(trip.trip_id)
  const dayHref = useDayHref()
  const [group, setGroup] = useState<ChartGroup>('drive')
  const [hoverT, setHoverT] = useState<number | null>(null) // the moment the map and the charts point at (M79)
  const pidColumns: Column<ObdPidStats>[] = [
    { key: 'pid', header: tr('PID'), sort: (p) => p.pid, render: (p) => <span className="mono">{p.pid}</span> },
    { key: 'name', header: tr('Name'), sort: (p) => p.name ?? '', render: (p) => p.name ?? '—' },
    { key: 'unit', header: tr('Unit'), render: (p) => p.unit || '—' },
    { key: 'n', header: tr('Readings'), num: true, sort: (p) => p.readings, render: (p) => fmtNum(p.readings) },
    { key: 'min', header: tr('Lowest'), num: true, render: (p) => fmtNum(p.min, 2) },
    { key: 'median', header: tr('Middle'), num: true, render: (p) => fmtNum(p.median, 2) },
    { key: 'max', header: tr('Highest'), num: true, render: (p) => fmtNum(p.max, 2) },
  ]
  const d = query.data
  const groups = useMemo(() => (d ? seriesGroups(d.series) : []), [d])
  const shown = groups.find((g) => g.id === group) ?? groups[0]
  const more = d ? moreFigures(d.more) : []
  const bands = d ? bandRows(d.bands) : []
  const pedal = d ? pedalShares(d.pedal) : []
  const estimated = d && d.gears.length === 0 ? estimatedGears(d.gear_estimate) : []
  return (
    <>
      <Panel title={tripTitle(trip)} hint={`${localText(trip.local)} – ${trip.local_until.slice(11, 16)}`} className="mt">
        <Figures list={figures(trip)} />
        <p className="muted note">
          {stretchText(trip)} <Link to={dayHref(trip.local.slice(0, 10))}>{tr('Show the day')}</Link>
        </p>
      </Panel>
      <QueryState query={query}>
        {d && (
          <>
            {more.length > 0 && (
              <Panel title={tr('More from this drive')} hint={tr('what the trip log recorded')} className="mt">
                <Figures list={more} />
              </Panel>
            )}
            <RouteMapBox tripId={trip.trip_id} series={d.series} hoverT={hoverT} onHover={setHoverT} />
            {shown && (
              <>
                <div className="theme-toggle trip-groups mt" role="group" aria-label={tr('Which charts')}>
                  {groups.map((g) => (
                    <button key={g.id} type="button" aria-pressed={g.id === shown.id} onClick={() => setGroup(g.id)}>{g.label}</button>
                  ))}
                </div>
                <div className="trip-charts mt">
                  {shown.charts.map((c) => (
                    <TripLines key={c.id} chart={c} minutes={trip.duration_s / 60} hoverT={hoverT} onHover={setHoverT} />
                  ))}
                </div>
              </>
            )}
            {bands.length > 0 && (
              <Panel title={tr('By speed')} hint={tr('time, distance and fuel in each speed band')} className="mt">
                <Bars
                  rows={bands.map((b) => ({
                    key: b.band,
                    label: b.label,
                    pct: b.pct,
                    note: [b.time, b.band === 0 ? null : b.distance, b.fuel, b.consumption].filter(Boolean).join(' · '),
                  }))}
                />
              </Panel>
            )}
            {d.engine_map.length > 0 && (
              <Panel title={tr('Engine speed and load')} hint={tr('share of the time with the engine turning')} className="mt">
                <EngineMap cells={d.engine_map} />
              </Panel>
            )}
            {pedal.length > 0 && (
              <Panel title={tr('Accelerator pedal')} hint={tr('position as the car reports it, with the engine turning')} className="mt">
                <Bars rows={pedal.map((p) => ({ key: p.label, label: p.label, pct: p.pct }))} />
              </Panel>
            )}
            {d.gears.length > 0 && (
              <Panel title={tr('Time in each gear')} hint={tr('while moving')} className="mt">
                <Bars rows={gearShares(d.gears).map((g) => ({ key: g.gear, label: String(g.gear), pct: g.pct }))} />
              </Panel>
            )}
            {estimated.length > 0 && (
              <Panel title={tr('Gears, estimated')} hint={tr('steady driving')} className="mt">
                <Bars rows={estimated.map((g) => ({ key: g.label, label: g.label, pct: g.pct, note: g.ratio }))} />
                <p className="muted note">{tr(GEAR_ESTIMATE_NOTE)}</p>
              </Panel>
            )}
            <Panel title={tr('Every PID in the log')} hint={tr("the app's names, as read")} className="mt">
              <DataTable rows={d.pids} columns={pidColumns} rowKey={(p) => p.pid} />
            </Panel>
          </>
        )}
      </QueryState>
    </>
  )
}

/** Time at each engine speed and load, as a grid of cells shaded by their share (neutral tones). */
function EngineMap({ cells }: { cells: ObdMapCell[] }) {
  const { rpms, loads, share } = engineGrid(cells)
  const top = Math.max(...cells.map((c) => share(c.rpm_from, c.load_from)))
  const cw = 34
  const ch = 18
  const left = 44
  const bottom = 22
  const width = left + rpms.length * cw
  const height = loads.length * ch + bottom
  return (
    <div className="engine-map">
      <svg viewBox={`0 0 ${width} ${height}`} style={{ maxWidth: `${Math.round(width * 1.6)}px` }} role="img" aria-label={tr('Engine speed and load')}>
        {loads.map((l, row) => (
          <g key={l}>
            <text x={left - 6} y={row * ch + ch / 2 + 4} textAnchor="end" className="map-axis">{`${l}%`}</text>
            {rpms.map((r, col) => {
              const v = share(r, l)
              return (
                <rect key={r} x={left + col * cw + 1} y={row * ch + 1} width={cw - 2} height={ch - 2} rx={2}
                  fill={v > 0 ? 'var(--teal)' : 'var(--grid)'} fillOpacity={v > 0 ? 0.15 + (0.85 * v) / top : 0.5}>
                  <title>{tr('{rpm} rpm, load {load} %: {pct} % of the time', { rpm: r, load: l, pct: fmtNum(100 * v, 1) })}</title>
                </rect>
              )
            })}
          </g>
        ))}
        {rpms.map((r, col) => (
          <text key={r} x={left + col * cw + cw / 2} y={height - 6} textAnchor="middle" className="map-axis">{col % 2 === 0 ? String(r) : ''}</text>
        ))}
      </svg>
      <p className="muted note">{tr('Columns: engine speed in steps of 500 rpm. Rows: engine load in steps of 10 %. Darker: more of the time.')}</p>
    </div>
  )
}

/** How the lines of one chart differ: colour and dash, neutral tones only (red and amber mean something here). */
const LINES = [
  { stroke: 'var(--teal)', dash: undefined },
  { stroke: 'var(--steel)', dash: '6 3' },
  { stroke: 'var(--text)', dash: '2 3' },
  { stroke: 'var(--muted)', dash: undefined },
]

/** One chart of the drive, with one line or several that share a unit (M84). */
function TripLines({ chart, minutes, hoverT, onHover }: { chart: TripChart; minutes: number; hoverT: number | null; onHover: (t: number | null) => void }) {
  const first = chart.lines[0].series
  const digits = seriesDigits(first)
  const lines = chart.lines.map((l, i) => ({ ...l, ...LINES[i % LINES.length] }))
  const rows = useMemo(() => chartRows(chart), [chart])
  const points = useMemo(() => chart.lines.map((l) => chartPoints(l.series).map((p) => ({ t_s: p.minute, value: p.value }))), [chart])
  return (
    <Panel title={chart.label} hint={seriesUnit(first)}>
      <ResponsiveContainer width="100%" height={160}>
        <LineChart
          data={rows}
          margin={{ top: 6, right: 18, bottom: 0, left: 0 }}
          onMouseMove={(state) => {
            const label = state?.activeLabel
            if (label !== undefined && label !== null) onHover(Number(label) * 60)
          }}
          onMouseLeave={() => onHover(null)}
        >
          <CartesianGrid vertical={false} />
          <XAxis dataKey="minute" type="number" domain={[0, Math.ceil(minutes)]} tickFormatter={(v: number) => tr('{n} min', { n: Math.round(v) })} minTickGap={30} {...axis} />
          <YAxis type="number" domain={['auto', 'auto']} width={48} tickFormatter={(v: number) => fmtNum(v, digits)} {...axis} />
          <Tooltip
            content={({ active, label }) => (
              <ChartTip
                active={active}
                label={label}
                fmtLabel={(v) => tr('{n} min', { n: fmtNum(Number(v), 1) })}
                // every line's value at that moment: its last reading, as the lines are not read at the same instant
                payload={lines.flatMap((l, i) =>
                  points[i].length && Number(label) >= points[i][0].t_s ? [{ name: l.name, color: l.stroke, value: valueAt(points[i], Number(label)) ?? undefined }] : [],
                )}
              />
            )}
          />
          {hoverT !== null && <ReferenceLine x={Math.round((hoverT / 60) * 100) / 100} stroke="var(--muted)" strokeDasharray="3 3" />}
          {lines.map((l) => (
            <Line key={l.series.pid} type="linear" dataKey={(row: Record<string, number>) => row[l.series.pid]} name={l.name} stroke={l.stroke} strokeDasharray={l.dash} strokeWidth={1.5} dot={false} connectNulls isAnimationActive={ANIMATE} />
          ))}
        </LineChart>
      </ResponsiveContainer>
      {lines.length > 1 && (
        <ul className="line-legend">
          {lines.map((l) => (
            <li key={l.series.pid}>
              <svg width="22" height="4" aria-hidden="true"><line x1="0" x2="22" y1="2" y2="2" stroke={l.stroke} strokeWidth="2" strokeDasharray={l.dash} /></svg>
              {l.name}
            </li>
          ))}
        </ul>
      )}
      {chart.note && <p className="muted note">{chart.note}</p>}
    </Panel>
  )
}
