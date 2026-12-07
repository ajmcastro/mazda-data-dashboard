import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { Link, useSearchParams } from 'react-router-dom'
import { t, tr } from '../i18n'
import { useObdTrip, useObdTrips } from '../api/hooks'
import type { ObdPidStats, ObdSeries, ObdTrip } from '../api/types'
import { ChartTip, DataTable, Panel, QueryState, type Column } from '../components/ui'
import { ANIMATE, fmtNum } from '../lib'
import { useCurrentModel } from '../model'
import { useDayHref } from '../range'
import { TRIPS_NOTE, chartPoints, figures, fuelText, gearShares, localText, seriesDigits, seriesLabel, seriesUnit, stretchText, tripTitle, warmUp } from '../obd'
import { consumptionLabel, distanceText, fmtConsumption } from '../units'

const axis = { stroke: 'var(--muted)', fontSize: 11, fontFamily: 'var(--mono)' }

/** Drives logged with an OBD adapter (PLAN.md M74): every log of this car, and one drive in detail. */
export default function Trips() {
  const query = useObdTrips()
  const [params, setParams] = useSearchParams()
  const { id } = useCurrentModel()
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

function TripDetail({ trip }: { trip: ObdTrip }) {
  const query = useObdTrip(trip.trip_id)
  const dayHref = useDayHref()
  const pidColumns: Column<ObdPidStats>[] = [
    { key: 'pid', header: tr('PID'), sort: (p) => p.pid, render: (p) => <span className="mono">{p.pid}</span> },
    { key: 'name', header: tr('Name'), sort: (p) => p.name ?? '', render: (p) => p.name ?? '—' },
    { key: 'unit', header: tr('Unit'), render: (p) => p.unit || '—' },
    { key: 'n', header: tr('Readings'), num: true, sort: (p) => p.readings, render: (p) => fmtNum(p.readings) },
    { key: 'min', header: tr('Lowest'), num: true, render: (p) => fmtNum(p.min, 2) },
    { key: 'median', header: tr('Middle'), num: true, render: (p) => fmtNum(p.median, 2) },
    { key: 'max', header: tr('Highest'), num: true, render: (p) => fmtNum(p.max, 2) },
  ]
  return (
    <>
      <Panel title={tripTitle(trip)} hint={`${localText(trip.local)} – ${trip.local_until.slice(11, 16)}`} className="mt">
        <dl className="trip-figures">
          {figures(trip).map((f) => (
            <div key={f.label}>
              <dt>{f.label}</dt>
              <dd>{f.value}</dd>
            </div>
          ))}
        </dl>
        <p className="muted note">
          {stretchText(trip)} <Link to={dayHref(trip.local.slice(0, 10))}>{tr('Show the day')}</Link>
        </p>
      </Panel>
      <QueryState query={query}>
        {query.data && (
          <>
            <div className="trip-charts mt">
              {query.data.series.map((s) => (
                <SeriesChart key={s.pid} series={s} />
              ))}
            </div>
            {query.data.gears.length > 0 && (
              <Panel title={tr('Time in each gear')} hint={tr('while moving')} className="mt">
                <div className="gear-bars">
                  {gearShares(query.data.gears).map((g) => (
                    <div key={g.gear} className="gear-bar">
                      <span className="mono">{g.gear}</span>
                      <span className="gear-track"><span style={{ width: `${g.pct}%` }} /></span>
                      <span className="mono muted">{fmtNum(g.pct, 1)}%</span>
                    </div>
                  ))}
                </div>
              </Panel>
            )}
            <Panel title={tr('Every PID in the log')} hint={tr("the app's names, as read")} className="mt">
              <DataTable rows={query.data.pids} columns={pidColumns} rowKey={(p) => p.pid} />
            </Panel>
          </>
        )}
      </QueryState>
    </>
  )
}

function SeriesChart({ series }: { series: ObdSeries }) {
  const unit = seriesUnit(series)
  const data = chartPoints(series)
  return (
    <Panel title={seriesLabel(series)} hint={unit}>
      <ResponsiveContainer width="100%" height={160}>
        <LineChart data={data} margin={{ top: 6, right: 18, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="minute" type="number" domain={['dataMin', 'dataMax']} tickFormatter={(v: number) => tr('{n} min', { n: Math.round(v) })} minTickGap={30} {...axis} />
          <YAxis dataKey="value" type="number" domain={['auto', 'auto']} width={48} tickFormatter={(v: number) => fmtNum(v, seriesDigits(series))} {...axis} />
          <Tooltip content={<ChartTip fmtLabel={(v) => tr('{n} min', { n: fmtNum(Number(v), 1) })} />} />
          <Line type="linear" dataKey="value" name={seriesLabel(series)} stroke="var(--teal)" strokeWidth={1.5} dot={false} isAnimationActive={ANIMATE} />
        </LineChart>
      </ResponsiveContainer>
    </Panel>
  )
}
