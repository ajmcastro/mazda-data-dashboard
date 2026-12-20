/** Field lists of the response models in `api/models.py`; a model drops other columns and nulls missing ones. */

export const ODOMETER_DAY = ['day', 'odometer_km', 'km_since_previous', 'days_since_previous']
export const FUEL_MONTH = ['month', 'segments', 'km', 'fuel_l', 'l_per_100km', 'driving_hours', 'avg_speed_kmh']
export const TRIP_SEGMENT = [
  'start_at', 'end_at', 'gap_hours', 'after_reset', 'km', 'fuel_l', 'driving_seconds', 'odometer_delta_km',
  'fuel_level_pct', 'l_per_100km',
]
export const STATUS_POINT = [
  'created_at', 'odometer_km', 'fuel_level_pct', 'range_km', 'trip_km', 'engine_state', 'tire_fl_kpa',
  'tire_fr_kpa', 'tire_rl_kpa', 'tire_rr_kpa',
]
export const DOOR_POINT = [
  'created_at', 'door_driver', 'door_passenger', 'door_rear_left', 'door_rear_right', 'trunk', 'hood',
  'lock_driver', 'lock_passenger', 'hazard_switch', 'light_switch', 'invalid_signals', 'parts_sent',
]
export const ALARM_EVENT = ['created_at', 'burglar_status', 'alarm_reason']
export const LATEST_STATUS = [
  'at', 'fuel_level_pct', 'range_km', 'tire_fl_kpa', 'tire_fr_kpa', 'tire_rl_kpa', 'tire_rr_kpa',
  'tire_measured_at', 'tire_age_minutes', 'tire_stale', 'engine_state',
]
export const TIRE_READING = [
  'reading_at', 'time_known', 'first_snapshot_at', 'last_snapshot_at', 'snapshots', 'age_minutes',
  'last_age_minutes', 'stale', 'tire_fl_kpa', 'tire_fr_kpa', 'tire_rl_kpa', 'tire_rr_kpa',
]
export const WARNING_FREQUENCY = [
  'code', 'title', 'severity', 'known', 'events', 'pct_of_events', 'days_seen', 'first_seen', 'last_seen',
]
export const ACTIVITY_HOUR = ['hour', 'active_days', 'warning_codes', 'km', 'drives']
export const ACTIVITY_WEEKDAY = ['weekday', 'calendar_days', 'active_days', 'warning_days', 'km']
export const FRAME_SIGNAL_SUMMARY = [
  'signal', 'label', 'unit', 'frames', 'min', 'median', 'max', 'baseline_frames', 'baseline_min',
  'baseline_median', 'baseline_max', 'baseline_p10', 'baseline_p90', 'position',
]
export const OCCUPANCY_MONTH = ['month', 'belted_readings', 'passenger_readings', 'rear_readings']
export const SEAT_SENSOR = [
  'seat', 'readings', 'occupied_readings', 'latest_value', 'latest_label', 'latest_state', 'latest_at',
]
export const SIGNAL_VALUE = ['signal', 'value', 'label', 'state']
export const REFUEL = [
  'before_at', 'after_at', 'level_before', 'level_after', 'points', 'gap_hours', 'odometer_km', 'doubtful', 'litres',
  'km_since_previous', 'used_since_previous_l', 'l_per_100km_since_previous', 'est_cost', 'paid', 'paid_litres',
  'payments', 'confidence', 'days_off', 'litres_differ',
]
export const FUEL_PAYMENT = ['paid_on', 'paid', 'litres']
export const FORECAST = [
  'as_of', 'odometer_km', 'km_per_day_30d', 'km_per_day_90d', 'km_per_year', 'oil_left_km', 'oil_days_first', 'oil_days_last',
  'oil_date_first', 'oil_date_last', 'mileage_limit_km', 'year_start', 'year_end', 'year_km', 'year_counted_from',
  'year_projected_km', 'year_over_km',
]
export const WHEEL_FORECAST = [
  'wheel', 'measurements', 'span_days', 'current_kpa', 'last_at', 'refilled_at', 'enough', 'kpa_per_week', 'losing',
  'below_limit', 'days_left', 'reaches_limit_on',
]
export const SERVICE_ENTRY = ['date', 'kind', 'note', 'odometer_km']
export const SERVICE_SUGGESTION = ['kind', 'reason', 'date', 'odometer_km']
export const DAY_ENTRY = [
  'kind', 'at', 'until', 'local', 'local_until', 'code', 'title', 'severity', 'n', 'km', 'l_per_100km', 'odometer_km',
  'fuel_level_pct', 'd_fuel_pct', 'tire_min_kpa', 'litres', 'doubtful', 'text', 'ref', 'engine_state', 'alarm_status',
  'alarm_reason',
]
export const DRIVING_BAND = ['band', 'min_km', 'max_km', 'stretches', 'km', 'fuel_l', 'l_per_100km']
export const DRIVING_BAND_TOTAL = [...DRIVING_BAND, 'driving_hours', 'avg_speed_kmh']
export const DATA_KIND = ['kind', 'first_at', 'last_at', 'records', 'days']
export const DATA_GAP = ['from_at', 'to_at', 'hours']
export const INVALID_SIGNAL = ['source', 'signal', 'readings', 'invalid', 'pct']
export const WARNING_DAY = ['day', 'code', 'events']
export const WARNING_EVENT = ['transaction_id', 'triggered_at', 'odometer_km', 'code', 'title', 'severity', 'known']
export const DTC_FREQUENCY = [
  'ecu', 'ecu_title', 'dtc_code', 'failure_type', 'title', 'severity', 'readouts', 'first_seen', 'last_seen',
  'first_odometer_km', 'last_odometer_km', 'active_in_latest_readout', 'unconfirmed', 'last_answer_at',
]
export const DTC_EVENT = [
  'transaction_id', 'event_at', 'odometer_km', 'ecu', 'dtc_code', 'failure_type', 'title', 'severity',
  'failure_type_title', 'system', 'confirmed', 'pending', 'test_failed', 'warning_indicator',
]
export const READOUT = ['transaction_id', 'event_at', 'odometer_km', 'faults', 'read_errors', 'ecus_reported']
export const SNAPSHOT_SIGNAL = ['transaction_id', 'record_number', 'snapshot_at', 'odometer_km', 'signal', 'value', 'value_num']
export const UNMAPPED_CODE = ['kind', 'code', 'occurrences']
export const ALERT = [
  'alert_id', 'dedup_key', 'rule', 'severity', 'title', 'detail', 'link', 'occurred_at', 'created_at', 'status', 'acknowledged_at',
]
export const DIAG_REPORT_INFO = ['report_id', 'source_file', 'vin', 'taken_at', 'odometer_km', 'values', 'dtcs', 'obd_tests', 'obdlink']
export const DIAG_SUMMARY = [
  'lifetime_km', 'lifetime_fuel_l', 'lifetime_l_per_100km', 'recent_km', 'recent_fuel_l', 'recent_l_per_100km',
  'engine_hours', 'ignition_cycles', 'mil_on', 'confirmed_codes', 'codes_cleared_km', 'warmups', 'mil_km',
  'module_voltage',
]
export const OBD_TEST = ['ecu', 'obdmid', 'test', 'min_value', 'max_value', 'value', 'unit', 'in_range', 'position']
export const AES_STATE = ['aes_id', 'state']
export const DIAG_HISTORY = [
  'report_id', 'source_file', 'taken_at', 'odometer_km', 'lifetime_km', 'lifetime_fuel_l', 'lifetime_l_per_100km',
  'engine_hours', 'ignition_cycles', 'monitors_total', 'monitors_passed', 'dtcs_listed',
  'obdlink', 'mil_on', 'codes_cleared_km',
]
export const DIAG_DELTA = ['ecu', 'section', 'key', 'unit', 'a', 'b', 'delta']
export const CONTEXT_WARNING = ['triggered_at', 'code', 'title', 'severity']
export const CONTEXT_FAULT = ['ecu', 'dtc_code', 'failure_type', 'title']
export const MONTH_METRICS = [
  'month', 'days_in_month', 'days_covered', 'partial', 'distance_km', 'l_per_100km', 'fuel_l_est', 'currency',
  'cost_per_100km', 'fuel_cost_est', 'drives',
  'days_driven', 'driving_hours', 'avg_speed_kmh', 'warning_events', 'warning_codes', 'fault_readouts',
  'distinct_faults', 'new_faults', 'tire_avg_kpa', 'tire_min_kpa',
]
export const GARAGE = [
  'has_data', 'vin', 'odometer_km', 'odometer_at', 'last_reading_at', 'from_day', 'to_day', 'km_last_30_days',
  'fuel_l_30d', 'l_per_100km_30d', 'fuel_cost_30d', 'cost_per_100km_30d', 'currency', 'fuel_level_pct', 'range_km', 'oil_remaining_km', 'oil_read_at', 'oil_date_first', 'oil_date_last', 'alerts_new', 'active_faults', 'unconfirmed_faults', 'car_warnings_on',
  'trips', 'trips_km', 'trips_litres', 'last_trip_local',
]
export const OIL_STEP = ['read_at', 'odometer_km', 'remaining_km', 'serviced']
export const CAR_WARNING_FLAG = ['flag', 'label', 'is_on', 'value', 'last_read_at', 'readings', 'episodes', 'since']
export const CAR_WARNING_EPISODE = ['flag', 'label', 'started_at', 'last_on_at', 'readings', 'max_value', 'ongoing']
export const WARNING_FLAG = [
  'flag', 'area', 'bit', 'title', 'severity', 'notes', 'readings', 'readings_on', 'pct_on', 'first_on_at',
  'last_on_at', 'on_now', 'max_value', 'first_on_report_day', 'episodes',
]
export const WARNING_FLAG_EPISODE = ['flag', 'started_at', 'last_on_at', 'readings', 'max_value', 'ongoing']
export const HINT_WARNING = ['code', 'title', 'severity', 'known', 'on_with', 'off_with', 'share_on', 'share_off']
export const HINT_FAULT = ['ecu', 'dtc_code', 'failure_type', 'title', 'severity', 'on_with', 'off_with', 'share_on', 'share_off']
export const PATTERN_CODE = ['code', 'title', 'role', 'pct']
export const COMMON_CODE = ['code', 'title', 'pct']
export const PATTERN_FAULT = ['ecu', 'dtc_code', 'title', 'episodes', 'pct', 'pct_all']

/** Trip logs of an OBD adapter (M74): fields of ObdTrip and friends in api/models.py, in order. */
export const OBD_TRIP = [
  'trip_id', 'source_file', 'start_utc', 'end_utc', 'local', 'local_until', 'duration_s', 'signals', 'readings',
  'odometer_start_km', 'odometer_end_km', 'km', 'km_from', 'litres', 'fuel_from', 'l_per_100km', 'idle_s', 'engine_off_s', 'moving_s',
  'moving_speed_kmh', 'max_speed_kmh', 'coolant_start_c', 'coolant_end_c', 'warm_after_s', 'start_voltage_min',
  'module_voltage_median', 'hybrid_soc_start', 'hybrid_soc_end', 'ltft_median', 'app_km', 'app_fuel_l', 'app_idle_s',
  'stretch_start', 'stretch_end', 'stretch_km', 'stretch_l_per_100km', 'stretch_fuel_l', 'stretch_trips',
]
export const OBD_GEAR = ['gear', 'seconds']
/** M78: ObdTripMore and the trip detail's lists, in the order of api/models.py. */
export const OBD_TRIP_MORE = [
  'litres_standing', 'litres_moving', 'slowing_s', 'fuel_cut_s', 'power_max_kw', 'ah_positive', 'ah_negative',
  'current_slowing_a', 'current_speeding_up_a', 'boost_max_kpa', 'dpf_start', 'dpf_end', 'dpf_regen', 'dpf_dp_max',
  'intake_start_c', 'catalyst_max_c', 'since_clear_km', 'since_clear_warmups', 'unlogged_km_before',
]
export const OBD_BAND = ['band', 'seconds', 'km', 'litres', 'has_fuel']
export const OBD_MAP_CELL = ['rpm_from', 'load_from', 'seconds']
export const OBD_PEDAL_BIN = ['pedal_from', 'seconds']
export const OBD_GEAR_GROUP = ['k', 'kmh_per_1000rpm', 'seconds', 'clear']
export const OBD_PID_STATS = ['pid', 'name', 'unit', 'readings', 'min', 'median', 'max']
export const OBD_PID = ['pid', 'name', 'unit', 'trips', 'readings']
