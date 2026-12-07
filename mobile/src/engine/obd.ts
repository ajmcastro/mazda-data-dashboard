/**
 * Trip logs of an OBD adapter (port of `api/obd.py`, PLAN.md M74): every logged drive and one drive's readings.
 * Both are states (a log is often newer than Mazda's latest export, which the periods count from). The SQL is
 * the Python route's: keep the two identical. A pack made before M74 has empty trip-log tables (`OBD_DDL`).
 */
import type { Con } from './db'
import type { Handler } from './context'
import type { DateRange } from './dates'
import { HttpError, pick } from './http'
import { OBD_GEAR, OBD_PID, OBD_PID_STATS, OBD_TRIP } from './shapes'

/** The PIDs drawn as charts, in this order (CHART_PIDS in api/obd.py). */
const CHART_PIDS = ['01.0D', '01.0C', '01.05', '01.5E', '01.42', 'adapter_voltage', '01.5B']

const TRIP =
  "SELECT s.*, strftime(t.started_local, '%Y-%m-%d %H:%M') AS local, " +
  "strftime(t.ended_local, '%Y-%m-%d %H:%M') AS local_until, " +
  'x.stretch_start, x.stretch_end, x.stretch_km, x.stretch_l_per_100km, x.stretch_fuel_l, x.stretch_trips ' +
  'FROM v_obd_trip_summary s JOIN v_obd_trips t ON t.trip_id = s.trip_id ' +
  'LEFT JOIN v_obd_trip_stretch x ON x.trip_id = s.trip_id '

export const obdTrips: Handler = async ({ con }) => {
  const trips = await con.rows(TRIP + 'ORDER BY s.start_utc DESC, s.trip_id')
  return { trips: trips.map((r) => pick(r, OBD_TRIP)) }
}

export const obdTrip: Handler = async ({ con, q }) => {
  const tripId = q.required('trip_id')
  const found = await con.rows(TRIP + 'WHERE s.trip_id = ?', [tripId])
  if (!found.length) throw new HttpError(404, `No trip ${tripId}`)
  const marks = CHART_PIDS.map(() => '?').join(', ')
  const points = await con.rows(
    'SELECT r.pid, p.name, p.unit, r.t_s, r.value FROM obd_readings r ' +
      'LEFT JOIN obd_pids p ON p.pid = r.pid ' +
      `WHERE r.trip_id = ? AND r.pid IN (${marks}) ORDER BY r.pid, r.t_s, r.frame`,
    [tripId, ...CHART_PIDS],
  )
  const series = new Map<string, { pid: string; name: unknown; unit: unknown; points: { t_s: unknown; value: unknown }[] }>()
  for (const p of points) {
    const pid = p.pid as string
    if (!series.has(pid)) series.set(pid, { pid, name: p.name ?? null, unit: p.unit ?? null, points: [] })
    series.get(pid)!.points.push({ t_s: p.t_s, value: p.value })
  }
  const gears = await con.rows(
    'SELECT CAST(gear AS INTEGER) AS gear, round(sum(dt)) AS seconds FROM v_obd_frames ' +
      'WHERE trip_id = ? AND speed_kmh > 0 AND gear > 0 AND dt IS NOT NULL ' +
      'GROUP BY 1 ORDER BY 1',
    [tripId],
  )
  const pids = await con.rows(
    'SELECT r.pid, any_value(p.name) AS name, any_value(p.unit) AS unit, count(*) AS readings, ' +
      'round(min(r.value), 3) AS min, round(median(r.value), 3) AS median, round(max(r.value), 3) AS max ' +
      'FROM obd_readings r LEFT JOIN obd_pids p ON p.pid = r.pid WHERE r.trip_id = ? ' +
      'GROUP BY r.pid ORDER BY r.pid',
    [tripId],
  )
  return {
    trip: pick(found[0], OBD_TRIP),
    series: CHART_PIDS.filter((pid) => series.has(pid)).map((pid) => series.get(pid)),
    gears: gears.map((r) => pick(r, OBD_GEAR)),
    pids: pids.map((r) => pick(r, OBD_PID_STATS)),
  }
}

/** The PIDs the period's trip logs carry (Data health). */
export async function obdPids(con: Con, rng: DateRange): Promise<Record<string, unknown>[]> {
  const { sql: where, params } = rng.clause('t.start_utc', 'AND')
  const rows = await con.rows(
    'SELECT r.pid, any_value(p.name) AS name, any_value(p.unit) AS unit, ' +
      'count(DISTINCT r.trip_id) AS trips, count(*) AS readings ' +
      'FROM obd_readings r JOIN v_obd_trips t ON t.trip_id = r.trip_id ' +
      `LEFT JOIN obd_pids p ON p.pid = r.pid WHERE true ${where} GROUP BY r.pid ORDER BY r.pid`,
    params,
  )
  return rows.map((r) => pick(r, OBD_PID))
}
