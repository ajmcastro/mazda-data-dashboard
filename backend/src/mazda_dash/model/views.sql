-- Domain views. All timestamps are naive UTC. Recreated by `make model`.

CREATE OR REPLACE MACRO hex2int(s) AS
    (instr('0123456789ABCDEF', upper(substr(s, 1, 1))) - 1) * 16
    + (instr('0123456789ABCDEF', upper(substr(s, 2, 1))) - 1);

-- ---------------------------------------------------------------- warnings
CREATE OR REPLACE VIEW v_warnings AS
SELECT w.transaction_id, w.triggered_at, w.copied_at, w.odometer_km,
       c.code,
       coalesce(r.title, 'Unknown warning ' || c.code) AS title,
       coalesce(r.severity, 'unknown') AS severity,
       r.category,
       r.title IS NOT NULL AS known
FROM warning_codes c
JOIN warning_events w USING (transaction_id)
LEFT JOIN ref_warning_codes r ON r.code = c.code;

CREATE OR REPLACE VIEW v_warning_frequency AS
SELECT code, any_value(title) AS title, any_value(severity) AS severity,
       bool_or(known) AS known,
       count(*) AS events,
       round(100.0 * count(*) / (SELECT count(*) FROM warning_events), 1) AS pct_of_events,
       count(DISTINCT CAST(triggered_at AS DATE)) AS days_seen,
       min(triggered_at) AS first_seen, max(triggered_at) AS last_seen
FROM v_warnings
GROUP BY code;

-- ------------------------------------------------------- warning episodes (M63)
-- An EPISODE is a run of warning moments with no silence longer than ref_settings.warning_episode_minutes
-- (default 10) between two of them; its codes are the distinct codes raised in it. Episodes are numbered
-- from the oldest. A code present in 90% or more of all episodes (from 10 episodes on) is COMMON: it is
-- left out of the grouping, or it would make every episode look alike. The rest of an episode's codes is its
-- `set_key`. PATTERNS are found by mode seeking over the distinct sets: each set points to the most frequent
-- set that is alike (Jaccard similarity 0.6 or more; ties: fewer codes, then the key), itself included, and
-- follows those pointers to a set that points to itself (its mode). Every set with the same mode is one
-- pattern. Unlike linking every similar pair (which chains everything into one group) this keeps patterns
-- built around the sets that recur most. Deterministic: no random start, a tie-breaker everywhere. An episode
-- with only common codes has the empty set, a pattern of its own. Patterns are numbered from the one with
-- the most episodes (all of the data, not a period). Hints only: never the meaning of a code.
CREATE OR REPLACE VIEW v_warning_episode_sets AS
WITH cfg AS (
    SELECT coalesce(try_cast(max(value) FILTER (WHERE key = 'warning_episode_minutes') AS INTEGER), 10) AS gap
    FROM ref_settings
), moments AS (
    SELECT DISTINCT triggered_at FROM v_warnings WHERE triggered_at IS NOT NULL
), starts AS (
    SELECT m.triggered_at,
           CASE WHEN lag(m.triggered_at) OVER w IS NULL
                  OR date_diff('second', lag(m.triggered_at) OVER w, m.triggered_at) > 60 * cfg.gap
                THEN 1 ELSE 0 END AS is_start
    FROM moments m CROSS JOIN cfg WINDOW w AS (ORDER BY m.triggered_at)
), numbered AS (
    SELECT triggered_at, sum(is_start) OVER (ORDER BY triggered_at) AS episode FROM starts
), episodes AS (
    SELECT n.episode, min(n.triggered_at) AS start_at, max(n.triggered_at) AS end_at,
           count(DISTINCT n.triggered_at) AS moments, count(*) AS events,
           list_sort(list(DISTINCT w.code)) AS codes
    FROM numbered n JOIN v_warnings w ON w.triggered_at = n.triggered_at
    GROUP BY n.episode
), total AS (
    SELECT count(*) AS n FROM episodes
), common AS (
    SELECT u.code
    FROM (SELECT unnest(codes) AS code FROM episodes) u CROSS JOIN total t
    GROUP BY u.code, t.n
    HAVING t.n >= 10 AND count(*) >= 0.9 * t.n
), kept AS (
    SELECT u.episode, list_sort(list(u.code)) AS codes
    FROM (SELECT episode, unnest(codes) AS code FROM episodes) u
    WHERE u.code NOT IN (SELECT code FROM common)
    GROUP BY u.episode
)
SELECT e.episode, e.start_at, e.end_at, e.moments, e.events, e.codes,
       coalesce(k.codes, CAST([] AS VARCHAR[])) AS set_codes,
       coalesce(array_to_string(k.codes, ','), '') AS set_key
FROM episodes e LEFT JOIN kept k USING (episode);

CREATE OR REPLACE VIEW v_warning_set_modes AS
WITH RECURSIVE sets AS (
    SELECT set_key, any_value(set_codes) AS set_codes, count(*) AS episodes
    FROM v_warning_episode_sets WHERE set_key <> '' GROUP BY set_key
), ranked AS (
    SELECT *, row_number() OVER (ORDER BY episodes DESC, len(set_codes), set_key) AS set_rank FROM sets
), up AS (
    SELECT a.set_key, arg_min(b.set_key, b.set_rank) AS up_key
    FROM ranked a JOIN ranked b
      ON len(list_intersect(a.set_codes, b.set_codes)) >= 0.6 * len(list_distinct(list_concat(a.set_codes, b.set_codes)))
    GROUP BY a.set_key
), climb(set_key, node, step) AS (
    SELECT set_key, up_key, 1 FROM up
    UNION ALL
    SELECT c.set_key, u.up_key, c.step + 1 FROM climb c JOIN up u ON u.set_key = c.node WHERE u.up_key <> c.node
)
SELECT set_key, arg_max(node, step) AS mode_key FROM climb GROUP BY set_key
UNION ALL
SELECT '', '';

CREATE OR REPLACE VIEW v_warning_episodes AS
WITH grouped AS (
    SELECT e.*, m.mode_key FROM v_warning_episode_sets e JOIN v_warning_set_modes m USING (set_key)
), patterns AS (
    SELECT mode_key, row_number() OVER (ORDER BY count(*) DESC, mode_key) AS pattern
    FROM grouped GROUP BY mode_key
)
SELECT g.episode, g.start_at, g.end_at, g.moments, g.events, g.codes, g.set_key, p.pattern, g.mode_key
FROM grouped g JOIN patterns p USING (mode_key);

-- Each pattern's codes over all its episodes: `role` = 'core' (in 80% or more of them), 'sometimes', or
-- 'common' for a code left out of the grouping (listed under every pattern it appears in).
CREATE OR REPLACE VIEW v_warning_pattern_codes AS
WITH sizes AS (
    SELECT pattern, count(*) AS episodes FROM v_warning_episodes GROUP BY pattern
), common AS (
    SELECT DISTINCT u.code
    FROM (SELECT unnest(codes) AS code, set_key FROM v_warning_episodes) u
    WHERE NOT list_contains(string_split(u.set_key, ','), u.code)
), counts AS (
    SELECT e.pattern, u.code, count(*) AS episodes_with
    FROM v_warning_episodes e, unnest(e.codes) AS u(code)
    GROUP BY e.pattern, u.code
)
SELECT c.pattern, c.code, c.episodes_with, s.episodes,
       round(100.0 * c.episodes_with / s.episodes, 1) AS pct,
       CASE WHEN c.code IN (SELECT code FROM common) THEN 'common'
            WHEN c.episodes_with >= 0.8 * s.episodes THEN 'core' ELSE 'sometimes' END AS role
FROM counts c JOIN sizes s USING (pattern);

-- ------------------------------------------------------------ OBD trip logs (M74)
-- Drives logged with an OBD adapter (obd_trips / obd_readings, loaded from the OBDLink app's .dlg files). The
-- file's times are the car's LOCAL time: one timezone() call turns them into UTC (as v_tire_snapshots). A
-- reading's time is the drive's UTC start plus its seconds from the start. PIDs are named '01.<pid>'
-- (the column is `pid`, never `signal`, so they are never taken for Mazda's signals).
CREATE OR REPLACE VIEW v_obd_trips AS
WITH c AS (SELECT coalesce(max(value) FILTER (WHERE key = 'car_timezone'), 'UTC') AS zone FROM ref_settings)
SELECT t.trip_id, t.vin, t.source_file, t.started_local, t.ended_local,
       make_timestamp(epoch_us(timezone(c.zone, t.started_local))) AS start_utc,
       make_timestamp(epoch_us(timezone(c.zone, t.ended_local))) AS end_utc,
       round((epoch_us(t.ended_local) - epoch_us(t.started_local)) / 1000000.0, 1) AS duration_s,
       t.app_km, t.app_fuel_l, t.app_idle_s, t.signals
FROM obd_trips t CROSS JOIN c;

-- M80: the distance driven between two logged drives that no log saw: the rise of PID 01.31 (distance since the
-- diagnostic codes were cleared, which counts every km) from the end of one drive to the start of the next. NULL
-- for the first drive, a drive without 01.31, or across a fall of the counter (codes cleared).
CREATE OR REPLACE VIEW v_obd_gaps AS
WITH c AS (
    SELECT t.trip_id, t.start_utc,
           arg_min(r.value, r.t_s) FILTER (WHERE r.pid = '01.31') AS c_start,
           arg_max(r.value, r.t_s) FILTER (WHERE r.pid = '01.31') AS c_end
    FROM v_obd_trips t LEFT JOIN obd_readings r ON r.trip_id = t.trip_id AND r.pid = '01.31'
    GROUP BY t.trip_id, t.start_utc
), g AS (SELECT *, lag(c_end) OVER (ORDER BY start_utc, trip_id) AS before FROM c)
SELECT trip_id, start_utc, CASE WHEN c_start >= before THEN c_start - before END AS unlogged_km
FROM g;

-- One row per pass of the adapter over its PIDs (`frame`), with the speed, engine speed, fuel rate and gear of
-- that pass; a value missing from a pass is the last one read before it in the drive. `dt` = seconds to the
-- next pass, NULL across a silence of more than 30 s (the log paused) or after the last pass.
CREATE OR REPLACE VIEW v_obd_frames AS
WITH f AS (
    SELECT trip_id, frame, min(t_s) AS t_s,
           max(value) FILTER (WHERE pid = '01.0D') AS speed,
           max(value) FILTER (WHERE pid = '01.0C') AS rpm,
           max(value) FILTER (WHERE pid = '01.A4.1') AS gear
    FROM obd_readings GROUP BY trip_id, frame
), g AS (
    SELECT trip_id, frame, t_s,
           last_value(speed IGNORE NULLS) OVER w AS speed_kmh,
           last_value(rpm IGNORE NULLS) OVER w AS rpm,
           last_value(gear IGNORE NULLS) OVER w AS gear,
           lead(t_s) OVER (PARTITION BY trip_id ORDER BY t_s, frame) - t_s AS gap
    FROM f
    WINDOW w AS (PARTITION BY trip_id ORDER BY t_s, frame ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)
)
SELECT trip_id, frame, t_s, speed_kmh, rpm, gear, CASE WHEN gap <= 30 THEN gap END AS dt
FROM g;

-- What one drive's log says: distance (the odometer PID, else the speed over time), litres from the fuel rate
-- PID (trapezoids between readings, not across a silence of more than 30 s), time standing with the engine
-- running and with it stopped, coolant at start and end and when it first reached 80 C (NULL when it started
-- at 80 or more, or never got there), the lowest adapter voltage in the first minute (the start), the median
-- voltage of the engine's control module, the mild-hybrid battery's charge at start and end and the median
-- long-term fuel trim. A figure whose PIDs the car does not send is NULL.
CREATE OR REPLACE VIEW v_obd_trip_summary AS
WITH r AS (SELECT trip_id, pid, t_s, value FROM obd_readings),
fuel AS (
    SELECT trip_id, sum((value + prev) / 2 * (t_s - prev_t) / 3600) AS litres
    FROM (SELECT trip_id, t_s, value, lag(value) OVER w AS prev, lag(t_s) OVER w AS prev_t
          FROM r WHERE pid = '01.5E' WINDOW w AS (PARTITION BY trip_id ORDER BY t_s))
    WHERE prev IS NOT NULL AND t_s - prev_t <= 30
    GROUP BY trip_id
),
-- M76: a car that sends no fuel rate (the MX-5) has its litres estimated from the mass air flow (g/s): petrol
-- burnt at the commanded equivalence ratio (01.44, the last one read; 1 when not sent) of a stoichiometric
-- 14.7:1, at 745 g per litre. Same trapezoids and gaps as the fuel rate.
air AS (
    SELECT trip_id, sum((value + prev) / 2 * (t_s - prev_t) / 3600) AS litres
    FROM (SELECT trip_id, t_s, value, lag(value) OVER w AS prev, lag(t_s) OVER w AS prev_t
          FROM (SELECT trip_id, t_s,
                       maf * 3600 / (14.7 * CASE WHEN ratio > 0 THEN ratio ELSE 1 END * 745) AS value
                FROM (SELECT trip_id, pid, t_s, value AS maf,
                             last_value(CASE WHEN pid = '01.44' THEN value END IGNORE NULLS) OVER (
                                 PARTITION BY trip_id ORDER BY t_s, pid
                                 ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS ratio
                      FROM r WHERE pid IN ('01.10', '01.44'))
                WHERE pid = '01.10')
          WINDOW w AS (PARTITION BY trip_id ORDER BY t_s))
    WHERE prev IS NOT NULL AND t_s - prev_t <= 30
    GROUP BY trip_id
),
frames AS (
    SELECT trip_id,
           sum(speed_kmh * dt) / 3600 AS speed_km,
           sum(dt) FILTER (WHERE speed_kmh = 0 AND rpm > 0) AS idle_s,
           sum(dt) FILTER (WHERE speed_kmh = 0 AND rpm = 0) AS engine_off_s,
           sum(dt) FILTER (WHERE speed_kmh > 0) AS moving_s
    FROM v_obd_frames GROUP BY trip_id
),
p AS (
    SELECT trip_id,
           count(*) AS readings,
           arg_min(value, t_s) FILTER (WHERE pid = '01.A6') AS odo_start,
           arg_max(value, t_s) FILTER (WHERE pid = '01.A6') AS odo_end,
           max(value) FILTER (WHERE pid = '01.0D') AS max_speed_kmh,
           arg_min(value, t_s) FILTER (WHERE pid = '01.05') AS coolant_start_c,
           arg_max(value, t_s) FILTER (WHERE pid = '01.05') AS coolant_end_c,
           min(t_s) FILTER (WHERE pid = '01.05' AND value >= 80) AS warm_at_s,
           -- M78: only when the adapter's voltage moves during the drive (some logs hold one fixed value)
           CASE WHEN min(value) FILTER (WHERE pid = 'adapter_voltage')
                     < max(value) FILTER (WHERE pid = 'adapter_voltage')
                THEN min(value) FILTER (WHERE pid = 'adapter_voltage' AND t_s <= 60) END AS start_voltage_min,
           median(value) FILTER (WHERE pid = '01.42') AS module_voltage_median,
           arg_min(value, t_s) FILTER (WHERE pid = '01.5B') AS hybrid_soc_start,
           arg_max(value, t_s) FILTER (WHERE pid = '01.5B') AS hybrid_soc_end,
           median(value) FILTER (WHERE pid = '01.07') AS ltft_median,
           count(*) FILTER (WHERE pid = '01.5E') AS fuel_rate_readings,
           count(*) FILTER (WHERE pid = '01.10') AS air_flow_readings
    FROM r GROUP BY trip_id
),
s AS (
    SELECT t.*, p.readings, p.odo_start, p.odo_end, p.max_speed_kmh, p.coolant_start_c, p.coolant_end_c,
           p.warm_at_s, p.start_voltage_min, p.module_voltage_median, p.hybrid_soc_start, p.hybrid_soc_end,
           p.ltft_median, f.speed_km, f.idle_s, f.engine_off_s, f.moving_s,
           CASE WHEN p.fuel_rate_readings > 1 THEN coalesce(fu.litres, 0)
                WHEN p.air_flow_readings > 1 THEN coalesce(ai.litres, 0) END AS litres,
           CASE WHEN p.fuel_rate_readings > 1 THEN 'fuel_rate'
                WHEN p.air_flow_readings > 1 THEN 'air_flow' END AS fuel_from,
           CASE WHEN p.odo_end >= p.odo_start AND p.odo_end - p.odo_start > 0 THEN p.odo_end - p.odo_start
                ELSE f.speed_km END AS km_raw,
           CASE WHEN p.odo_end >= p.odo_start AND p.odo_end - p.odo_start > 0 THEN 'odometer'
                WHEN f.speed_km IS NOT NULL THEN 'speed' END AS km_from
    FROM v_obd_trips t
    LEFT JOIN p ON p.trip_id = t.trip_id
    LEFT JOIN frames f ON f.trip_id = t.trip_id
    LEFT JOIN fuel fu ON fu.trip_id = t.trip_id
    LEFT JOIN air ai ON ai.trip_id = t.trip_id
)
SELECT trip_id, vin, source_file, start_utc, end_utc, duration_s, signals, coalesce(readings, 0) AS readings,
       round(odo_start, 1) AS odometer_start_km, round(odo_end, 1) AS odometer_end_km,
       round(km_raw, 2) AS km, km_from,
       round(litres, 3) AS litres, fuel_from,
       CASE WHEN km_raw >= 1 AND litres IS NOT NULL THEN round(100 * litres / km_raw, 1) END AS l_per_100km,
       round(idle_s) AS idle_s, round(engine_off_s) AS engine_off_s, round(moving_s) AS moving_s,
       CASE WHEN moving_s > 0 THEN round(km_raw / (moving_s / 3600), 1) END AS moving_speed_kmh,
       round(max_speed_kmh) AS max_speed_kmh,
       round(coolant_start_c) AS coolant_start_c, round(coolant_end_c) AS coolant_end_c,
       CASE WHEN coolant_start_c < 80 THEN round(warm_at_s) END AS warm_after_s,
       round(start_voltage_min, 2) AS start_voltage_min, round(module_voltage_median, 2) AS module_voltage_median,
       round(hybrid_soc_start, 1) AS hybrid_soc_start, round(hybrid_soc_end, 1) AS hybrid_soc_end,
       round(ltft_median, 2) AS ltft_median,
       round(app_km, 2) AS app_km, round(app_fuel_l, 3) AS app_fuel_l, round(app_idle_s) AS app_idle_s
FROM s;

-- ---- M78: more from the trip logs. One row per pass of the adapter with the values a figure needs, the last
-- one read carried forward (as v_obd_frames does for speed, RPM and gear), and three values worked out from them:
--   fuel_lh   l/h: the fuel rate PID when the drive has one, else from the mass air flow (as v_obd_trip_summary)
--   power_kw  (actual - friction torque %) x the car's reference torque x RPM: the car's own torque values
--   boost_kpa the manifold pressure above the barometric one (01.87.1, else 01.0B)
CREATE OR REPLACE VIEW v_obd_frame_values AS
WITH f AS (
    SELECT trip_id, frame,
           max(value) FILTER (WHERE pid = '01.5E') AS fuel_rate,
           max(value) FILTER (WHERE pid = '01.10') AS maf,
           max(value) FILTER (WHERE pid = '01.44') AS ratio,
           max(value) FILTER (WHERE pid = '01.04') AS load,
           max(value) FILTER (WHERE pid = '01.49') AS pedal,
           max(value) FILTER (WHERE pid = '01.03') AS fuel_status,
           max(value) FILTER (WHERE pid = '01.62') AS torque,
           max(value) FILTER (WHERE pid = '01.8E') AS friction,
           max(value) FILTER (WHERE pid = '01.63') AS ref_torque,
           max(value) FILTER (WHERE pid = '01.9A.4') AS current,
           max(value) FILTER (WHERE pid = '01.87.1') AS map_a,
           max(value) FILTER (WHERE pid = '01.0B') AS map_b,
           max(value) FILTER (WHERE pid = '01.70.1') AS map_asked,
           max(value) FILTER (WHERE pid = '01.33') AS baro
    FROM obd_readings GROUP BY trip_id, frame
), c AS (
    SELECT v.trip_id, v.frame, v.t_s, v.speed_kmh, v.rpm, v.dt,
           lead(v.speed_kmh) OVER o AS next_speed,
           count(f.fuel_rate) OVER (PARTITION BY v.trip_id) > 0 AS has_rate,
           last_value(f.fuel_rate IGNORE NULLS) OVER w AS fuel_rate,
           last_value(f.maf IGNORE NULLS) OVER w AS maf,
           last_value(f.ratio IGNORE NULLS) OVER w AS ratio,
           last_value(f.load IGNORE NULLS) OVER w AS load,
           last_value(f.pedal IGNORE NULLS) OVER w AS pedal,
           last_value(f.fuel_status IGNORE NULLS) OVER w AS fuel_status,
           last_value(f.torque IGNORE NULLS) OVER w AS torque,
           last_value(f.friction IGNORE NULLS) OVER w AS friction,
           last_value(f.ref_torque IGNORE NULLS) OVER w AS ref_torque,
           last_value(f.current IGNORE NULLS) OVER w AS current_a,
           last_value(coalesce(f.map_a, f.map_b) IGNORE NULLS) OVER w AS map_kpa,
           last_value(f.map_asked IGNORE NULLS) OVER w AS map_asked_kpa,
           last_value(f.baro IGNORE NULLS) OVER w AS baro_kpa
    FROM v_obd_frames v JOIN f ON f.trip_id = v.trip_id AND f.frame = v.frame
    WINDOW w AS (PARTITION BY v.trip_id ORDER BY v.t_s, v.frame ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW),
           o AS (PARTITION BY v.trip_id ORDER BY v.t_s, v.frame)
)
SELECT trip_id, frame, t_s, speed_kmh, rpm, dt, next_speed, load, pedal, fuel_status, current_a,
       CASE WHEN has_rate THEN fuel_rate
            WHEN maf IS NOT NULL THEN maf * 3600 / (14.7 * CASE WHEN ratio > 0 THEN ratio ELSE 1 END * 745) END
           AS fuel_lh,
       has_rate,
       CASE WHEN torque IS NOT NULL AND ref_torque > 0 AND rpm IS NOT NULL
            THEN greatest(0, (torque - coalesce(friction, 0)) / 100 * ref_torque * rpm * 2 * pi() / 60 / 1000) END
           AS power_kw,
       CASE WHEN map_kpa IS NOT NULL AND baro_kpa IS NOT NULL THEN map_kpa - baro_kpa END AS boost_kpa,
       CASE WHEN map_asked_kpa IS NOT NULL AND baro_kpa IS NOT NULL THEN map_asked_kpa - baro_kpa END AS boost_asked_kpa
FROM c;

-- The drive by speed band: time, distance and litres (from the passes, so a band's litres may differ from the
-- drive's total by a few hundredths). Band 0 = standing.
CREATE OR REPLACE VIEW v_obd_speed_bands AS
SELECT trip_id,
       CASE WHEN speed_kmh = 0 THEN 0 WHEN speed_kmh < 30 THEN 1 WHEN speed_kmh < 60 THEN 2
            WHEN speed_kmh < 90 THEN 3 ELSE 4 END AS band,
       round(sum(dt)) AS seconds,
       round(sum(speed_kmh * dt) / 3600, 2) AS km,
       round(sum(fuel_lh * dt) / 3600, 3) AS litres,
       count(fuel_lh) > 0 AS has_fuel
FROM v_obd_frame_values
WHERE dt IS NOT NULL AND speed_kmh IS NOT NULL
GROUP BY ALL;

-- Time with the engine turning at each engine speed (500 rpm steps) and load (10 % steps).
CREATE OR REPLACE VIEW v_obd_engine_map AS
SELECT trip_id, CAST(floor(rpm / 500) * 500 AS INTEGER) AS rpm_from,
       CAST(least(90, floor(load / 10) * 10) AS INTEGER) AS load_from, round(sum(dt)) AS seconds
FROM v_obd_frame_values
WHERE dt IS NOT NULL AND rpm > 0 AND load IS NOT NULL
GROUP BY ALL;

-- Time at each accelerator pedal position as the car reports it (5-point steps; the sensor never reads 0).
CREATE OR REPLACE VIEW v_obd_pedal AS
SELECT trip_id, CAST(floor(pedal / 5) * 5 AS INTEGER) AS pedal_from, round(sum(dt)) AS seconds
FROM v_obd_frame_values
WHERE dt IS NOT NULL AND rpm > 0 AND pedal IS NOT NULL
GROUP BY ALL;

-- A car that does not report its gear (the MX-5): the ratio of speed to engine speed while driving steadily, in
-- bins 4 % wide; a bin holding the most of its neighbourhood (two bins either side), with 3 % of the steady
-- passes and 5 at least, is a group (a gear, estimated), and a weaker group within three bins of a stronger one
-- is dropped. Each steady pass goes to the group within two bins. `clear` = two groups or more holding 70 % of
-- the steady time. Never for a car that reports its gear.
CREATE OR REPLACE VIEW v_obd_gear_estimate AS
WITH s AS (
    SELECT f.trip_id, f.dt, round(ln(f.speed_kmh * 1000 / f.rpm) / 0.04) AS bin
    FROM (SELECT *, lag(speed_kmh) OVER (PARTITION BY trip_id ORDER BY t_s, frame) AS prev FROM v_obd_frame_values) f
    WHERE f.dt IS NOT NULL AND f.speed_kmh >= 10 AND f.rpm >= 900
      AND abs(f.next_speed - f.speed_kmh) <= 3 AND abs(f.speed_kmh - f.prev) <= 3
      AND NOT EXISTS (SELECT 1 FROM obd_readings g WHERE g.trip_id = f.trip_id AND g.pid = '01.A4.1')
), h AS (
    SELECT trip_id, bin, count(*) AS n, sum(dt) AS secs,
           sum(count(*)) OVER (PARTITION BY trip_id) AS total
    FROM s GROUP BY trip_id, bin
), raw AS (
    SELECT trip_id, bin, n FROM (
        SELECT *, max(n) OVER (PARTITION BY trip_id ORDER BY bin RANGE BETWEEN 2 PRECEDING AND 2 FOLLOWING) AS around
        FROM h)
    WHERE n = around AND n >= 5 AND n >= 0.03 * total
), peaks AS (
    SELECT a.trip_id, a.bin FROM raw a
    WHERE NOT EXISTS (SELECT 1 FROM raw b WHERE b.trip_id = a.trip_id AND b.bin <> a.bin AND abs(b.bin - a.bin) <= 3
                      AND (b.n > a.n OR (b.n = a.n AND b.bin < a.bin)))
), g AS (
    SELECT p.trip_id, p.bin, sum(s.dt) AS secs
    FROM peaks p JOIN s ON s.trip_id = p.trip_id AND abs(s.bin - p.bin) <= 2
    GROUP BY p.trip_id, p.bin
), t AS (SELECT trip_id, sum(dt) AS steady FROM s GROUP BY trip_id)
SELECT g.trip_id, CAST(row_number() OVER (PARTITION BY g.trip_id ORDER BY g.bin) AS INTEGER) AS k,
       round(exp(g.bin * 0.04), 1) AS kmh_per_1000rpm, round(g.secs) AS seconds,
       count(*) OVER (PARTITION BY g.trip_id) >= 2
           AND sum(g.secs) OVER (PARTITION BY g.trip_id) >= 0.7 * t.steady AS clear
FROM g JOIN t USING (trip_id);

-- One drive's further figures (M78); each NULL when the car did not send what it needs.
CREATE OR REPLACE VIEW v_obd_trip_more AS
WITH fv AS (
    SELECT trip_id,
           round(sum(fuel_lh * dt) FILTER (WHERE speed_kmh = 0) / 3600, 3) AS litres_standing,
           round(sum(fuel_lh * dt) FILTER (WHERE speed_kmh > 0) / 3600, 3) AS litres_moving,
           round(sum(dt) FILTER (WHERE speed_kmh > 0 AND next_speed < speed_kmh)) AS slowing_s,
           round(sum(dt) FILTER (WHERE speed_kmh > 0 AND next_speed < speed_kmh AND (
               (has_rate AND fuel_lh = 0) OR (NOT has_rate AND fuel_status = 4)))) AS fuel_cut_s,
           bool_or(has_rate) OR bool_or(fuel_status IS NOT NULL) AS fuel_cut_known,
           round(max(power_kw), 1) AS power_max_kw,
           round(sum(current_a * dt) FILTER (WHERE current_a > 0) / 3600, 2) AS ah_positive,
           round(-sum(current_a * dt) FILTER (WHERE current_a < 0) / 3600, 2) AS ah_negative,
           round(median(current_a) FILTER (WHERE speed_kmh > 0 AND next_speed < speed_kmh - 3), 1) AS current_slowing_a,
           round(median(current_a) FILTER (WHERE next_speed > speed_kmh + 3), 1) AS current_speeding_up_a,
           round(max(boost_kpa), 1) AS boost_max_kpa
    FROM v_obd_frame_values GROUP BY trip_id  -- a pass without a duration adds nothing to a sum
), p AS (
    SELECT trip_id,
           arg_min(value, t_s) FILTER (WHERE pid = '01.8B.6') AS dpf_start,
           arg_max(value, t_s) FILTER (WHERE pid = '01.8B.6') AS dpf_end,
           max(value) FILTER (WHERE pid = '01.8B.2') AS dpf_regen,
           max(value) FILTER (WHERE pid = '01.7A.1') AS dpf_dp_max,
           arg_min(value, t_s) FILTER (WHERE pid = '01.0F') AS intake_start_c,
           max(value) FILTER (WHERE pid = '01.3C') AS catalyst_max_c,
           max(value) FILTER (WHERE pid = '01.31') AS since_clear_km,
           max(value) FILTER (WHERE pid = '01.30') AS since_clear_warmups
    FROM obd_readings GROUP BY trip_id
)
SELECT t.trip_id, fv.litres_standing, fv.litres_moving, fv.slowing_s,
       CASE WHEN fv.fuel_cut_known THEN coalesce(fv.fuel_cut_s, 0) END AS fuel_cut_s,
       fv.power_max_kw, fv.ah_positive, fv.ah_negative, fv.current_slowing_a, fv.current_speeding_up_a,
       CASE WHEN fv.boost_max_kpa > 5 THEN fv.boost_max_kpa END AS boost_max_kpa,
       round(p.dpf_start, 1) AS dpf_start, round(p.dpf_end, 1) AS dpf_end,
       CASE WHEN p.dpf_regen IS NOT NULL THEN p.dpf_regen > 0 END AS dpf_regen,
       round(p.dpf_dp_max, 2) AS dpf_dp_max,
       round(p.intake_start_c) AS intake_start_c, round(p.catalyst_max_c) AS catalyst_max_c,
       round(p.since_clear_km) AS since_clear_km, round(p.since_clear_warmups) AS since_clear_warmups,
       round(g.unlogged_km) AS unlogged_km_before
FROM v_obd_trips t LEFT JOIN fv ON fv.trip_id = t.trip_id LEFT JOIN p ON p.trip_id = t.trip_id
LEFT JOIN v_obd_gaps g ON g.trip_id = t.trip_id;


-- ---------------------------------------------------------- vehicle status
-- One row per remote-status snapshot (rts). Invalid readings become NULL. Mazda's snapshots only: v_vehicle_status
-- (below) adds, for a car fed by its trip logs (M80), two reports per logged drive.
CREATE OR REPLACE VIEW v_mazda_status AS
SELECT created_at,
       max(value_num) FILTER (WHERE signal = 'ododispvalue' AND valid IS NOT FALSE) AS odometer_km,
       max(value_num) FILTER (WHERE signal = 'fuelsegementdactl' AND valid IS NOT FALSE)
           AS fuel_level_pct,
       max(value_num) FILTER (WHERE signal = 'smaphremdrvdistnum' AND valid IS NOT FALSE)
           AS range_km,
       max(value_num) FILTER (WHERE signal = 'drv1distnc' AND valid IS NOT FALSE) AS trip_km,
       max(value_num) FILTER (WHERE signal = 'drv1drvtm' AND valid IS NOT FALSE) AS trip_seconds,
       max(value_num) FILTER (WHERE signal = 'drv1avlfuele' AND valid IS NOT FALSE) AS trip_km_per_l,
       max(value_num) FILTER (WHERE signal = 'drv1avlfuelg' AND valid IS NOT FALSE)
           AS trip_l_per_100km_raw,
       max(value_num) FILTER (WHERE signal = 'enginestate' AND valid IS NOT FALSE) AS engine_state,
       max(value_num) FILTER (WHERE signal = 'fltprsdispkp' AND valid IS NOT FALSE) AS tire_fl_kpa,
       max(value_num) FILTER (WHERE signal = 'frtprsdispkp' AND valid IS NOT FALSE) AS tire_fr_kpa,
       max(value_num) FILTER (WHERE signal = 'rltprsdispkp' AND valid IS NOT FALSE) AS tire_rl_kpa,
       max(value_num) FILTER (WHERE signal = 'rrtprsdispkp' AND valid IS NOT FALSE) AS tire_rr_kpa
FROM signal_readings
WHERE source = 'rts'
GROUP BY created_at;

-- M80: a car that will never have a Mazda export (`data_source: trip_logs` in its model.yaml, in ref_settings) gets
-- TWO STATUS REPORTS PER LOGGED DRIVE, at its start and its end, made from its trip log, so every view built on
-- v_vehicle_status (the odometer, trips and their consumption, fill-ups, when the car is used, the forecasts) works
-- for it unchanged. For any other car this view is empty, and its trip logs never reach those views (M74).
--   odometer      the owner's reading (`odometer` in settings.yaml) for the first drive logged after it, then
--                 carried forward by PID 01.31 (distance since codes cleared, which counts every km driven, logged
--                 or not); a drive's own distance where 01.31 is missing; a fall of 01.31 (codes cleared) adds 0.
--   fuel level    the median of 01.2F while standing before the drive moves off, and after its last stop (the
--                 level slops about while driving); none when the drive has no such time.
--   trip counter  the logged drives' km, litres (fuel rate, else air flow) and moving time added up, as a trip
--                 counter that is never reset, so a "stretch" between the two reports of a drive is that drive.
CREATE OR REPLACE VIEW v_obd_status AS
WITH cfg AS (
    SELECT coalesce(max(value) FILTER (WHERE key = 'data_source'), 'mazda') AS source,
           try_cast(max(value) FILTER (WHERE key = 'odometer_anchor_km') AS DOUBLE) AS anchor_km,
           try_cast(max(value) FILTER (WHERE key = 'odometer_anchor_at') AS TIMESTAMP) AS anchor_at
    FROM ref_settings
), moves AS (
    SELECT trip_id, min(t_s) FILTER (WHERE speed_kmh > 0) AS first_move, max(t_s) FILTER (WHERE speed_kmh > 0) AS last_move
    FROM v_obd_frames GROUP BY trip_id
), r AS (
    SELECT o.trip_id,
           arg_min(o.value, o.t_s) FILTER (WHERE o.pid = '01.31') AS c_start,
           arg_max(o.value, o.t_s) FILTER (WHERE o.pid = '01.31') AS c_end,
           median(o.value) FILTER (WHERE o.pid = '01.2F' AND o.t_s < m.first_move) AS level_start,
           median(o.value) FILTER (WHERE o.pid = '01.2F' AND o.t_s > m.last_move) AS level_end
    FROM obd_readings o LEFT JOIN moves m ON m.trip_id = o.trip_id
    GROUP BY o.trip_id
), d AS (
    SELECT t.trip_id, t.started_local, t.start_utc, t.end_utc,
           coalesce(s.km, 0) AS km, coalesce(s.litres, 0) AS litres, coalesce(s.moving_s, 0) AS moving_s,
           r.level_start, r.level_end, r.c_start, r.c_end,
           CASE WHEN r.c_end >= r.c_start THEN r.c_end - r.c_start ELSE coalesce(s.km, 0) END AS inc_drive,
           r.c_start - lag(r.c_end) OVER w AS gap_raw
    FROM v_obd_trips t JOIN v_obd_trip_summary s ON s.trip_id = t.trip_id LEFT JOIN r ON r.trip_id = t.trip_id
    WINDOW w AS (ORDER BY t.start_utc, t.trip_id)
), c AS (
    SELECT d.*, cfg.anchor_km,
           cfg.anchor_at IS NOT NULL AND d.started_local >= cfg.anchor_at AS anchored,
           sum(d.km) OVER w AS cum_km, sum(d.litres) OVER w AS cum_l, sum(d.moving_s) OVER w AS cum_s
    FROM d CROSS JOIN cfg WHERE cfg.source = 'trip_logs'
    WINDOW w AS (ORDER BY d.start_utc, d.trip_id ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)
), o AS (
    SELECT c.*,
           -- driving between this drive and the previous logged one (the counter's rise; none before the first
           -- drive after the reading, and none across a reset), then the drive itself
           CASE WHEN row_number() OVER a = 1 THEN 0 ELSE greatest(coalesce(gap_raw, 0), 0) END AS inc_before
    FROM c WINDOW a AS (PARTITION BY anchored ORDER BY start_utc, trip_id)
), odo AS (
    SELECT o.*,
           CASE WHEN anchored THEN anchor_km + sum(inc_before + inc_drive) OVER a - inc_drive END AS odo_start
    FROM o WINDOW a AS (PARTITION BY anchored ORDER BY start_utc, trip_id ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)
)
-- a drive's start carries the counters of the drive before it, the very same values (no rounding apart), so the
-- time between two drives is never a stretch of its own
, b AS (
    SELECT *, coalesce(lag(cum_km) OVER w, 0) AS km0, coalesce(lag(cum_l) OVER w, 0) AS l0,
           coalesce(lag(cum_s) OVER w, 0) AS s0
    FROM odo WINDOW w AS (ORDER BY start_utc, trip_id)
)
SELECT start_utc AS created_at, round(odo_start, 1) AS odometer_km, level_start AS fuel_level_pct,
       CAST(NULL AS DOUBLE) AS range_km,
       km0 AS trip_km, s0 AS trip_seconds,
       CASE WHEN l0 > 0 THEN km0 / l0 END AS trip_km_per_l,
       CASE WHEN km0 > 0 THEN 100 * l0 / km0 END AS trip_l_per_100km_raw,
       c_start AS counter_km
FROM b
UNION ALL
SELECT end_utc, round(odo_start + inc_drive, 1), level_end, NULL, cum_km, cum_s,
       CASE WHEN cum_l > 0 THEN cum_km / cum_l END,
       CASE WHEN cum_km > 0 THEN 100 * cum_l / cum_km END,
       c_end
FROM b;

-- Every status report the shared views read: Mazda's snapshots, and for a car fed by its trip logs those of
-- v_obd_status (the columns it cannot fill are NULL: engine state, tires).
CREATE OR REPLACE VIEW v_vehicle_status AS
SELECT * FROM v_mazda_status
UNION ALL
SELECT created_at, odometer_km, fuel_level_pct, range_km, trip_km, trip_seconds, trip_km_per_l,
       trip_l_per_100km_raw, CAST(NULL AS DOUBLE) AS engine_state, CAST(NULL AS DOUBLE) AS tire_fl_kpa,
       CAST(NULL AS DOUBLE) AS tire_fr_kpa, CAST(NULL AS DOUBLE) AS tire_rl_kpa, CAST(NULL AS DOUBLE) AS tire_rr_kpa
FROM v_obd_status;

-- ------------------------------------------- OBDLink diagnostic reports (M81)
-- Every diagnostic report: the diagnostic tool's (M10, times in UTC, its own odometer) and the OBDLink app's
-- (`Diagnostic Report *.html`: the car's LOCAL time, turned into UTC here as a trip log's; no odometer of its own,
-- so for a car fed by its trip logs it is worked out as a drive's: the status report nearest before it, plus the
-- rise of PID 01.31 since, else the one after it, minus the rise until it).
CREATE OR REPLACE VIEW v_diag_reports AS
WITH c AS (SELECT coalesce(max(value) FILTER (WHERE key = 'car_timezone'), 'UTC') AS zone FROM ref_settings),
r AS (
    SELECT d.report_id, d.source_file, d.vin, d.odometer_km,
           lower(d.source_file) LIKE '%.html' AS obdlink,
           CASE WHEN lower(d.source_file) LIKE '%.html'
                THEN make_timestamp(epoch_us(timezone(c.zone, d.taken_at))) ELSE d.taken_at END AS taken_at,
           (SELECT max(v.value_num) FROM diag_values v
            WHERE v.report_id = d.report_id AND v.section = 'Mode 01' AND starts_with(v.key, '01.31 ')) AS counter_km
    FROM diag_reports d CROSS JOIN c
), p AS (
    SELECT created_at, odometer_km, counter_km FROM v_obd_status
    WHERE odometer_km IS NOT NULL AND counter_km IS NOT NULL
)
SELECT r.report_id, r.source_file, r.vin, r.taken_at, r.obdlink, r.counter_km,
       coalesce(r.odometer_km,
                CASE WHEN r.obdlink AND r.counter_km IS NOT NULL THEN round(coalesce(
                    (SELECT arg_max(p.odometer_km + (r.counter_km - p.counter_km), p.created_at) FROM p
                     WHERE p.created_at <= r.taken_at AND p.counter_km <= r.counter_km),
                    (SELECT arg_min(p.odometer_km - (p.counter_km - r.counter_km), p.created_at) FROM p
                     WHERE p.created_at > r.taken_at AND p.counter_km >= r.counter_km)), 1) END) AS odometer_km
FROM r;

-- Each OBDLink report of a car fed by its trip logs (M80) is a READ-OUT of the engine unit it is about, as one of
-- Mazda's fault read-outs, so the Faults page, the fault alerts and the fault comeback (M67) work for that car.
-- Its codes become fault rows with a status byte saying which list they were in (pending = bit 2, stored or
-- permanent = bit 3 "confirmed", the MIL on = bit 7, as the UDS byte of Mazda's faults); none = one 'none' row.
-- For any other car these views are Mazda's tables alone: the OBDLink report stays on the Diagnostics page.
CREATE OR REPLACE VIEW v_obdlink_readouts AS
WITH cfg AS (SELECT coalesce(max(value) FILTER (WHERE key = 'data_source'), 'mazda') AS source FROM ref_settings)
SELECT 'obdlink:' || r.report_id AS transaction_id, r.report_id, r.vin, r.taken_at, r.odometer_km,
       coalesce((SELECT min(v.ecu) FROM diag_values v WHERE v.report_id = r.report_id
                 AND v.section = 'Monitor status' AND v.ecu IS NOT NULL), 'Engine') AS ecu,
       coalesce((SELECT max(v.value_num) FROM diag_values v WHERE v.report_id = r.report_id
                 AND v.section = 'Monitor status' AND v.key = 'MIL'), 0) = 1 AS mil_on
FROM v_diag_reports r CROSS JOIN cfg
WHERE r.obdlink AND cfg.source = 'trip_logs';

CREATE OR REPLACE VIEW v_dtc_headers AS
SELECT transaction_id, vin, copied_at, acquired_at, triggered_at, odometer_km FROM dtc_headers
UNION ALL
SELECT transaction_id, vin, taken_at, taken_at, taken_at, odometer_km FROM v_obdlink_readouts;

CREATE OR REPLACE VIEW v_dtc_readings AS
SELECT transaction_id, ecu, kind, raw_dtc, dtc_code, failure_type, status_code, display_status, status_flag
FROM dtc_readings
UNION ALL
SELECT o.transaction_id, o.ecu, 'fault', d.dtc_code, d.dtc_code, CAST(NULL AS VARCHAR), CAST(NULL AS INTEGER),
       printf('%02X', bit_or(CASE d.list_name WHEN 'pending' THEN 4 ELSE 8 END)
                      | CASE WHEN o.mil_on THEN 128 ELSE 0 END),
       CAST(NULL AS INTEGER)
FROM v_obdlink_readouts o JOIN diag_dtcs d ON d.report_id = o.report_id
GROUP BY o.transaction_id, o.ecu, d.dtc_code, o.mil_on
UNION ALL
SELECT o.transaction_id, o.ecu, 'none', NULL, NULL, NULL, NULL, NULL, NULL
FROM v_obdlink_readouts o
WHERE NOT EXISTS (SELECT 1 FROM diag_dtcs d WHERE d.report_id = o.report_id);

-- --------------------------------------------------------------------- DTCs
-- One row per ECU per read-out in which a well-formed DTC was reported.
CREATE OR REPLACE VIEW v_dtc_events AS
SELECT d.transaction_id,
       coalesce(h.triggered_at, h.copied_at) AS event_at,
       h.copied_at, h.odometer_km,
       d.ecu, e.title AS ecu_title,
       d.dtc_code, d.failure_type, d.raw_dtc,
       coalesce(r.title, 'Unknown DTC ' || d.dtc_code) AS title,
       coalesce(r.severity, 'unknown') AS severity,
       r.title IS NOT NULL AS known,
       f.title AS failure_type_title,
       CASE substr(replace(d.dtc_code, 'X', ''), 1, 1)
            WHEN 'P' THEN 'Powertrain' WHEN 'C' THEN 'Chassis'
            WHEN 'B' THEN 'Body' WHEN 'U' THEN 'Network' END AS system,
       CASE WHEN d.dtc_code LIKE 'X%' OR substr(d.dtc_code, 2, 1) <> '0'
            THEN 'other' ELSE 'generic' END AS scope,
       d.display_status,
       -- UDS status byte (ISO 14229): bit3 confirmed, bit2 pending, bit0 test failed, bit7 MIL
       CASE WHEN d.display_status IS NULL THEN NULL
            ELSE (hex2int(d.display_status) & 8) > 0 END AS confirmed,
       CASE WHEN d.display_status IS NULL THEN NULL
            ELSE (hex2int(d.display_status) & 4) > 0 END AS pending,
       CASE WHEN d.display_status IS NULL THEN NULL
            ELSE (hex2int(d.display_status) & 1) > 0 END AS test_failed,
       CASE WHEN d.display_status IS NULL THEN NULL
            ELSE (hex2int(d.display_status) & 128) > 0 END AS warning_indicator
FROM v_dtc_readings d
JOIN v_dtc_headers h USING (transaction_id)
LEFT JOIN ref_dtc_codes r ON r.dtc_code = d.dtc_code
LEFT JOIN ref_ecus e ON e.ecu = d.ecu
LEFT JOIN ref_failure_types f ON f.failure_type = d.failure_type
WHERE d.kind = 'fault';

-- The newest read-out of the whole car (one row). Several can be copied at the same second, hence the tie-breakers.
CREATE OR REPLACE VIEW v_newest_readout AS
SELECT transaction_id, coalesce(triggered_at, copied_at) AS event_at
FROM v_dtc_headers
ORDER BY copied_at DESC NULLS LAST, event_at DESC NULLS LAST, transaction_id
LIMIT 1;

-- The last read-out in which each unit ANSWERED (with or without a fault), and whether it failed to answer the
-- newest one (M85). A unit that is not in the newest read-out at all is not "silent": most read-outs leave some out.
CREATE OR REPLACE VIEW v_unit_last_answer AS
WITH answers AS (
    SELECT d.ecu, d.transaction_id, coalesce(h.triggered_at, h.copied_at) AS event_at,
           row_number() OVER (PARTITION BY d.ecu ORDER BY h.copied_at DESC NULLS LAST,
                              coalesce(h.triggered_at, h.copied_at) DESC NULLS LAST, d.transaction_id) AS rk
    FROM (SELECT DISTINCT ecu, transaction_id FROM v_dtc_readings WHERE kind <> 'read_error') d
    JOIN v_dtc_headers h USING (transaction_id)
), newest AS (
    SELECT d.ecu, bool_and(d.kind = 'read_error') AS silent
    FROM v_dtc_readings d JOIN v_newest_readout USING (transaction_id) GROUP BY d.ecu
)
SELECT a.ecu, a.transaction_id, a.event_at AS last_answer_at, coalesce(n.silent, false) AS silent_now
FROM answers a LEFT JOIN newest n USING (ecu)
WHERE a.rk = 1;

-- Occurrence summary per ECU + DTC. `active_in_latest_readout` is true when the
-- most recent read-out of the whole car still lists the DTC. `unconfirmed` (M85): its unit did not answer that
-- read-out and listed the fault the last time it did answer, so nothing says whether it is still there.
CREATE OR REPLACE VIEW v_dtc_frequency AS
SELECT ecu, any_value(ecu_title) AS ecu_title, dtc_code, failure_type,
       any_value(title) AS title, any_value(severity) AS severity,
       count(DISTINCT e.transaction_id) AS readouts,
       min(event_at) AS first_seen, max(event_at) AS last_seen,
       min(odometer_km) AS first_odometer_km, max(odometer_km) AS last_odometer_km,
       bool_or(e.transaction_id = (SELECT transaction_id FROM v_newest_readout)) AS active_in_latest_readout,
       coalesce(bool_or(a.silent_now AND e.transaction_id = a.transaction_id), false) AS unconfirmed,
       max(a.last_answer_at) AS last_answer_at
FROM v_dtc_events e LEFT JOIN (SELECT ecu, transaction_id, last_answer_at, silent_now FROM v_unit_last_answer) a USING (ecu)
GROUP BY ecu, dtc_code, failure_type;

-- Read-out health: how often reads failed (raw protocol text instead of a DTC).
CREATE OR REPLACE VIEW v_dtc_readout_summary AS
SELECT h.transaction_id, coalesce(h.triggered_at, h.copied_at) AS event_at, h.copied_at,
       h.odometer_km,
       count(*) FILTER (WHERE d.kind = 'fault') AS faults,
       count(*) FILTER (WHERE d.kind = 'read_error') AS read_errors,
       count(*) AS ecus_reported
FROM v_dtc_headers h
LEFT JOIN v_dtc_readings d USING (transaction_id)
GROUP BY ALL;

-- Freeze-frame signals joined to their DTC.
CREATE OR REPLACE VIEW v_dtc_snapshot_signals AS
SELECT s.transaction_id, s.ecu, s.dtc_code, s.failure_type, s.record_number,
       s.snapshot_at, s.triggered_at, s.odometer_km,
       v.signal, v.value, v.value_num
FROM dtc_snapshots s
JOIN dtc_snapshot_values v USING (transaction_id, ecu, raw_dtc, record_number);

-- When the car MEASURED the tire pressures of each status snapshot. The car sends the time as five
-- numbers (year, month, day, hour, minute) in its own LOCAL time, so ref_settings.car_timezone turns it
-- into UTC (ICU rules, so DST is handled; a local time that happens twice or never is resolved the way
-- DuckDB's ICU does). Missing, Invalid or impossible parts (255, year 0, 31 February) give NULL.
-- age_minutes = how much older the measurement was than the snapshot; stale = older than
-- ref_settings.tire_stale_hours at that moment. make_timestamp(epoch_us(...)) is used instead of
-- nesting timezone() calls because the in-browser DuckDB cannot bind the nested form.
CREATE OR REPLACE VIEW v_tire_snapshots AS
WITH cfg AS (
    SELECT coalesce(max(value) FILTER (WHERE key = 'car_timezone'), 'UTC') AS zone,
           coalesce(try_cast(max(value) FILTER (WHERE key = 'tire_stale_hours') AS DOUBLE), 6) AS stale_hours
    FROM ref_settings
), parts AS (
    SELECT created_at,
           max(value_num) FILTER (WHERE signal = 'tprsdispyear' AND valid IS NOT FALSE) AS y,
           max(value_num) FILTER (WHERE signal = 'tprsdispmonth' AND valid IS NOT FALSE) AS mo,
           max(value_num) FILTER (WHERE signal = 'tprsdispdate' AND valid IS NOT FALSE) AS d,
           max(value_num) FILTER (WHERE signal = 'tprsdisphour' AND valid IS NOT FALSE) AS h,
           max(value_num) FILTER (WHERE signal = 'tprsdispminute' AND valid IS NOT FALSE) AS mi
    FROM signal_readings WHERE source = 'rts' GROUP BY created_at
), local_time AS (
    SELECT created_at,
           CASE WHEN y BETWEEN 2000 AND 2100 AND mo BETWEEN 1 AND 12 AND d BETWEEN 1 AND 31
                     AND h BETWEEN 0 AND 23 AND mi BETWEEN 0 AND 59
                THEN try(make_timestamp(CAST(y AS BIGINT), CAST(mo AS BIGINT), CAST(d AS BIGINT),
                                        CAST(h AS BIGINT), CAST(mi AS BIGINT), 0.0))
           END AS local_ts
    FROM parts
), measured AS (
    SELECT l.created_at, c.stale_hours,
           make_timestamp(epoch_us(timezone(c.zone, l.local_ts))) AS measured_at
    FROM local_time l CROSS JOIN cfg c
)
SELECT created_at, measured_at,
       round(date_diff('second', measured_at, created_at) / 60.0, 1) AS age_minutes,
       date_diff('second', measured_at, created_at) > stale_hours * 3600 AS stale
FROM measured;

-- One row per distinct tire MEASUREMENT: consecutive snapshots that repeat the same measurement are one
-- reading. `reading_at` = when it was measured (UTC), or the first snapshot's time when the car sent no valid
-- measurement time (time_known = false; every such snapshot is its own reading). age_minutes is the age
-- when first seen, last_age_minutes when last seen (the car may keep showing an old measurement).
CREATE OR REPLACE VIEW v_tire_readings AS
WITH s AS (
    SELECT t.created_at, t.measured_at, t.age_minutes, t.stale,
           v.tire_fl_kpa, v.tire_fr_kpa, v.tire_rl_kpa, v.tire_rr_kpa,
           coalesce(t.measured_at, t.created_at) AS reading_at, t.measured_at IS NOT NULL AS time_known
    FROM v_tire_snapshots t JOIN v_vehicle_status v ON v.created_at = t.created_at
    WHERE v.tire_fl_kpa IS NOT NULL OR v.tire_fr_kpa IS NOT NULL
       OR v.tire_rl_kpa IS NOT NULL OR v.tire_rr_kpa IS NOT NULL
)
SELECT reading_at, time_known,
       min(created_at) AS first_snapshot_at, max(created_at) AS last_snapshot_at, count(*) AS snapshots,
       arg_min(age_minutes, created_at) AS age_minutes, arg_max(age_minutes, created_at) AS last_age_minutes,
       arg_max(stale, created_at) AS stale,
       arg_min(tire_fl_kpa, created_at) AS tire_fl_kpa, arg_min(tire_fr_kpa, created_at) AS tire_fr_kpa,
       arg_min(tire_rl_kpa, created_at) AS tire_rl_kpa, arg_min(tire_rr_kpa, created_at) AS tire_rr_kpa
FROM s GROUP BY reading_at, time_known;

-- Door / lock / lights snapshots (vis). NULL where the car flagged the value Invalid.
CREATE OR REPLACE VIEW v_door_status AS
SELECT created_at,
       max(value_num) FILTER (WHERE signal = 'drstatdrv' AND valid IS NOT FALSE) AS door_driver,
       max(value_num) FILTER (WHERE signal = 'drstatpsngr' AND valid IS NOT FALSE) AS door_passenger,
       max(value_num) FILTER (WHERE signal = 'drstatrl' AND valid IS NOT FALSE) AS door_rear_left,
       max(value_num) FILTER (WHERE signal = 'drstatrr' AND valid IS NOT FALSE) AS door_rear_right,
       max(value_num) FILTER (WHERE signal = 'drstattrnklg' AND valid IS NOT FALSE) AS trunk,
       max(value_num) FILTER (WHERE signal = 'drstathood' AND valid IS NOT FALSE) AS hood,
       max(value_num) FILTER (WHERE signal = 'locklinkswdrv' AND valid IS NOT FALSE) AS lock_driver,
       max(value_num) FILTER (WHERE signal = 'locklinkswpsngr' AND valid IS NOT FALSE)
           AS lock_passenger,
       max(value_num) FILTER (WHERE signal = 'hazardsw' AND valid IS NOT FALSE) AS hazard_switch,
       max(value_num) FILTER (WHERE signal = 'lghtswstate' AND valid IS NOT FALSE) AS light_switch,
       count(*) FILTER (WHERE valid IS FALSE) AS invalid_signals,
       -- the doors, trunk and hood this report carries at all, valid or not (M76): a two-door car sends no rear
       -- door, so its rear doors are absent rather than unknown
       string_agg(DISTINCT CASE WHEN signal = 'drstatdrv' THEN 'door_driver'
                                WHEN signal = 'drstatpsngr' THEN 'door_passenger'
                                WHEN signal = 'drstatrl' THEN 'door_rear_left'
                                WHEN signal = 'drstatrr' THEN 'door_rear_right'
                                WHEN signal = 'drstattrnklg' THEN 'trunk'
                                WHEN signal = 'drstathood' THEN 'hood' END, ','
                  ORDER BY CASE WHEN signal = 'drstatdrv' THEN 'door_driver'
                                WHEN signal = 'drstatpsngr' THEN 'door_passenger'
                                WHEN signal = 'drstatrl' THEN 'door_rear_left'
                                WHEN signal = 'drstatrr' THEN 'door_rear_right'
                                WHEN signal = 'drstattrnklg' THEN 'trunk'
                                WHEN signal = 'drstathood' THEN 'hood' END) AS parts_sent
FROM signal_readings
WHERE source = 'vis'
GROUP BY created_at;

-- Burglar alarm status readings (alt).
CREATE OR REPLACE VIEW v_alarm_events AS
SELECT created_at,
       max(value_num) FILTER (WHERE signal = 'burglarstatus') AS burglar_status,
       max(value_num) FILTER (WHERE signal = 'balarmreasondactl') AS alarm_reason
FROM signal_readings
WHERE source = 'alt'
GROUP BY created_at;

-- ----------------------------------------------------------------- odometer
-- Every odometer value in any source, with the time it applies to.
CREATE OR REPLACE VIEW v_odometer_readings AS
SELECT created_at AS read_at, odometer_km, 'status' AS source FROM v_vehicle_status
WHERE odometer_km IS NOT NULL
UNION ALL
SELECT triggered_at, odometer_km, 'warning' FROM warning_events
WHERE odometer_km IS NOT NULL AND triggered_at IS NOT NULL
UNION ALL
SELECT triggered_at, odometer_km, 'dtc' FROM dtc_headers
WHERE odometer_km IS NOT NULL AND triggered_at IS NOT NULL
UNION ALL
SELECT taken_at, odometer_km, 'diag' FROM diag_reports
WHERE odometer_km IS NOT NULL AND taken_at IS NOT NULL;

CREATE OR REPLACE VIEW v_odometer_daily AS
WITH d AS (
    SELECT CAST(read_at AS DATE) AS day, max(odometer_km) AS odometer_km
    FROM v_odometer_readings GROUP BY 1
)
SELECT day, odometer_km,
       odometer_km - lag(odometer_km) OVER (ORDER BY day) AS km_since_previous,
       day - lag(day) OVER (ORDER BY day) AS days_since_previous
FROM d;

-- ------------------------------------------------------------------- oil change
-- Distance left until the next oil change, as the car reports it (remoildistk, km). The car counts in
-- coarse steps (1,000 km or more) and sends 65535 when it does not know; those and Invalid readings are
-- dropped. A reading higher than the one before means the counter was reset (an oil change): interval_no
-- counts the service intervals and interval_started_at is when the current one was first seen.
CREATE OR REPLACE VIEW v_oil_readings AS
WITH r AS (
    SELECT created_at AS read_at, value_num AS remaining_km
    FROM signal_readings
    WHERE source = 'rts' AND signal = 'remoildistk' AND valid IS NOT FALSE
      AND value_num IS NOT NULL AND value_num < 65535
), w AS (
    SELECT *, lag(remaining_km) OVER (ORDER BY read_at) AS previous_km FROM r
), i AS (
    SELECT *, CAST(sum(CASE WHEN remaining_km > previous_km THEN 1 ELSE 0 END)
                   OVER (ORDER BY read_at) AS INTEGER) AS interval_no
    FROM w
)
SELECT i.read_at, i.remaining_km, i.previous_km, i.interval_no,
       min(i.read_at) OVER (PARTITION BY i.interval_no) AS interval_started_at,
       s.odometer_km
FROM i LEFT JOIN v_vehicle_status s ON s.created_at = i.read_at;

-- ------------------------------------------------------------ the car's own warnings
-- Warning flags the car itself reports, each 0 = all clear. For a platform whose values are documented
-- (M72) the documented state decides; otherwise any non-zero is treated as "the car is warning". The raw
-- value is kept either way. Invalid readings are ignored.
-- To follow another flag, add it to the CASE below (the same list feeds the phone data pack, which keeps
-- only signals named as signal = '...'). `n` is the display order.
CREATE OR REPLACE VIEW v_car_warning_readings AS
WITH named AS (
    SELECT created_at, signal, value_num,
           CASE WHEN signal = 'fltyrepresswarn' THEN {'n': 1, 'label': 'tire pressure, front left'}
                WHEN signal = 'frtyrepresswarn' THEN {'n': 2, 'label': 'tire pressure, front right'}
                WHEN signal = 'rltyrepresswarn' THEN {'n': 3, 'label': 'tire pressure, rear left'}
                WHEN signal = 'rrtyrepresswarn' THEN {'n': 4, 'label': 'tire pressure, rear right'}
                WHEN signal = 'tpmsstatus' THEN {'n': 5, 'label': 'tire pressure system status'}
                WHEN signal = 'tpmssystemflt' THEN {'n': 6, 'label': 'tire pressure system fault'}
                WHEN signal = 'oillevelwarning' THEN {'n': 7, 'label': 'oil level'}
                WHEN signal = 'seatbeltwrndrq' THEN {'n': 8, 'label': 'seat belt reminder'}
                WHEN signal = 'dropnwrn' THEN {'n': 9, 'label': 'door open'}
           END AS flag
    FROM signal_readings
    WHERE valid IS NOT FALSE AND value_num IS NOT NULL
)
-- A value the platform documents (ref_signal_values, M72) is on when its state is "attention", so a value
-- documented as "not available" or "reserved" is not a warning; any other value counts when it is non-zero.
SELECT n.signal AS flag, n.flag.label AS label, n.flag.n AS sort_order,
       n.created_at AS read_at, n.value_num AS value,
       CASE WHEN m.state IS NOT NULL THEN m.state = 'attention' ELSE n.value_num <> 0 END AS is_on
FROM named n
LEFT JOIN ref_signal_values m ON m.signal = n.signal AND m.value = n.value_num
WHERE n.flag IS NOT NULL;

-- Runs of consecutive readings with a flag on. ongoing = the run includes the flag's latest reading.
CREATE OR REPLACE VIEW v_car_warning_episodes AS
WITH r AS (
    SELECT *, row_number() OVER (PARTITION BY flag ORDER BY read_at) AS rn,
           count(*) OVER (PARTITION BY flag) AS total
    FROM v_car_warning_readings
), runs AS (
    SELECT *, rn - row_number() OVER (PARTITION BY flag ORDER BY read_at) AS run
    FROM r WHERE is_on
)
SELECT flag, any_value(label) AS label, any_value(sort_order) AS sort_order,
       min(read_at) AS started_at, max(read_at) AS last_on_at, count(*) AS readings,
       max(value) AS max_value, max(rn) = any_value(total) AS ongoing
FROM runs GROUP BY flag, run;

-- ------------------------------------------------------------- warning-lamp bit flags
-- The car reports 128 on/off bit flags that look like the state of dashboard warning lamps: 64 for the
-- power train (vdt_2_warningpt_<word>_<bit>) and 64 for the body (vdt_7_warningbody_<word>_<bit>), plain
-- columns without a validity flag. Mazda does not publish what they mean, and almost all are always 0, so
-- ONLY THE FLAGS THAT EVER CHANGE are visible here (the data pack keeps only those rows too, see
-- varying_in_families in pack.py: keep the two definitions identical). The two families are named with
-- starts_with(signal, '...') so the pack builder finds them.
CREATE OR REPLACE VIEW v_warning_flag_readings AS
WITH family AS (
    SELECT signal, created_at, value_num FROM signal_readings
    WHERE source = 'rts' AND valid IS NOT FALSE AND value_num IS NOT NULL
      AND (starts_with(signal, 'vdt_2_warningpt_') OR starts_with(signal, 'vdt_7_warningbody_'))
), varying AS (
    SELECT signal FROM family GROUP BY signal HAVING count(DISTINCT value_num) > 1
)
SELECT f.signal AS flag,
       CASE WHEN starts_with(f.signal, 'vdt_2_warningpt_') THEN 'powertrain' ELSE 'body' END AS area,
       CAST(regexp_extract(f.signal, '([0-9]+)$', 1) AS INTEGER) AS bit,
       f.created_at AS read_at, f.value_num AS value, f.value_num <> 0 AS is_on
FROM family f JOIN varying v ON v.signal = f.signal;

-- Runs of consecutive readings with a flag on. ongoing = the run includes the flag's latest reading.
CREATE OR REPLACE VIEW v_warning_flag_episodes AS
WITH r AS (
    SELECT *, row_number() OVER (PARTITION BY flag ORDER BY read_at) AS rn,
           count(*) OVER (PARTITION BY flag) AS total
    FROM v_warning_flag_readings
), runs AS (
    SELECT *, rn - row_number() OVER (PARTITION BY flag ORDER BY read_at) AS run
    FROM r WHERE is_on
)
SELECT flag, any_value(area) AS area, any_value(bit) AS bit,
       min(read_at) AS started_at, max(read_at) AS last_on_at, count(*) AS readings,
       max(value) AS max_value, max(rn) = any_value(total) AS ongoing
FROM runs GROUP BY flag, run;

-- One row per flag, with the meaning from config/codes/warning_flags.yaml if you supplied one.
-- first_on_report_day = it was first set on a day a diagnostic report was taken (UTC).
CREATE OR REPLACE VIEW v_warning_flags AS
WITH s AS (
    SELECT flag, any_value(area) AS area, any_value(bit) AS bit, count(*) AS readings,
           count(*) FILTER (WHERE is_on) AS readings_on,
           min(read_at) FILTER (WHERE is_on) AS first_on_at, max(read_at) FILTER (WHERE is_on) AS last_on_at,
           arg_max(is_on, read_at) AS on_now, max(value) AS max_value
    FROM v_warning_flag_readings GROUP BY flag
)
SELECT s.flag, s.area, s.bit, f.title, coalesce(f.severity, 'unknown') AS severity, f.notes,
       s.readings, s.readings_on, round(100.0 * s.readings_on / s.readings, 1) AS pct_on,
       s.first_on_at, s.last_on_at, s.on_now, s.max_value,
       coalesce(EXISTS (SELECT 1 FROM v_diag_reports d
                        WHERE CAST(d.taken_at AS DATE) = CAST(s.first_on_at AS DATE)), false) AS first_on_report_day,
       (SELECT count(*) FROM v_warning_flag_episodes e WHERE e.flag = s.flag) AS episodes
FROM s LEFT JOIN ref_warning_flags f ON f.flag = s.flag;

-- ------------------------------------------------------------------- trips
-- The car's "trip 1" counters accumulate until reset: trip_km, average economy and
-- driving time. Fuel used so far = trip_km * l/100km / 100 (the 102.2 raw value
-- means "no data" and is dropped when the trip is 0 km).
CREATE OR REPLACE VIEW v_trip_log AS
SELECT created_at, odometer_km, fuel_level_pct, trip_km, trip_seconds, engine_state,
       CASE WHEN trip_km > 0 THEN trip_l_per_100km_raw END AS trip_l_per_100km,
       CASE WHEN trip_km > 0 THEN trip_km * trip_l_per_100km_raw / 100 ELSE 0 END AS trip_fuel_l
FROM v_vehicle_status
WHERE trip_km IS NOT NULL;

-- Consumption between consecutive status snapshots (segments telescope within a trip,
-- so summing them is unbiased even though single segments are noisy; km from before a
-- reset that no snapshot saw are lost, so segment km is below the odometer delta). If the trip counter went down it
-- was reset in between, so the whole counter value belongs to this segment.
CREATE OR REPLACE VIEW v_trip_segments AS
WITH x AS (
    SELECT *,
           lag(created_at) OVER w AS prev_at,
           lag(trip_km) OVER w AS prev_km,
           lag(trip_fuel_l) OVER w AS prev_fuel,
           lag(trip_seconds) OVER w AS prev_seconds,
           lag(odometer_km) OVER w AS prev_odometer
    FROM v_trip_log WINDOW w AS (ORDER BY created_at)
), y AS (
    SELECT *, trip_km < prev_km AS after_reset FROM x WHERE prev_at IS NOT NULL
)
SELECT prev_at AS start_at, created_at AS end_at,
       date_diff('second', prev_at, created_at) / 3600.0 AS gap_hours,
       after_reset,
       trip_km - CASE WHEN after_reset THEN 0 ELSE prev_km END AS km,
       trip_fuel_l - CASE WHEN after_reset THEN 0 ELSE prev_fuel END AS fuel_l,
       trip_seconds - CASE WHEN after_reset THEN 0 ELSE prev_seconds END AS driving_seconds,
       odometer_km - prev_odometer AS odometer_delta_km,
       fuel_level_pct,
       -- per-segment economy is only meaningful over a few km (the car rounds its averages)
       CASE WHEN trip_km - CASE WHEN after_reset THEN 0 ELSE prev_km END >= 5
            THEN 100 * (trip_fuel_l - CASE WHEN after_reset THEN 0 ELSE prev_fuel END)
                 / (trip_km - CASE WHEN after_reset THEN 0 ELSE prev_km END) END AS l_per_100km
FROM y
WHERE trip_km - CASE WHEN after_reset THEN 0 ELSE prev_km END > 0;

-- The fuel price in force from a date to the next one (config/models/<id>/settings.yaml). The earliest price
-- also applies before its own date, so every trip has a price once any price is set.
CREATE OR REPLACE VIEW v_fuel_prices AS
SELECT CASE WHEN row_number() OVER w = 1 THEN DATE '0001-01-01' ELSE valid_from END AS valid_from,
       lead(valid_from) OVER w AS valid_to,
       per_l
FROM ref_fuel_prices WINDOW w AS (ORDER BY valid_from);

-- ------------------------------------------------------------- fill-ups (M47)
-- A fill-up is a RISE of the fuel level between two consecutive status snapshots: the car was refuelled
-- some time between the two, which is all the data can say. `points` is the rise in points of the gauge; a
-- rise under 5 points is gauge noise (a slope, sloshing) and is not listed. `doubtful` = a rise that is under
-- ref_settings.refuel_min_points (default 15), or one seen across a silence of 48 hours or more (the car may
-- have driven a lot in between, so the rise understates what went in). `litres` needs ref_settings.gauge_litres
-- (M96: the litres the whole gauge stands for, less than the tank when a reserve is left at 0 %) or, without
-- it, tank_litres, and is a LOWER bound: fuel burned between the two snapshots is not seen. Between two fill-ups the fuel
-- used is the fall of the gauge from one's level after to the next one's level before, whatever the level the
-- tank was filled to. `est_cost` = litres x the price in force that day (v_fuel_prices), an estimate.
-- `local_day_before` / `local_day_after` are the car's local dates of the two snapshots (to match a payment
-- the owner noted by date).
CREATE OR REPLACE VIEW v_refuels AS
WITH cfg AS (
    SELECT coalesce(try_cast(max(value) FILTER (WHERE key = 'gauge_litres') AS DOUBLE),
                    try_cast(max(value) FILTER (WHERE key = 'tank_litres') AS DOUBLE)) AS gauge,
           coalesce(try_cast(max(value) FILTER (WHERE key = 'refuel_min_points') AS DOUBLE), 15) AS min_points,
           coalesce(max(value) FILTER (WHERE key = 'car_timezone'), 'UTC') AS zone,
           max(value) FILTER (WHERE key = 'fuel_currency') AS currency
    FROM ref_settings
), s AS (
    SELECT created_at, fuel_level_pct, odometer_km,
           lag(created_at) OVER w AS prev_at,
           lag(fuel_level_pct) OVER w AS prev_pct
    FROM v_vehicle_status WHERE fuel_level_pct IS NOT NULL WINDOW w AS (ORDER BY created_at)
), r AS (
    SELECT prev_at AS before_at, created_at AS after_at, prev_pct AS level_before, fuel_level_pct AS level_after,
           round(fuel_level_pct - prev_pct, 1) AS points, odometer_km,
           round(date_diff('second', prev_at, created_at) / 3600.0, 1) AS gap_hours
    FROM s WHERE prev_at IS NOT NULL AND fuel_level_pct - prev_pct >= 5
), chained AS (
    SELECT r.*,
           lag(level_after) OVER w AS previous_level_after,
           lag(odometer_km) OVER w AS previous_odometer_km,
           lag(after_at) OVER w AS previous_after_at
    FROM r WINDOW w AS (ORDER BY after_at)
)
SELECT c.before_at, c.after_at,
       CAST(timezone(cfg.zone, make_timestamptz(epoch_us(c.before_at))) AS DATE) AS local_day_before,
       CAST(timezone(cfg.zone, make_timestamptz(epoch_us(c.after_at))) AS DATE) AS local_day_after,
       c.level_before, c.level_after, c.points, c.gap_hours, c.odometer_km,
       c.points < cfg.min_points OR c.gap_hours >= 48 AS doubtful,
       round(c.points * cfg.gauge / 100, 1) AS litres,
       c.previous_after_at,
       round(c.odometer_km - c.previous_odometer_km, 1) AS km_since_previous,
       round((c.previous_level_after - c.level_before) * cfg.gauge / 100, 1) AS used_since_previous_l,
       CASE WHEN c.odometer_km - c.previous_odometer_km >= 50 AND c.previous_level_after > c.level_before
            THEN round(100 * (c.previous_level_after - c.level_before) * cfg.gauge / 100
                       / (c.odometer_km - c.previous_odometer_km), 2) END AS l_per_100km_since_previous,
       round(c.points * cfg.gauge / 100 * p.per_l, 2) AS est_cost,
       CASE WHEN p.per_l IS NOT NULL AND cfg.gauge IS NOT NULL THEN cfg.currency END AS currency
FROM chained c CROSS JOIN cfg
LEFT JOIN v_fuel_prices p
       ON CAST(c.after_at AS DATE) >= p.valid_from AND (p.valid_to IS NULL OR CAST(c.after_at AS DATE) < p.valid_to);

CREATE OR REPLACE VIEW v_fuel_monthly AS
SELECT strftime(date_trunc('month', end_at), '%Y-%m') AS month,
       count(*) AS segments,
       round(sum(km), 1) AS km,
       round(sum(fuel_l), 1) AS fuel_l,
       round(100 * sum(fuel_l) / nullif(sum(km), 0), 2) AS l_per_100km,
       round(sum(driving_seconds) / 3600.0, 1) AS driving_hours,
       round(sum(km) / nullif(sum(driving_seconds) / 3600.0, 0), 1) AS avg_speed_kmh
FROM v_trip_segments
GROUP BY 1;

-- -------------------------------------------------- when the car is in use (M35)
-- Two kinds of moment, each with the car's LOCAL time (ref_settings.car_timezone, ICU rules so DST is
-- handled): a warning the car raised (`warning`, with its code) and the end of a stretch of driving that
-- two status snapshots saw closely (`drive`, gap up to 3 hours, with its km). make_timestamptz(epoch_us(..))
-- reads the UTC value without the session time zone and a single timezone() call converts it, because the
-- in-browser DuckDB cannot bind nested timezone() calls.
CREATE OR REPLACE VIEW v_activity_events AS
WITH cfg AS (
    SELECT coalesce(max(value) FILTER (WHERE key = 'car_timezone'), 'UTC') AS zone FROM ref_settings
), src AS (
    SELECT 'warning' AS kind, triggered_at AS at_utc, code, CAST(NULL AS DOUBLE) AS km
    FROM v_warnings WHERE triggered_at IS NOT NULL
    UNION ALL
    SELECT 'drive', end_at, CAST(NULL AS VARCHAR), km FROM v_trip_segments WHERE gap_hours <= 3
)
SELECT s.kind, s.at_utc, s.code, s.km,
       timezone(c.zone, make_timestamptz(epoch_us(s.at_utc))) AS local_at
FROM src s CROSS JOIN cfg c;

-- -------------------------------------------------- unusual status reports (M64)
-- Each reason a report is UNLIKE THIS CAR'S OTHER REPORTS (all of its data), never a fault. Two kinds of report:
-- `status` (the remote-status snapshots of v_vehicle_status) and `doors` (v_door_status). Nothing is scored
-- for a kind with fewer than 30 reports. Numeric features get a ROBUST z-score, (value - median) / scale with
-- scale = 1.4826 x the median absolute deviation, but never under the gauge's own step (the car's values are
-- so regular that the deviation is often 0); only the unusual side counts, from z = 3.5:
--   fuel_drop_parked  points the fuel level FELL between two consecutive status reports while the odometer
--                     moved less than 1 km (a rise counts as 0; a rise of 5 points or more is a fill-up and the
--                     pair is left out; from 10 such pairs; scale at least 1 point)
--   tire_spread       highest minus lowest of the four pressures (scale at least 5 kPa)
-- Categorical features are unusual when fewer than 1% of the reports of that kind share the value:
--   hour              the car's LOCAL hour of the report (`value` = the hour)
--   open              the set of open doors, trunk, hood and hazard lights (`label`, comma-separated); a report
--                     with nothing open is never unusual for this
-- `share_pct` = the share of reports with that value; `usual_low` / `usual_high` = the 10th and 90th
-- percentile of a numeric feature. A value the car flagged Invalid is NULL in the views and never scored.
CREATE OR REPLACE VIEW v_unusual_reasons AS
WITH cfg AS (
    SELECT coalesce(max(value) FILTER (WHERE key = 'car_timezone'), 'UTC') AS zone FROM ref_settings
), st AS (
    SELECT created_at, odometer_km, fuel_level_pct,
           lag(odometer_km) OVER w AS prev_odometer, lag(fuel_level_pct) OVER w AS prev_fuel,
           greatest(tire_fl_kpa, tire_fr_kpa, tire_rl_kpa, tire_rr_kpa)
             - least(tire_fl_kpa, tire_fr_kpa, tire_rl_kpa, tire_rr_kpa) AS spread
    FROM v_vehicle_status WINDOW w AS (ORDER BY created_at)
), status_n AS (
    SELECT count(*) AS n FROM st
), values_ AS (
    SELECT created_at, 'fuel_drop_parked' AS feature, greatest(prev_fuel - fuel_level_pct, 0) AS x, 1.0 AS floor
    FROM st
    WHERE fuel_level_pct IS NOT NULL AND prev_fuel IS NOT NULL AND odometer_km IS NOT NULL
      AND prev_odometer IS NOT NULL AND odometer_km - prev_odometer < 1 AND fuel_level_pct - prev_fuel < 5
    UNION ALL
    SELECT created_at, 'tire_spread', spread, 5.0 FROM st WHERE spread IS NOT NULL
), centre AS (
    SELECT feature, median(x) AS m, quantile_cont(x, 0.1) AS lo, quantile_cont(x, 0.9) AS hi, count(*) AS n,
           any_value(floor) AS floor
    FROM values_ GROUP BY feature
), spread_ AS (
    SELECT v.feature, greatest(1.4826 * median(abs(v.x - c.m)), any_value(c.floor)) AS scale
    FROM values_ v JOIN centre c USING (feature) GROUP BY v.feature
), numeric AS (
    SELECT v.created_at, 'status' AS kind, v.feature, v.x AS value, CAST(NULL AS VARCHAR) AS label,
           CAST(NULL AS DOUBLE) AS share_pct, round((v.x - c.m) / s.scale, 1) AS z,
           c.lo AS usual_low, c.hi AS usual_high
    FROM values_ v JOIN centre c USING (feature) JOIN spread_ s USING (feature) CROSS JOIN status_n n
    WHERE n.n >= 30 AND (v.feature <> 'fuel_drop_parked' OR c.n >= 10) AND (v.x - c.m) / s.scale >= 3.5
), reports AS (
    SELECT 'status' AS kind, created_at FROM v_vehicle_status
    UNION ALL
    SELECT 'doors', created_at FROM v_door_status
), hours AS (
    SELECT r.kind, r.created_at, hour(timezone(c.zone, make_timestamptz(epoch_us(r.created_at)))) AS h
    FROM reports r CROSS JOIN cfg c
), kinds AS (
    SELECT kind, count(*) AS n FROM reports GROUP BY kind
), hour_counts AS (
    SELECT kind, h, count(*) AS c FROM hours GROUP BY kind, h
), rare_hours AS (
    SELECT h.created_at, h.kind, 'hour' AS feature, CAST(h.h AS DOUBLE) AS value, CAST(NULL AS VARCHAR) AS label,
           round(100.0 * hc.c / k.n, 1) AS share_pct, CAST(NULL AS DOUBLE) AS z,
           CAST(NULL AS DOUBLE) AS usual_low, CAST(NULL AS DOUBLE) AS usual_high
    FROM hours h JOIN hour_counts hc USING (kind, h) JOIN kinds k USING (kind)
    WHERE k.n >= 30 AND hc.c < 0.01 * k.n
), open_sets AS (
    SELECT created_at,
           concat_ws(',', CASE WHEN door_driver <> 0 THEN 'door_driver' END,
                          CASE WHEN door_passenger <> 0 THEN 'door_passenger' END,
                          CASE WHEN door_rear_left <> 0 THEN 'door_rear_left' END,
                          CASE WHEN door_rear_right <> 0 THEN 'door_rear_right' END,
                          CASE WHEN trunk <> 0 THEN 'trunk' END,
                          CASE WHEN hood <> 0 THEN 'hood' END,
                          CASE WHEN hazard_switch <> 0 THEN 'hazard' END) AS open_key
    FROM v_door_status
), open_counts AS (
    SELECT open_key, count(*) AS c FROM open_sets GROUP BY open_key
), rare_open AS (
    SELECT o.created_at, 'doors' AS kind, 'open' AS feature, CAST(NULL AS DOUBLE) AS value, o.open_key AS label,
           round(100.0 * oc.c / k.n, 1) AS share_pct, CAST(NULL AS DOUBLE) AS z,
           CAST(NULL AS DOUBLE) AS usual_low, CAST(NULL AS DOUBLE) AS usual_high
    FROM open_sets o JOIN open_counts oc USING (open_key) JOIN kinds k ON k.kind = 'doors'
    WHERE k.n >= 30 AND o.open_key <> '' AND oc.c < 0.01 * k.n
)
SELECT * FROM numeric
UNION ALL SELECT * FROM rare_hours
UNION ALL SELECT * FROM rare_open;

-- ----------------------------------------------------------- who rides (M37)
-- The seat belts of each status snapshot: 1 = buckled, 0 = not, NULL = unknown or not sent. The first-row
-- signals come as value/validity pairs, the rear ones as plain columns. The third-row belts are not read (a
-- CX-5 has no third row: they read 1 almost always). The seat sensors are read since M72, when the platform
-- documents their values (v_seat_sensors).
CREATE OR REPLACE VIEW v_occupancy AS
SELECT created_at,
       max(value_num) FILTER (WHERE signal = 'firstrowbuckledriver' AND valid IS NOT FALSE) AS driver_belt,
       max(value_num) FILTER (WHERE signal = 'firstrowbucklepsngr' AND valid IS NOT FALSE) AS passenger_belt,
       max(value_num) FILTER (WHERE signal = 'rear_left_seatbelt_used' AND valid IS NOT FALSE) AS rear_left_belt,
       max(value_num) FILTER (WHERE signal = 'rear_right_seatbelt_used' AND valid IS NOT FALSE) AS rear_right_belt,
       -- the seat sensors (occupant classification, M72): raw values, read through ref_signal_values
       max(value_num) FILTER (WHERE signal = 'ocsstatus' AND valid IS NOT FALSE) AS passenger_sensor,
       max(value_num) FILTER (WHERE signal = 'rlocsstatdactl' AND valid IS NOT FALSE) AS rear_left_sensor,
       max(value_num) FILTER (WHERE signal = 'rcocsstatdactl' AND valid IS NOT FALSE) AS rear_center_sensor,
       max(value_num) FILTER (WHERE signal = 'rrocsstatdactl' AND valid IS NOT FALSE) AS rear_right_sensor
FROM signal_readings
WHERE source = 'rts'
GROUP BY created_at;

-- Each seat sensor reading with its documented meaning (M72): only for a platform whose values are known
-- (an empty ref_signal_values gives no rows), and only with the driver's belt buckled, the base of Who rides.
CREATE OR REPLACE VIEW v_seat_sensors AS
WITH seats AS (
    SELECT created_at, driver_belt, 'passenger' AS seat, 'ocsstatus' AS signal, passenger_sensor AS value
    FROM v_occupancy
    UNION ALL SELECT created_at, driver_belt, 'rear_left', 'rlocsstatdactl', rear_left_sensor FROM v_occupancy
    UNION ALL SELECT created_at, driver_belt, 'rear_center', 'rcocsstatdactl', rear_center_sensor FROM v_occupancy
    UNION ALL SELECT created_at, driver_belt, 'rear_right', 'rrocsstatdactl', rear_right_sensor FROM v_occupancy
)
SELECT s.created_at, s.seat, s.value, m.label, m.state
FROM seats s JOIN ref_signal_values m ON m.signal = s.signal AND m.value = s.value
WHERE s.driver_belt = 1;

-- --------------------------------------------------------- diagnostic tool
CREATE OR REPLACE VIEW v_diag_values AS
SELECT r.report_id, r.taken_at, r.odometer_km AS report_odometer_km,
       v.ecu, v.section, v.seq, v.key, v.value, v.value_num, v.unit
FROM diag_values v JOIN v_diag_reports r USING (report_id);

-- Lifetime (_L) and since-reset (_R) distance, fuel and run time per report.
CREATE OR REPLACE VIEW v_diag_summary AS
SELECT report_id, taken_at, report_odometer_km,
       max(value_num) FILTER (WHERE key = 'DT_L') AS lifetime_km,
       max(value_num) FILTER (WHERE key = 'FC_L') AS lifetime_fuel_l,
       round(100 * max(value_num) FILTER (WHERE key = 'FC_L')
             / nullif(max(value_num) FILTER (WHERE key = 'DT_L'), 0), 2) AS lifetime_l_per_100km,
       max(value_num) FILTER (WHERE key = 'DT_R') AS recent_km,
       max(value_num) FILTER (WHERE key = 'FC_R') AS recent_fuel_l,
       round(100 * max(value_num) FILTER (WHERE key = 'FC_R')
             / nullif(max(value_num) FILTER (WHERE key = 'DT_R'), 0), 2) AS recent_l_per_100km,
       max(value_num) FILTER (WHERE key = 'ERT_L') / 3600.0 AS engine_hours,
       -- the tool's lifetime counter, else the OBDLink report's in-use ignition counter (M81)
       coalesce(max(value_num) FILTER (WHERE key = 'IGNCNTR_L'),
                max(value_num) FILTER (WHERE section = 'In-use performance'
                                       AND key = '0x01 Ignition Cycle Counter')) AS ignition_cycles,
       -- M81, the OBDLink report: the check-engine light, the confirmed codes and a few Mode 01 counters
       max(value_num) FILTER (WHERE section = 'Monitor status' AND key = 'MIL') = 1 AS mil_on,
       max(value_num) FILTER (WHERE section = 'Monitor status' AND key = 'Number of Confirmed Codes')
           AS confirmed_codes,
       max(value_num) FILTER (WHERE section = 'Mode 01' AND starts_with(key, '01.31 ')) AS codes_cleared_km,
       max(value_num) FILTER (WHERE section = 'Mode 01' AND starts_with(key, '01.30 ')) AS warmups,
       max(value_num) FILTER (WHERE section = 'Mode 01' AND starts_with(key, '01.21 ')) AS mil_km,
       max(value_num) FILTER (WHERE section = 'Mode 01' AND starts_with(key, '01.42 ')) AS module_voltage
FROM v_diag_values
GROUP BY ALL;

-- Mode 6 on-board monitor results; a value outside [min, max] is a failed test.
CREATE OR REPLACE VIEW v_diag_obd AS
SELECT t.report_id, r.taken_at, t.ecu, t.obdmid, t.test, t.min_value, t.max_value, t.value, t.unit,
       t.value BETWEEN t.min_value AND t.max_value AS in_range,
       -- where the value sits inside its limits: 0 = at min, 1 = at max (NULL if limits are equal)
       (t.value - t.min_value) / nullif(t.max_value - t.min_value, 0) AS position
FROM diag_obd_tests t JOIN v_diag_reports r USING (report_id);

-- Active emission-system (AES) ids: the tool prints id / state pairs.
CREATE OR REPLACE VIEW v_diag_aes AS
SELECT report_id, seq,
       max(value) FILTER (WHERE key = 'AESIDx') AS aes_id,
       max(value) FILTER (WHERE key = 'AESIDx_Activity_State') AS state
FROM diag_values WHERE section = 'AES ID and Status' GROUP BY report_id, seq;

-- One row per distinct freeze frame. The car re-reports the same frame in many read-outs,
-- so frames are keyed by when they were captured, not by read-out.
CREATE OR REPLACE VIEW v_freeze_frames AS
SELECT ecu, dtc_code, failure_type, record_number, snapshot_at,
       count(DISTINCT transaction_id) AS times_reported,
       min(coalesce(triggered_at, copied_at)) AS first_reported_at,
       max(coalesce(triggered_at, copied_at)) AS last_reported_at,
       min(odometer_km) AS odometer_km
FROM dtc_snapshots
GROUP BY ecu, dtc_code, failure_type, record_number, snapshot_at;

-- One value per signal of each DISTINCT freeze frame: the same frame is reported again in later read-outs
-- with identical values, so the values are taken once per (ECU, DTC, record, snapshot time). Used by the
-- fault summary (GET /api/dtcs/frame-summary, M36) and the `low_battery_frame` alert.
CREATE OR REPLACE VIEW v_frame_signals AS
SELECT ecu, dtc_code, record_number, snapshot_at, signal,
       any_value(value_num) AS value_num, min(triggered_at) AS triggered_at
FROM v_dtc_snapshot_signals
GROUP BY ecu, dtc_code, record_number, snapshot_at, signal;

-- The stretch between two of Mazda's status reports (v_trip_segments) that encloses each drive, allowing
-- 15 minutes either side (the car's report may come a little before the log stops); the shortest one wins.
-- Mazda's figures for it are its own estimate: never added to the log's.
CREATE OR REPLACE VIEW v_obd_trip_stretch AS
WITH m AS (
    SELECT t.trip_id, s.start_at, s.end_at, s.km, s.l_per_100km, s.fuel_l,
           row_number() OVER (PARTITION BY t.trip_id ORDER BY s.end_at - s.start_at, s.start_at) AS k
    FROM v_obd_trips t JOIN v_trip_segments s
      ON s.start_at <= t.start_utc + INTERVAL 15 MINUTE AND s.end_at >= t.end_utc - INTERVAL 15 MINUTE
     AND s.start_at < t.end_utc AND s.end_at > t.start_utc
    -- a car fed by its trip logs (M80): its stretches are its drives, so there is no stretch of Mazda's to show
    WHERE NOT EXISTS (SELECT 1 FROM ref_settings WHERE key = 'data_source' AND value = 'trip_logs')
)
SELECT m.trip_id, m.start_at AS stretch_start, m.end_at AS stretch_end,
       round(m.km, 1) AS stretch_km, round(m.l_per_100km, 1) AS stretch_l_per_100km,
       round(m.fuel_l, 2) AS stretch_fuel_l,
       (SELECT count(*) FROM v_obd_trips o
         WHERE o.start_utc < m.end_at AND o.end_utc > m.start_at) AS stretch_trips
FROM m WHERE k = 1;

-- ----------------------------------------------------------- housekeeping
-- Codes seen in the data that have no description yet (fill them in config/codes).
CREATE OR REPLACE VIEW v_unmapped_codes AS
SELECT 'warning' AS kind, code AS code, count(*) AS occurrences
FROM v_warnings WHERE NOT known GROUP BY code
UNION ALL
SELECT 'dtc', dtc_code, count(*) FROM v_dtc_events WHERE NOT known GROUP BY dtc_code
UNION ALL
SELECT 'ecu', d.ecu, count(*) FROM v_dtc_readings d
LEFT JOIN ref_ecus e ON e.ecu = d.ecu
WHERE e.title IS NULL GROUP BY d.ecu
UNION ALL
SELECT 'warning flag', flag, readings_on FROM v_warning_flags WHERE title IS NULL;

-- The commands sent from the MyMazda app (M85). The time is the first event time the record has; with none it is
-- when Mazda registered the record, which is only near the moment of the command (`approximate`).
CREATE OR REPLACE VIEW v_remote_commands AS
SELECT coalesce(requested_at, created_at, completed_at, pushed_at, registered_at) AS at_utc,
       coalesce(requested_at, created_at, completed_at, pushed_at) IS NULL AS approximate,
       request_type, request_status, result_code
FROM remote_commands;
