/**
 * Trip logs of an OBD adapter (port of `api/obd.py`, PLAN.md M74): every logged drive and one drive's readings.
 * Both are states (a log is often newer than Mazda's latest export, which the periods count from). The SQL is
 * the Python route's: keep the two identical. A pack made before M74 has empty trip-log tables (`OBD_DDL`).
 */
import type { Con } from './db'
import type { Handler } from './context'
import type { DateRange } from './dates'
import { HttpError, pick } from './http'
import { OBD_BAND, OBD_GEAR, OBD_GEAR_GROUP, OBD_MAP_CELL, OBD_PEDAL_BIN, OBD_PID, OBD_PID_STATS, OBD_TRIP, OBD_TRIP_MORE } from './shapes'

/** The series drawn as charts, in this order (CHART_PIDS in api/obd.py; M78: grouped on the page). */
const CHART_PIDS = [
  '01.0D', '01.0C', '01.49',
  '01.05', '01.5C', '01.04', 'power_kw', 'boost_asked_kpa', 'boost_kpa', '01.46', '01.0F', '01.77.1', '01.0E',
  '01.5E', 'fuel_lh', '01.06', '01.07',
  '01.5B', '01.9A.4', '01.42', 'adapter_voltage',
  '01.3C', '01.78.1', '01.78.2', '01.78.3', '01.78.4', '01.83.1', '01.83.2',
  '01.8B.6', '01.7A.1', '01.69.1', '01.69.2',
]
const DERIVED = ['power_kw', 'boost_asked_kpa', 'boost_kpa', 'fuel_lh']
const READ_PIDS = CHART_PIDS.filter((p) => !DERIVED.includes(p)).map((p) => `'${p}'`).join(', ')

/** Every point of one drive's charts, the trip id bound five times: the text of SERIES_SQL in api/obd.py. */
const SERIES_SQL = `
WITH raw AS (
    SELECT r.pid, r.t_s, r.frame, r.value FROM obd_readings r WHERE r.trip_id = ? AND r.pid IN (${READ_PIDS})
    UNION ALL
    SELECT 'power_kw', t_s, frame, round(power_kw, 2) FROM v_obd_frame_values WHERE trip_id = ? AND power_kw IS NOT NULL
    UNION ALL
    SELECT 'boost_kpa', t_s, frame, round(boost_kpa, 1) FROM v_obd_frame_values WHERE trip_id = ? AND boost_kpa IS NOT NULL
    UNION ALL
    SELECT 'boost_asked_kpa', t_s, frame, round(boost_asked_kpa, 1) FROM v_obd_frame_values
    WHERE trip_id = ? AND boost_asked_kpa IS NOT NULL
    UNION ALL
    SELECT 'fuel_lh', t_s, frame, round(fuel_lh, 3) FROM v_obd_frame_values
    WHERE trip_id = ? AND fuel_lh IS NOT NULL AND NOT has_rate
), pts AS (
    SELECT pid, t_s, frame, value FROM (
        SELECT *, min(t_s) FILTER (WHERE value > 0) OVER (PARTITION BY pid) AS woke,
               min(t_s) OVER (PARTITION BY pid) AS began FROM raw)
    WHERE pid NOT IN ('01.83.1', '01.83.2') OR t_s > woke OR woke = began
), moving AS (
    SELECT pid FROM pts GROUP BY pid HAVING min(value) < max(value) AND (pid NOT IN ('boost_kpa', 'boost_asked_kpa') OR max(value) > 5)
)
SELECT pts.pid, p.name, p.unit, pts.t_s, pts.value FROM pts LEFT JOIN obd_pids p ON p.pid = pts.pid
WHERE pts.pid IN (SELECT pid FROM moving) ORDER BY pts.pid, pts.t_s, pts.frame
`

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
  const points = await con.rows(SERIES_SQL, [tripId, tripId, tripId, tripId, tripId])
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
  const one = 'WHERE trip_id = ? '
  const [more] = await con.rows('SELECT * EXCLUDE (trip_id) FROM v_obd_trip_more ' + one, [tripId])
  const bands = await con.rows('SELECT band, seconds, km, litres, has_fuel FROM v_obd_speed_bands ' + one + 'ORDER BY band', [tripId])
  const engineMap = await con.rows('SELECT rpm_from, load_from, seconds FROM v_obd_engine_map ' + one + 'ORDER BY rpm_from, load_from', [tripId])
  const pedal = await con.rows('SELECT pedal_from, seconds FROM v_obd_pedal ' + one + 'ORDER BY pedal_from', [tripId])
  const estimate = await con.rows('SELECT k, kmh_per_1000rpm, seconds, clear FROM v_obd_gear_estimate ' + one + 'ORDER BY k', [tripId])
  return {
    trip: pick(found[0], OBD_TRIP),
    series: CHART_PIDS.filter((pid) => series.has(pid)).map((pid) => series.get(pid)),
    gears: gears.map((r) => pick(r, OBD_GEAR)),
    pids: pids.map((r) => pick(r, OBD_PID_STATS)),
    more: pick(more, OBD_TRIP_MORE),
    bands: bands.map((r) => pick(r, OBD_BAND)),
    engine_map: engineMap.map((r) => pick(r, OBD_MAP_CELL)),
    pedal: pedal.map((r) => pick(r, OBD_PEDAL_BIN)),
    gear_estimate: estimate.map((r) => pick(r, OBD_GEAR_GROUP)),
  }
}

/** M80: the km driven between the period's logged drives that no log saw (Data health); null without PID 01.31. */
export async function obdUnlogged(con: Con, rng: DateRange): Promise<number | null> {
  const { sql: where, params } = rng.clause('start_utc', 'AND')
  const [row] = await con.rows(`SELECT round(sum(unlogged_km), 1) AS km FROM v_obd_gaps WHERE true ${where}`, params)
  return (row?.km as number | null) ?? null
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
