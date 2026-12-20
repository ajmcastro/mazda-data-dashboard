import { FROM_TRIP_LOGS, fedByTripLogs } from '../obd'
import { t, tr } from '../i18n'
import { useGarageOf } from '../api/hooks'
import type { Garage as GarageCard, ModelBody } from '../api/types'
import { CarProfileBox } from '../components/CarProfileBox'
import { Panel } from '../components/ui'
import { FUEL_CAUTION, LOGS_ONLY_CARD, alertsLabel, tripsBlock, costBlock, faultsLabel, fuelBlock, oilLine, staleNote } from '../garage'
import { oilWhen } from '../forecast'
import { unconfirmedLabel } from '../unconfirmed'
import { fmtAgo, fmtDate, fmtNum } from '../lib'
import { distanceLabel, fmtDistance } from '../units'
import { useCurrentModel, useSwitchModel } from '../model'

type Car = { id: string; name: string; platform?: string | null; body?: ModelBody | null; data_source?: string | null }

function Figure({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="garage-figure">
      <div className="muted cmp-name">{label}</div>
      <div className="garage-value">{value}</div>
      {sub && <div className="muted garage-sub">{sub}</div>}
    </div>
  )
}

function Card({ car, shown }: { car: Car; shown: boolean }) {
  const query = useGarageOf(car.id)
  const switchTo = useSwitchModel()
  const g: GarageCard | undefined = query.data
  const open = () => switchTo(car.id, '/')
  const stale = g?.has_data ? staleNote(g.last_reading_at) : null
  const fuel = g?.has_data ? fuelBlock(g) : null
  const cost = g?.has_data ? costBlock(g) : null
  const trips = g ? tripsBlock(g) : null

  return (
    <article className={`panel garage-card${shown ? ' shown' : ''}`} aria-label={car.name}>
      <div className="metric-head">
        <h3>{car.name}</h3>
        <span className="muted mono">
          {fedByTripLogs(car) && <span className="badge info">{tr(FROM_TRIP_LOGS)}</span>} {g?.vin ? `VIN …${g.vin.slice(-6)}` : ''}
        </span>
      </div>
      {query.isPending ? (
        <div className="skeleton" aria-busy="true" />
      ) : g && !g.has_data && trips ? (
        // a car known only from its trip logs (M75): its logs, apart, and nothing made up for the rest
        <>
          <CarProfileBox body={car.body} name={car.name} />
          <div className="caveat garage-stale">{tr(LOGS_ONLY_CARD)}</div>
          <div className="garage-figures">
            <Figure label={tr('Trip logs')} value={trips.value} sub={trips.sub} />
          </div>
          <button type="button" onClick={() => switchTo(car.id, '/trips')}>
            {tr('Show {car}', { car: car.name })}
          </button>
        </>
      ) : !g || !g.has_data ? (
        <div className="state">{query.isError ? (query.error as Error).message : tr('No data for this car yet.')}</div>
      ) : (
        <>
          <CarProfileBox body={car.body} name={car.name} />
          <div className="garage-badges">
            <span className={`badge ${g.alerts_new > 0 ? 'warning' : 'info'}`}>{alertsLabel(g.alerts_new)}</span>
            <span className={`badge ${g.active_faults > 0 ? 'critical' : 'info'}`}>{faultsLabel(g.active_faults)}</span>
            {g.unconfirmed_faults > 0 && <span className="badge dim">{unconfirmedLabel(g.unconfirmed_faults)}</span>}
            {g.car_warnings_on.map((label) => (
              <span key={label} className="badge critical" title={tr('One of the car\'s own warning flags is on')}>
                {tr('car warning: {label}', { label: tr(label) })}
              </span>
            ))}
          </div>
          {stale && <div className="caveat garage-stale">{stale}</div>}
          <div className="garage-figures">
            <Figure label={tr('Odometer')} value={`${fmtDistance(g.odometer_km, 0, false)} ${distanceLabel()}`} sub={g.odometer_at ? tr('as of {at}', { at: fmtDate(g.odometer_at) }) : undefined} />
            <Figure
              label={tr('Last 30 days')}
              value={`${fmtDistance(g.km_last_30_days, 0, false)} ${distanceLabel()}`}
              sub={g.from_day && g.to_day ? `${fmtDate(g.from_day)} – ${fmtDate(g.to_day)}` : undefined}
            />
            {fuel && <Figure label={tr('Fuel used, last 30 days')} value={fuel.value} sub={fuel.sub} />}
            {cost && <Figure label={tr('Fuel cost, last 30 days')} value={cost.value} sub={cost.sub} />}
            <Figure label={tr('Fuel level')} value={`${fmtNum(g.fuel_level_pct)} %`} sub={g.range_km != null ? tr('range ≈ {n} {unit}', { n: fmtDistance(g.range_km, 0, false), unit: distanceLabel() }) : undefined} />
            <Figure label={tr('Next oil change')} value={oilLine(g)} sub={oilWhen(g) ?? (g.oil_read_at ? tr('as reported {date}', { date: fmtDate(g.oil_read_at) }) : undefined)} />
            <Figure label={tr('Last reading')} value={fmtAgo(g.last_reading_at)} />
            {trips && <Figure label={tr('Trip logs')} value={trips.value} sub={trips.sub} />}
          </div>
          <button type="button" onClick={open}>
            {shown ? tr('Open the overview') : tr('Show {car}', { car: car.name })}
          </button>
        </>
      )}
    </article>
  )
}

export default function Garage() {
  const { models, id: current } = useCurrentModel()
  const cars = models.filter((m) => m.has_data)
  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('page.garage')}</h1>
          <p>
            {tr("The headline figures of every car at a glance. The distance is for the 30 days up to each car's newest data; alerts, faults, the oil countdown and the car's own warnings are the latest.")}
          </p>
          <p className="muted garage-caution">{tr(FUEL_CAUTION)}</p>
        </div>
      </div>
      {cars.length === 0 ? (
        <Panel>
          <div className="state">{tr('No car has data yet.')}</div>
        </Panel>
      ) : (
        <div className="cards">
          {cars.map((m) => (
            <Card key={m.id} car={m} shown={m.id === current} />
          ))}
        </div>
      )}
    </>
  )
}
