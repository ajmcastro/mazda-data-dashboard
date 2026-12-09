// The map panel of a drive on the Trips page (PLAN.md M79, the Mac only). It asks the Mac for the route (the GPS
// read from the drive's trip log now, never stored), lets the reader choose what colours the line, and loads the
// map itself lazily (map/RouteMap.tsx, the only file with the map libraries). The phone's build replaces this whole
// file with a stub (mobile/vite.config.ts), so the phone never asks for a route or carries the map.

import { lazy, Suspense, useMemo, useState } from 'react'
import { tr } from '../i18n'
import { useObdRoute } from '../api/hooks'
import type { ObdSeries } from '../api/types'
import { NO_MAP_FILE, NO_ROUTE, colouring, engineStops, pieces, routeNote } from '../route'
import { Panel } from './ui'

const RouteMap = lazy(() => import('../map/RouteMap'))

export interface RouteMapBoxProps {
  tripId: string
  series: ObdSeries[]
  hoverT: number | null
  onHover: (t: number | null) => void
}

export function RouteMapBox({ tripId, series, hoverT, onHover }: RouteMapBoxProps) {
  const query = useObdRoute(tripId)
  const speed = series.find((s) => s.pid === '01.0D')
  const [by, setBy] = useState<string>(speed ? '01.0D' : (series[0]?.pid ?? ''))
  const [hasMap, setHasMap] = useState<boolean | null>(null)
  const chosen = series.find((s) => s.pid === by) ?? speed ?? series[0]
  const route = query.data?.points
  const view = useMemo(() => {
    if (!route || !chosen) return null
    const c = colouring(route, chosen)
    return { colour: c, pieces: pieces(route, c.bands), stops: engineStops(route, speed, series.find((s) => s.pid === '01.0C')) }
  }, [route, chosen, speed, series])

  if (query.isPending) return null
  if (query.isError || !route || !route.length) {
    return (
      <Panel title={tr('Map')} className="mt">
        <div className="muted">{tr(NO_ROUTE)}</div>
      </Panel>
    )
  }
  return (
    <Panel
      title={tr('Map')}
      hint={view ? `${view.colour.label}${view.colour.unit ? ` (${view.colour.unit})` : ''}` : undefined}
      className="mt"
    >
      {series.length > 1 && (
        <label className="route-colour">
          <span className="muted">{tr('Colour the route by')}</span>{' '}
          <select value={chosen?.pid ?? ''} onChange={(e) => setBy(e.target.value)}>
            {series.map((s) => (
              <option key={s.pid} value={s.pid}>
                {colouring([], s).label}
              </option>
            ))}
          </select>
        </label>
      )}
      <Suspense fallback={<div className="route-map skeleton" aria-busy="true" />}>
        {view && (
          <RouteMap key={chosen?.pid} route={route} pieces={view.pieces} stops={view.stops} hoverT={hoverT} onHover={onHover} onMapFile={setHasMap} />
        )}
      </Suspense>
      {view && (
        <div className="route-legend">
          {view.colour.legend.map((l) => (
            <span key={l.band} className={`route-band b${l.band}`}>{l.label}</span>
          ))}
          <span className="muted">{tr('● start · ○ end · small dots: the engine stopped while standing')}</span>
        </div>
      )}
      {hasMap === false && <p className="muted note">{tr(NO_MAP_FILE)}</p>}
      {query.data && <p className="muted note">{routeNote(query.data)}</p>}
    </Panel>
  )
}
