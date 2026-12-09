// The line that says where a car's figures come from, on every page but Trips, for a car fed by its trip logs
// (PLAN.md M80). Shared by both apps.
import { useLocation } from 'react-router-dom'
import { tr } from '../i18n'
import { useCurrentModel } from '../model'
import { TRIP_LOG_SOURCE, fedByTripLogs } from '../obd'

const NOT_ON = ['/trips', '/import', '/more', '/data']

export function SourceNote() {
  const { model } = useCurrentModel()
  const { pathname } = useLocation()
  if (!fedByTripLogs(model) || NOT_ON.includes(pathname)) return null
  return <p className="muted source-note">{tr(TRIP_LOG_SOURCE)}</p>
}
