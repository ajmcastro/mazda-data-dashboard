"""Response models. They double as the OpenAPI contract the frontend types are built from."""

from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel


class Health(BaseModel):
    status: str
    database: str
    has_data: bool
    writable: bool = False  # this server may edit the model's own files (the service log); never the phone


class ModelBody(BaseModel):
    """A model's outer dimensions (mm) and steering side, from `body:` in its model.yaml. The 3D drawing of the
    car uses them; a dimension that is not given is drawn in proportion to a generic car."""

    length_mm: float | None = None
    width_mm: float | None = None
    height_mm: float | None = None
    wheelbase_mm: float | None = None
    track_mm: float | None = None
    wheel_diameter_mm: float | None = None
    steering: Literal["left", "right"] = "left"
    shape: str = (
        "generic"  # the outline the 3D drawing uses (SHAPES in mazda_dash/models.py)
    )


class ModelUnit(BaseModel):
    """A control unit the owner placed in `layout.yaml`: a zone, or a position as fractions of the car."""

    ecu: str
    zone: str | None = None  # engine bay, dashboard, under front seats, rear, roof
    at: list[float] | None = (
        None  # along from the front, across from the left, up from the ground (0 to 1)
    )
    source: str | None = None  # how the owner knows


class ModelInfo(BaseModel):
    id: str
    name: str
    platform: str | None = None
    default: bool
    hidden_pages: list[str] = []
    body: ModelBody | None = None
    layout: list[ModelUnit] = []
    mesh: bool = False  # the owner's own 3D model (M73): GET /api/car-mesh serves it
    has_data: bool
    first_day: date | None = (
        None  # of Mazda's data (the status reports): none for a car known only from its logs
    )
    last_day: date | None = None
    trip_logs: bool = False  # the database holds trip logs of an OBD adapter (M74); with no first_day: logs only (M75)
    diag_reports: bool = False  # the database holds a diagnostic report (M83): a logs-only car then has Diagnostics
    data_source: str = "mazda"  # M80: "trip_logs" when the shared views' figures come from the trip logs


class Garage(BaseModel):
    """One car's headline figures for the "All cars" page. State figures (alerts, faults, oil, car warnings)
    are the latest; the distance is for the 30 days up to the newest day with data."""

    has_data: bool
    vin: str | None = None
    odometer_km: float | None = None
    odometer_at: datetime | None = None
    last_reading_at: datetime | None = None  # the newest data point of any kind
    from_day: date | None = None  # the 30 days the distance is for
    to_day: date | None = None
    km_last_30_days: float | None = None
    fuel_level_pct: float | None = None
    range_km: float | None = None
    # fuel and cost of the same 30 days (estimates: distance x the average, see the overview and Trends)
    fuel_l_30d: float | None = None
    l_per_100km_30d: float | None = None
    fuel_cost_30d: float | None = None  # None without a fuel price
    cost_per_100km_30d: float | None = None
    currency: str | None = None  # of the cost figures
    oil_remaining_km: float | None = None
    oil_read_at: datetime | None = None
    oil_date_first: str | None = (
        None  # the forecast's two dates (M52); None without a countdown or a pace
    )
    oil_date_last: str | None = None
    alerts_new: int = 0
    active_faults: int = 0
    unconfirmed_faults: int = 0  # listed at its last answer by a unit that did not answer the latest read-out (M85)
    car_warnings_on: list[
        str
    ] = []  # labels of the car's own warning flags that are on now
    # the car's trip logs (M75), apart from Mazda's figures and never added to them: every logged drive, the
    # distance and the litres the logs measured (litres only when every drive has them), the newest drive's
    # local start; for a car known only from its logs this is the whole card
    trips: int = 0
    trips_km: float | None = None
    trips_litres: float | None = None
    last_trip_local: str | None = None


class LatestStatus(BaseModel):
    at: datetime | None = None
    fuel_level_pct: float | None = None
    range_km: float | None = None
    tire_fl_kpa: float | None = None
    tire_fr_kpa: float | None = None
    tire_rl_kpa: float | None = None
    tire_rr_kpa: float | None = None
    tire_measured_at: datetime | None = None  # when the car measured them (UTC)
    tire_age_minutes: float | None = (
        None  # how much older than `at` the measurement was
    )
    tire_stale: bool | None = None
    engine_state: float | None = (
        None  # raw; the platform's documented values put it into words (M72)
    )


class AlarmEvent(BaseModel):
    created_at: datetime
    burglar_status: float | None = None
    alarm_reason: float | None = None


class Overview(BaseModel):
    vin: str | None = None
    odometer_km: float | None = None
    odometer_at: datetime | None = None
    data_from: datetime | None = None
    data_to: datetime | None = None
    range_from: date | None = None
    range_to: date | None = None
    has_data_in_range: bool = False
    km_in_range: float | None = None
    lifetime_l_per_100km: float | None = None
    l_per_100km_in_range: float | None = None
    cost_per_100km_in_range: float | None = (
        None  # estimate; None when no fuel price is set
    )
    currency: str | None = None
    status: LatestStatus
    warnings_total: int
    warnings_in_range: int
    active_faults: int
    unconfirmed_faults: int = 0  # listed at its last answer by a unit that did not answer the latest read-out (M85), never counted as active
    faults_seen: int
    unmapped_codes: int
    alerts_new: int = 0
    last_alarm: AlarmEvent | None = None


class DataSpan(BaseModel):
    first_day: date | None = None
    last_day: date | None = None


class OdometerDay(BaseModel):
    day: date
    odometer_km: float
    km_since_previous: float | None = None
    days_since_previous: int | None = None


class FuelMonth(BaseModel):
    month: str
    segments: int
    km: float | None = None
    fuel_l: float | None = None
    l_per_100km: float | None = None
    driving_hours: float | None = None
    avg_speed_kmh: float | None = None


class TripSegment(BaseModel):
    start_at: datetime
    end_at: datetime
    gap_hours: float
    after_reset: bool
    km: float
    fuel_l: float
    driving_seconds: float | None = None
    odometer_delta_km: float | None = None
    fuel_level_pct: float | None = None
    l_per_100km: float | None = None


class StatusPoint(BaseModel):
    created_at: datetime
    odometer_km: float | None = None
    fuel_level_pct: float | None = None
    range_km: float | None = None
    trip_km: float | None = None
    engine_state: float | None = None
    tire_fl_kpa: float | None = None
    tire_fr_kpa: float | None = None
    tire_rl_kpa: float | None = None
    tire_rr_kpa: float | None = None


class TireReading(BaseModel):
    """One tire-pressure MEASUREMENT (snapshots that repeat it are folded into it)."""

    reading_at: datetime  # when it was measured (UTC); the first snapshot's time if time_known is false
    time_known: bool
    first_snapshot_at: datetime
    last_snapshot_at: datetime
    snapshots: int
    age_minutes: float | None = None  # age of the measurement when first seen
    last_age_minutes: float | None = None  # ... and when last seen
    stale: bool | None = None
    tire_fl_kpa: float | None = None
    tire_fr_kpa: float | None = None
    tire_rl_kpa: float | None = None
    tire_rr_kpa: float | None = None


class DoorPoint(BaseModel):
    created_at: datetime
    door_driver: float | None = None
    door_passenger: float | None = None
    door_rear_left: float | None = None
    door_rear_right: float | None = None
    trunk: float | None = None
    hood: float | None = None
    lock_driver: float | None = None
    lock_passenger: float | None = None
    hazard_switch: float | None = None
    light_switch: float | None = None
    invalid_signals: int
    # the doors, trunk and hood the report carries at all (M76), comma-separated: a part not listed is not sent
    parts_sent: str | None = None


class WarningFrequency(BaseModel):
    code: str
    title: str
    severity: str
    known: bool
    events: int
    pct_of_events: float
    days_seen: int
    first_seen: datetime
    last_seen: datetime


class WarningDay(BaseModel):
    day: date
    code: str
    events: int


class ActivityHour(BaseModel):
    hour: int  # 0-23, the car's local time
    active_days: int  # distinct local days with a warning or a drive in this hour
    warning_codes: int  # distinct warning codes raised in this hour
    km: float
    drives: int


class ActivityWeekday(BaseModel):
    weekday: int  # 0 = Monday ... 6 = Sunday, the car's local time
    calendar_days: int  # days of this weekday between the first and the last activity in the period
    active_days: int  # of those, days with a warning or a drive
    warning_days: int
    km: float


class ActivityPattern(BaseModel):
    time_zone: str
    hours: list[ActivityHour]  # empty when the period has no activity
    weekdays: list[ActivityWeekday]


class WarningEvent(BaseModel):
    transaction_id: str
    triggered_at: datetime | None = None
    odometer_km: float | None = None
    code: str
    title: str
    severity: str
    known: bool


class WarningPage(BaseModel):
    total: int
    items: list[WarningEvent]


class DtcFrequency(BaseModel):
    ecu: str
    ecu_title: str | None = None
    dtc_code: str
    failure_type: str | None = None
    title: str
    severity: str
    readouts: int
    first_seen: datetime
    last_seen: datetime
    first_odometer_km: float | None = None
    last_odometer_km: float | None = None
    active_in_latest_readout: bool
    unconfirmed: bool = False  # listed at its last answer by a unit that did not answer the latest read-out (M85)
    last_answer_at: datetime | None = (
        None  # the unit's newest read-out that was not a read error
    )


class DtcEvent(BaseModel):
    transaction_id: str
    event_at: datetime
    odometer_km: float | None = None
    ecu: str
    dtc_code: str
    failure_type: str | None = None
    title: str
    severity: str
    failure_type_title: str | None = None
    system: str | None = None
    confirmed: bool | None = None
    pending: bool | None = None
    test_failed: bool | None = None
    warning_indicator: bool | None = None


class Readout(BaseModel):
    transaction_id: str
    event_at: datetime
    odometer_km: float | None = None
    faults: int
    read_errors: int
    ecus_reported: int


class SnapshotSignal(BaseModel):
    transaction_id: str
    record_number: str | None = None
    snapshot_at: datetime | None = None
    odometer_km: float | None = None
    signal: str
    value: str | None = None
    value_num: float | None = None


class UnmappedCode(BaseModel):
    kind: str
    code: str
    occurrences: int


class Alert(BaseModel):
    alert_id: int
    dedup_key: str | None = (
        None  # the rule's own key (a wheel, a flag, a code): what the alert is about (M55)
    )
    rule: str
    severity: str
    title: str
    detail: str | None = None
    link: str | None = None
    occurred_at: datetime | None = None
    created_at: datetime
    status: str
    acknowledged_at: datetime | None = None


class Acknowledged(BaseModel):
    acknowledged: int


class DiagReportInfo(BaseModel):
    report_id: str
    source_file: str
    vin: str | None = None
    taken_at: datetime | None = None
    odometer_km: float | None = None
    values: int
    dtcs: int
    obd_tests: int
    obdlink: bool = False  # the OBDLink app's report (M81), not the diagnostic tool's


class DiagSummary(BaseModel):
    lifetime_km: float | None = None
    lifetime_fuel_l: float | None = None
    lifetime_l_per_100km: float | None = None
    recent_km: float | None = None
    recent_fuel_l: float | None = None
    recent_l_per_100km: float | None = None
    engine_hours: float | None = None
    ignition_cycles: float | None = None
    # M81, from an OBDLink report (None for the diagnostic tool's)
    mil_on: bool | None = None
    confirmed_codes: float | None = None
    codes_cleared_km: float | None = None
    warmups: float | None = None
    mil_km: float | None = None
    module_voltage: float | None = None


class DiagValue(BaseModel):
    key: str
    value: str | None = None
    value_num: float | None = None
    unit: str | None = None


class DiagSection(BaseModel):
    ecu: str | None = None
    name: str
    items: list[DiagValue]


class DiagDtc(BaseModel):
    dtc_code: str
    failure_type: str | None = None
    status_byte: str | None = None
    title: str | None = None


class DiagDtcGroup(BaseModel):
    list_name: str
    ecu: str | None = None
    dtcs: list[DiagDtc]


class ObdTest(BaseModel):
    ecu: str | None = None
    obdmid: str
    test: str
    min_value: float | None = None
    max_value: float | None = None
    value: float | None = None
    unit: str | None = None
    in_range: bool | None = None
    position: float | None = None


class AesState(BaseModel):
    aes_id: str
    state: str | None = None


class DiagReport(BaseModel):
    info: DiagReportInfo
    summary: DiagSummary
    sections: list[DiagSection]
    dtc_lists: list[DiagDtcGroup]
    obd_tests: list[ObdTest]
    aes: list[AesState]


class DiagFrame(BaseModel):
    ecu: str | None = None
    dtc_code: str
    failure_type: str | None = None
    status_byte: str | None = None
    record_number: str | None = None
    signals: list[DiagValue]


class DiagDelta(BaseModel):
    ecu: str | None = None
    section: str | None = None
    key: str
    unit: str | None = None
    a: float
    b: float
    delta: float


class FrameSignal(BaseModel):
    signal: str
    value: str | None = None
    value_num: float | None = None


class FreezeFrame(BaseModel):
    frame_id: str
    record_number: str | None = None
    snapshot_at: datetime | None = None
    first_reported_at: datetime | None = None
    last_reported_at: datetime | None = None
    times_reported: int
    odometer_km: float | None = None
    signals: list[FrameSignal]


class FrameSignalSummary(BaseModel):
    signal: str
    label: str
    unit: str | None = None
    frames: int  # this fault's distinct frames that have a value for the signal
    min: float | None = None
    median: float | None = None
    max: float | None = None
    baseline_frames: int  # frames of all OTHER faults with a value
    baseline_min: float | None = None
    baseline_median: float | None = None
    baseline_max: float | None = None
    baseline_p10: float | None = None
    baseline_p90: float | None = None
    # where this fault's median sits among the other faults' frames: at or below their lowest tenth ("low"),
    # at or above their highest tenth ("high"), or null (in between, too few frames, or no spread)
    position: Literal["low", "high"] | None = None


class FaultFrameSummary(BaseModel):
    ecu: str
    dtc_code: str
    frames: int  # distinct freeze frames of this fault that have signal values
    baseline_frames: int  # the same for all other faults
    signals: list[FrameSignalSummary]


class OccupancyMonth(BaseModel):
    month: str
    belted_readings: int
    passenger_readings: int
    rear_readings: int


class SeatSensor(BaseModel):
    """One seat's sensor (occupant classification, M72) among the snapshots with the driver's belt buckled.
    A sensor reads a weight, so "occupied" can be a bag as well as a person."""

    seat: str  # passenger, rear_left, rear_center, rear_right
    readings: int  # readings with a documented value other than Unknown
    occupied_readings: int  # of those, read Occupied
    latest_value: float | None = None  # the newest reading in the period, raw
    latest_label: str | None = (
        None  # and its documented label (English; the page translates it)
    )
    latest_state: str | None = None  # ok, info, attention (Malfunction) or unknown
    latest_at: datetime | None = None


class Occupancy(BaseModel):
    available: bool  # the car sent the driver's belt in the period
    readings: int  # status snapshots with a valid driver's belt value
    belted_readings: (
        int  # of those, with the driver's belt buckled: the base of every share
    )
    passenger_readings: int  # belted readings with the front passenger's belt buckled
    rear_readings: int  # belted readings with a rear belt (left or right) buckled
    rear_left_readings: int = (
        0  # belted readings with that rear belt buckled (M57: the seats)
    )
    rear_right_readings: int = 0
    driver_only_readings: int  # belted readings with no other belt buckled
    months: list[OccupancyMonth]
    sensors: list[
        SeatSensor
    ] = []  # where the platform documents the seat sensors (M72)


class SignalValue(BaseModel):
    signal: str
    value: float
    label: str  # English; both apps translate it
    state: str  # ok, info, attention or unknown


class SignalValues(BaseModel):
    """What the values of some signals mean, as Mazda documents them for the model's platform (M72)."""

    platform: str | None = None
    source: str | None = None
    values: list[SignalValue]


class Refuel(BaseModel):
    """A fill-up: a rise of the fuel level between two consecutive status snapshots (PLAN.md M47). When it
    happened is only known to lie between the two."""

    before_at: datetime  # the last snapshot before it
    after_at: datetime  # the first snapshot after it
    level_before: float  # fuel level in points of the gauge (%)
    level_after: float
    points: float  # the rise
    gap_hours: float  # the time between the two snapshots
    odometer_km: float | None = None
    doubtful: bool  # a small rise, or one seen across a long silence
    litres: float | None = (
        None  # needs gauge_litres or tank_litres; a lower bound (fuel burned in between is not seen)
    )
    km_since_previous: float | None = None
    used_since_previous_l: float | None = (
        None  # by the gauge, from the previous fill-up to this one
    )
    l_per_100km_since_previous: float | None = None
    est_cost: float | None = None  # litres x the price in force that day: an estimate
    paid: float | None = None  # what the owner noted paying (fuel_log.yaml)
    paid_litres: float | None = None
    payments: int = 0  # how many noted payments it adds up
    confidence: str | None = (
        None  # of the match (M70): high, medium or low; None without a payment
    )
    days_off: int | None = (
        None  # the largest of its payments' days from the two reports' days (0: between)
    )
    litres_differ: bool = False  # a payment's litres and the gauge's do not agree


class FuelPayment(BaseModel):
    """A payment in the fuel log that no fill-up was seen around."""

    paid_on: date
    paid: float
    litres: float | None = None


class Refuels(BaseModel):
    tank_litres: float | None = (
        None  # settings.yaml; without it (or gauge_litres) there are no litres or costs
    )
    gauge_litres: float | None = (
        None  # settings.yaml (M96): what 0 to 100 % of the gauge stands for, used instead of the tank's size
    )
    min_points: float  # a rise under this is doubtful
    currency: str | None = None
    fill_ups: int
    doubtful: int
    litres: float | None = None  # of the fill-ups listed
    est_cost: float | None = None
    paid: float | None = None  # only of the fill-ups that have a payment
    paid_fill_ups: int
    refuels: list[Refuel]  # newest first
    unmatched: list[FuelPayment]


class ImportedFile(BaseModel):
    name: str
    kind: str  # war, dtc-h, dtc-d, dtc-ssr, rts, vis, alt, diag
    status: str  # added, or "already there" (the same content is in the folder)
    saved_as: str | None = (
        None  # the name in the data folder (a short hash is added when the name was taken)
    )


class ImportedRows(BaseModel):
    kind: str
    label: str
    rows: int


class ImportSummary(BaseModel):
    """What one upload changed: the Mac only (the phone gets packs)."""

    imported_at: str
    source: str
    files: list[ImportedFile]
    rows_new: list[ImportedRows]  # only the kinds that gained rows
    newest_day_before: str | None = None
    newest_day_after: str | None = None
    km_since: float | None = None  # the odometer now less before the load
    faults_appeared: list[str]  # in the latest read-out now, not before
    faults_cleared: list[str]
    new_warning_codes: list[str]
    new_alerts: list[str]  # their titles
    open_alerts: int


class Forecast(BaseModel):
    """What the recent pace says about the oil change and the year's distance. Everything is counted from
    `as_of`, the newest day with data, never from today."""

    has_data: bool
    as_of: str | None = None  # the car's local day, YYYY-MM-DD
    odometer_km: float | None = None
    km_per_day_30d: float | None = (
        None  # None: the readings span less than half the window
    )
    km_per_day_90d: float | None = None
    km_per_year: int | None = (
        None  # the 90-day pace (the 30-day one without it) over a year, to 100 km
    )
    oil_left_km: float | None = (
        None  # the car's countdown less what was driven since; None: not sent
    )
    oil_days_first: int | None = None  # at the faster of the two paces
    oil_days_last: int | None = None
    oil_date_first: str | None = None
    oil_date_last: str | None = None
    mileage_limit_km: float | None = None  # settings.yaml `mileage`
    year_start: str | None = None  # the year that contains `as_of`
    year_end: str | None = None
    year_km: float | None = None  # so far this year
    year_counted_from: str | None = (
        None  # when the data starts over a week into the year
    )
    year_projected_km: int | None = None  # at the pace, by `year_end`, to 100 km
    year_over_km: int | None = None  # projected less the limit (negative: under)


class WheelForecast(BaseModel):
    wheel: str  # fl, fr, rl, rr
    measurements: int  # in the window, since a refill if there was one
    span_days: float
    current_kpa: float | None = None  # the wheel's newest measurement
    last_at: datetime | None = None
    refilled_at: datetime | None = None  # the series restarts at a refill
    enough: bool  # enough measurements over enough days for a rate
    kpa_per_week: float | None = (
        None  # against the mean of the other three; negative = losing
    )
    losing: bool
    below_limit: bool  # losing and already at or under the limit
    days_left: int | None = (
        None  # to the limit at this rate; None when it is far or not losing
    )
    reaches_limit_on: str | None = None  # YYYY-MM-DD


class TireForecast(BaseModel):
    limit_kpa: float  # the low-pressure alert's limit (alerts.yaml)
    window_days: int
    min_measurements: int
    min_span_days: int
    wheels: list[
        WheelForecast
    ]  # always in the order fl, fr, rl, rr; empty without measurements


class ServiceEntry(BaseModel):
    date: str  # the car's local day, YYYY-MM-DD
    kind: str  # oil_change, tires, service, software, repair, other
    note: str
    odometer_km: float | None = None


class ServiceSuggestion(BaseModel):
    """Something the data hints at that the log does not have; offered, never added."""

    kind: str
    reason: str  # oil_countdown (it went up) or diagnostic_report (one was taken)
    date: str  # the day it was seen
    odometer_km: float | None = None


class ServiceLog(BaseModel):
    kinds: list[str]
    entries: list[ServiceEntry]  # newest first
    suggestions: list[ServiceSuggestion]


class ServiceEntryIn(BaseModel):
    date: str
    kind: str
    note: str
    odometer_km: float | None = None


class ServiceAdded(BaseModel):
    added: bool  # false: the file already had this entry
    entries: int  # in the log now


class DayEntry(BaseModel):
    """One thing that happened on a day. `kind` says which fields are filled: drive, status, doors, warning,
    readout, alarm, fill_up, diag, alert, service, obd_trip (a drive logged with an OBD adapter, M74: `ref` is
    its trip id, `litres` what its log measured), remote (a command of the MyMazda app, M85: `code` its type,
    `text` its status, `ref` its result code, `doubtful` when only its registration time is known)."""

    kind: str
    at: datetime | None = None  # UTC; a drive's or a fill-up's EARLIER report
    until: datetime | None = (
        None  # a drive's or a fill-up's later report; a warning's last time
    )
    local: str | None = None  # `at` in the car's time zone, "YYYY-MM-DD HH:MM"
    local_until: str | None = None
    code: str | None = None  # warning code; an alert's rule
    title: str | None = None
    severity: str | None = None
    n: int | None = None  # warnings of that code; faults in a read-out
    km: float | None = (
        None  # a drive's distance; a status report's distance since the report before
    )
    l_per_100km: float | None = None
    odometer_km: float | None = None
    fuel_level_pct: float | None = None
    d_fuel_pct: float | None = None  # against the report before; a fill-up's rise
    tire_min_kpa: float | None = None
    litres: float | None = None
    doubtful: bool | None = None
    text: str | None = (
        None  # what is open; fault codes; an alarm's raw codes; an alert's detail
    )
    ref: str | None = None  # read-out transaction id, report id, alert key
    engine_state: float | None = None  # a status report's, raw (M72)
    alarm_status: float | None = (
        None  # an alarm reading's burglar status and reason, raw (M72)
    )
    alarm_reason: float | None = None


class Day(BaseModel):
    date: str | None = (
        None  # the car's local day, YYYY-MM-DD; None for an empty database
    )
    time_zone: str
    first_day: str | None = None
    last_day: str | None = None
    previous: str | None = None  # the nearest day with anything before / after this one
    next: str | None = None
    entries: list[DayEntry]


class MonthForecast(BaseModel):
    """The next 30 days at this pace (M71), as a range from the car's own last 90 days. Estimates throughout."""

    enough: bool  # min_days days with a report in the window
    as_of: date | None = None  # the newest day with data: the forecast starts after it
    window_days: int
    month_days: int
    block_days: int
    replicates: int
    min_days: int
    days_with_data: int  # days of the window with a report
    months_of_data: (
        float  # the whole history, in months: under 12 the forecast knows no seasons
    )
    km_low: float | None = None  # 10th percentile
    km_mid: float | None = None  # 50th
    km_high: float | None = None  # 90th
    l_per_100km: float | None = None  # the consumption used
    consumption_from: date | None = (
        None  # the window's first day, or the last change point (M65) after it
    )
    litres_low: float | None = None
    litres_mid: float | None = None
    litres_high: float | None = None
    price_per_l: float | None = None  # in force on as_of; None without a fuel price
    currency: str | None = None
    cost_low: float | None = None
    cost_mid: float | None = None
    cost_high: float | None = None


class VoltageFrame(BaseModel):
    at: datetime  # the freeze frame's moment
    voltage: float  # Main_ECU_Voltage_Supply, else ECU_Power_Voltage
    ambient: float | None = None  # degrees Celsius
    soc: float | None = None  # SOC_StateOfCharge, %
    state: str  # running, starting (first minute after a start), off, unknown


class VoltageGroup(BaseModel):
    state: str  # running or off
    frames: int
    days: int  # different days
    first_at: datetime | None = None
    last_at: datetime | None = None
    span_days: float
    median: float | None = None
    low: float | None = None
    high: float | None = None
    enough: (
        bool  # min_frames on min_days over min_span_days: the figures below are given
    )
    per_degree: float | None = (
        None  # volts per degree of outside temperature (Theil-Sen)
    )
    per_30_days: float | None = (
        None  # the temperature-adjusted voltage's slope (Theil-Sen)
    )
    flat: bool | None = None  # under 0.05 V per 30 days either way
    change_at: datetime | None = (
        None  # a change point in the adjusted voltage, the first frame after it
    )
    change_before: float | None = None
    change_after: float | None = None


class FrameVoltage(BaseModel):
    """The supply voltage recorded with faults (M68), by engine state, with a trend when there are enough frames."""

    starting_seconds: int
    min_frames: int
    min_days: int
    min_span_days: int
    frames: list[VoltageFrame]
    groups: list[VoltageGroup]


class ComebackWait(BaseModel):
    from_at: datetime  # the first read-out of the unit that no longer listed the fault
    to_at: datetime | None = (
        None  # the read-out that listed it again; None = not back by the newest read-out
    )
    days: float
    back: bool


class StillAway(BaseModel):
    days: int
    pct: float  # Kaplan–Meier: share of the waits still not back after this many days


class FaultComeback(BaseModel):
    ecu: str
    dtc_code: str
    title: str | None = None
    readouts: int  # read-outs in which the unit answered
    listed: int  # of them, those that listed the fault
    first_at: datetime
    last_listed_at: datetime
    last_read_at: datetime  # the unit's newest read-out
    listed_now: bool  # listed in it
    waits: list[ComebackWait]
    ended: int  # waits that ended with the fault listed again
    enough: bool  # ended >= min_ended: the estimate is given
    still_away: list[StillAway]
    median_days: float | None = None


class Comeback(BaseModel):
    """After a fault stopped being listed, how soon it was read out again (M67), for every fault ever listed."""

    min_ended: int
    faults: list[FaultComeback]


class Routine(BaseModel):
    routine: int  # 1 = the routine with the most stretches
    stretches: int
    days: int  # different local days
    km: float
    km_share_pct: float  # of all the grouped stretches' km
    km_median: float
    minutes_median: float | None = (
        None  # driving time, from the stretches that have a positive one
    )
    weekend_pct: float  # ended on a Saturday or Sunday (local)
    hour: float  # typical local hour it ended (circular mean)
    hour_low: float  # 10th and 90th percentile around it
    hour_high: float
    l_per_100km: float | None = None  # from 20 km on


class RoutineMember(BaseModel):
    end_at: datetime
    routine: int | None = None  # None = other


class Routines(BaseModel):
    """The stretches grouped into the car's recurring kinds of stretch (M66), from all its data."""

    enough: bool
    stretches: int
    km: float
    k: int  # groups the method found (some may be too small to be a routine)
    silhouette: float  # how well the groups are apart, -1 to 1
    clear: bool  # silhouette >= min_silhouette
    min_stretches: int
    min_days: int
    min_silhouette: float
    routines: list[Routine]
    other_stretches: int
    other_km: float
    members: list[RoutineMember]


class ConsumptionSegment(BaseModel):
    from_at: datetime  # the start of its first stretch
    to_at: datetime  # the end of its last stretch
    stretches: int  # stretches of stretch_km or more in it
    km: float
    l_per_100km: float  # weighted by distance
    short_pct: float | None = (
        None  # share of all its classified stretches under stretch_km
    )


class ChangePoints(BaseModel):
    """The car's consumption cut into periods of constant level (M65), from all its data; a change point is
    where one segment ends and the next begins. One segment = no change found."""

    min_km: float
    min_stretches: int
    min_step: float
    stretch_km: float
    stretches: int
    km: float
    enough: bool
    segments: list[ConsumptionSegment]


class UnusualReason(BaseModel):
    feature: str  # fuel_drop_parked, tire_spread, hour, open
    value: float | None = None  # the points, the kPa, the local hour
    label: str | None = None  # open: the open parts, comma-separated
    share_pct: float | None = (
        None  # hour, open: share of the reports of that kind with this value
    )
    z: float | None = None  # fuel_drop_parked, tire_spread: the robust z-score
    usual_low: float | None = None  # 10th percentile of the feature
    usual_high: float | None = None  # 90th percentile


class UnusualReport(BaseModel):
    at: datetime
    kind: str  # status (remote-status snapshot) or doors (door report)
    local: str  # the car's local time, YYYY-MM-DD HH:MM
    reasons: list[UnusualReason]


class UnusualReports(BaseModel):
    """The reports of the period least like the car's other reports (M64); what is usual comes from all the
    data. Never a fault."""

    min_reports: int
    threshold_z: float
    rare_pct: float
    status_reports: int  # in the period
    doors_reports: int
    enough_status: bool  # min_reports or more status reports over all the data
    enough_doors: bool
    reports: list[UnusualReport]


class PatternCode(BaseModel):
    code: str
    title: str | None = None  # the owner's description; None when the code has none
    role: str  # core (in 80% or more of the pattern's episodes) or sometimes
    pct: float  # share of the pattern's episodes (all the data) that hold the code


class CommonCode(BaseModel):
    code: str
    title: str | None = None
    pct: float  # share of all episodes that hold the code (90% or more: left out of the grouping)


class PatternFault(BaseModel):
    ecu: str
    dtc_code: str
    title: str | None = None
    episodes: int  # episodes of the pattern in the period with this fault read out within fault_hours
    pct: float  # the same as a share of the pattern's episodes in the period
    pct_all: (
        float  # share of ALL the period's episodes with this fault read out near them
    )


class CodeCompanions(BaseModel):
    code: str
    episodes: int  # episodes (all the data) that hold the code
    codes: list[str]  # the other codes in 80% or more of them (common codes left out)


class WarningPattern(BaseModel):
    pattern: int  # 1 = the pattern with the most episodes over all the data
    episodes: int  # in the period
    episodes_total: int  # over all the data
    recurring: bool  # episodes_total >= min_episodes
    days: int
    first_at: datetime
    last_at: datetime
    median_minutes: float
    codes: list[PatternCode]
    faults: list[PatternFault]


class WarningEpisodes(BaseModel):
    """Warnings grouped into episodes and recurring patterns (M63). Patterns are learned from all the data;
    the period decides which episodes are counted."""

    gap_minutes: int
    min_episodes: int
    fault_hours: int
    episodes: int
    recurring_patterns: int
    one_off_episodes: int
    common: list[CommonCode]
    companions: list[CodeCompanions]
    patterns: list[WarningPattern]


class DrivingBand(BaseModel):
    band: str  # under_5, 5_to_20, 20_to_100, over_100
    min_km: float
    max_km: float | None = None
    stretches: int
    km: float
    fuel_l: float
    l_per_100km: float | None = None  # only from min_km on


class DrivingBandTotal(DrivingBand):
    driving_hours: float
    avg_speed_kmh: float | None = None


class DrivingMonth(BaseModel):
    month: str  # YYYY-MM
    stretches: int  # every stretch of the month, as on Trends
    km: float
    fuel_l: float
    l_per_100km: float | None = None
    bands: list[DrivingBand]  # the stretches put in a band


class DrivingUnclassified(BaseModel):
    stretches: int
    km: float


class DrivingPattern(BaseModel):
    """Stretches of driving (between two consecutive status reports) by length."""

    gap_hours: int  # a stretch whose reports are this far apart is not put in a band
    min_km: int  # a consumption is given only from this distance on
    stretches: int  # put in a band
    km: float
    fuel_l: float
    l_per_100km: float | None = None
    driving_hours: float
    avg_speed_kmh: float | None = None
    unclassified: DrivingUnclassified
    bands: list[DrivingBandTotal]  # always the four
    months: list[DrivingMonth]


class DataKind(BaseModel):
    """One kind of export file (named as in Mazda's file names) and what it covers in the period."""

    kind: str  # war | dtc-h | dtc-d | dtc-ssr | rts | vis | alt | diag | obd (trip logs, M74)
    first_at: datetime | None = None
    last_at: datetime | None = None
    records: int  # events, read-outs, reports; for rts / vis / alt the status snapshots
    days: int  # days with at least one record


class DataGap(BaseModel):
    """A silence between two consecutive status reports."""

    from_at: datetime
    to_at: datetime
    hours: float


class InvalidSignal(BaseModel):
    """A signal the car flagged Invalid at least once (the dashboard never trusts such a reading)."""

    source: str  # rts | vis | alt
    signal: str
    readings: int
    invalid: int
    pct: float


class ObdPid(BaseModel):
    """A PID the trip logs of the period carry (M74): what the adapter read from this car."""

    pid: str  # '01.<pid>' or 'adapter_voltage'
    name: str | None = None  # the OBDLink app's English name (not translated)
    unit: str | None = None
    trips: int
    readings: int


class DataHealth(BaseModel):
    """How much the loaded data can be trusted in a period (PLAN.md M46). Nothing here is a judgement of
    the car: it describes the exports."""

    has_data: bool
    range_from: date | None = (
        None  # the days looked at: the period, or the span of the data
    )
    range_to: date | None = None
    days_in_range: int
    snapshots: int  # status reports in the period
    days_with_status: int  # days with at least one
    gap_threshold_hours: float  # a silence at least this long is listed in `gaps`
    gaps_total: int  # how many there are (`gaps` lists the longest)
    longest_gap_hours: float | None = None
    median_gap_hours: float | None = None  # the usual time between two status reports
    signals_checked: int  # signals whose validity was looked at
    readings_checked: int
    invalid_readings: int
    kinds: list[DataKind]
    gaps: list[DataGap]  # longest first
    invalid: list[InvalidSignal]  # highest share first
    obd_pids: list[ObdPid] = []  # the PIDs the period's trip logs carry (M74), by pid
    obd_unlogged_km: float | None = (
        None  # M80: km driven between the period's logged drives that no log saw
    )


class ContextWarning(BaseModel):
    triggered_at: datetime
    code: str
    title: str
    severity: str


class ContextFault(BaseModel):
    ecu: str
    dtc_code: str
    failure_type: str | None = None
    title: str


class FaultContext(BaseModel):
    event_at: datetime | None = None
    odometer_km: float | None = None
    window_hours: float
    warnings: list[ContextWarning]
    other_faults: list[ContextFault]
    status: StatusPoint | None = None
    status_offset_minutes: float | None = None


class OilStep(BaseModel):
    """A change of the car's oil countdown (the car counts in coarse steps)."""

    read_at: datetime
    odometer_km: float | None = None
    remaining_km: float
    serviced: bool  # the countdown went up: an oil change


class OilService(BaseModel):
    """The car's own countdown to the next oil change (not a calculation)."""

    has_data: bool
    remaining_km: float | None = None
    read_at: datetime | None = None
    odometer_km: float | None = None  # at that reading
    km_since_reading: float | None = (
        None  # driven since, up to the newest odometer value
    )
    interval_started_at: datetime | None = None
    intervals: int = 0  # service intervals seen (1 + number of oil changes)
    steps: list[OilStep]


class CarWarningFlag(BaseModel):
    """One of the car's own warning flags: its latest state (0 = all clear)."""

    flag: str
    label: str
    is_on: bool
    value: float | None = None  # the raw value of the latest reading
    last_read_at: datetime
    readings: int
    episodes: int  # runs of consecutive readings with the flag on
    since: datetime | None = None  # when the current run began, if it is on now


class CarWarningEpisode(BaseModel):
    flag: str
    label: str
    started_at: datetime
    last_on_at: datetime
    readings: int
    max_value: float
    ongoing: bool


class CarWarnings(BaseModel):
    has_data: bool
    all_clear: bool
    flags: list[CarWarningFlag]
    episodes: list[CarWarningEpisode]  # newest first


class WarningFlag(BaseModel):
    """One of the car's 128 warning-lamp bit flags (only flags that ever change are listed)."""

    flag: str
    area: str  # powertrain | body
    bit: int
    title: str | None = (
        None  # your description, from config/models/<id>/codes/warning_flags.yaml
    )
    severity: str
    notes: str | None = None
    readings: int
    readings_on: int
    pct_on: float
    first_on_at: datetime | None = None
    last_on_at: datetime | None = None
    on_now: bool
    max_value: float
    first_on_report_day: bool  # first set on a day a diagnostic report was taken
    episodes: int


class WarningFlagEpisode(BaseModel):
    flag: str
    started_at: datetime
    last_on_at: datetime
    readings: int
    max_value: float
    ongoing: bool


class WarningFlags(BaseModel):
    has_data: bool
    first_read_at: datetime | None = None
    last_read_at: datetime | None = None
    flags: list[WarningFlag]
    episodes: list[WarningFlagEpisode]


class FlagHintWarning(BaseModel):
    code: str
    title: str
    severity: str
    known: bool
    on_with: int  # readings with the flag on that have this warning code nearby
    off_with: int
    share_on: float | None = None  # on_with / all readings with the flag on
    share_off: float | None = None


class FlagHintFault(BaseModel):
    ecu: str
    dtc_code: str
    failure_type: str | None = None
    title: str
    severity: str
    on_with: int
    off_with: int
    share_on: float | None = None
    share_off: float | None = None


class WarningFlagHints(BaseModel):
    """What happens around the times a flag is on. A hint to research from, NOT a meaning."""

    flag: str
    window_hours: float
    on_readings: int
    off_readings: int
    warnings: list[FlagHintWarning]
    faults: list[FlagHintFault]


class MonthMetrics(BaseModel):
    """One calendar month. Metrics are None when the month has no data for them (a gap, not 0)."""

    month: str  # YYYY-MM
    days_in_month: int
    days_covered: int  # days of this month inside the data span and the selected period
    partial: bool
    distance_km: float | None = None
    l_per_100km: float | None = None
    fuel_l_est: float | None = None
    currency: str | None = None  # of the cost figures; None when no fuel price is set
    cost_per_100km: float | None = (
        None  # estimate: reported litres x the price you entered
    )
    fuel_cost_est: float | None = None  # estimate, like fuel_l_est
    drives: int | None = None
    days_driven: int | None = None
    driving_hours: float | None = None
    avg_speed_kmh: float | None = None
    warning_events: int | None = None
    warning_codes: int | None = None
    fault_readouts: int | None = None
    distinct_faults: int | None = None
    new_faults: int | None = None
    tire_avg_kpa: float | None = None
    tire_min_kpa: float | None = None


class DiagHistoryPoint(BaseModel):
    """One diagnostic report, summarised so reports made at different times can be compared."""

    report_id: str
    source_file: str
    taken_at: datetime | None = None
    odometer_km: float | None = None
    lifetime_km: float | None = None
    lifetime_fuel_l: float | None = None
    lifetime_l_per_100km: float | None = None
    engine_hours: float | None = None
    ignition_cycles: float | None = None
    monitors_total: int
    monitors_passed: int
    dtcs_listed: int
    obdlink: bool = False
    mil_on: bool | None = None
    codes_cleared_km: float | None = None


# ------------------------------------------------------------ trip logs of an OBD adapter (M74)


class ObdTrip(BaseModel):
    """One drive logged with an OBD adapter: what its log recorded, and the stretch between two of Mazda's
    status reports that encloses it (Mazda's own estimate, shown next to the log's, never added to it)."""

    trip_id: str
    source_file: str
    start_utc: datetime
    end_utc: datetime
    local: str  # the start in the car's time zone, "YYYY-MM-DD HH:MM"
    local_until: str
    duration_s: float
    signals: int  # PIDs in the log
    readings: int
    odometer_start_km: float | None = None
    odometer_end_km: float | None = None
    km: float | None = None
    km_from: str | None = None  # odometer | speed
    litres: float | None = (
        None  # from the fuel rate PID, else estimated from the air flow (M76)
    )
    fuel_from: str | None = None  # fuel_rate | air_flow
    l_per_100km: float | None = None  # from 1 km
    idle_s: float | None = None  # standing, engine running
    engine_off_s: float | None = None  # standing, engine stopped (stop-start)
    moving_s: float | None = None
    moving_speed_kmh: float | None = None
    max_speed_kmh: float | None = None
    coolant_start_c: float | None = None
    coolant_end_c: float | None = None
    warm_after_s: float | None = (
        None  # coolant first at 80 C; None if it started warm or never got there
    )
    start_voltage_min: float | None = None  # the adapter's lowest in the first minute
    module_voltage_median: float | None = None
    hybrid_soc_start: float | None = None
    hybrid_soc_end: float | None = None
    ltft_median: float | None = None  # long-term fuel trim, %
    app_km: float | None = None  # the OBDLink app's own figures, to compare
    app_fuel_l: float | None = None
    app_idle_s: float | None = None
    stretch_start: datetime | None = (
        None  # None: no stretch of Mazda's data encloses the drive
    )
    stretch_end: datetime | None = None
    stretch_km: float | None = None
    stretch_l_per_100km: float | None = None
    stretch_fuel_l: float | None = None
    stretch_trips: int | None = (
        None  # logged drives inside that stretch (this one included)
    )


class ObdTrips(BaseModel):
    trips: list[ObdTrip]  # every logged drive, newest first


class ObdPoint(BaseModel):
    t_s: float  # seconds from the start of the drive
    value: float


class ObdSeries(BaseModel):
    pid: str
    name: str | None = None
    unit: str | None = None
    points: list[ObdPoint]


class ObdGear(BaseModel):
    gear: int
    seconds: float  # moving in that gear


class ObdPidStats(BaseModel):
    pid: str
    name: str | None = None
    unit: str | None = None
    readings: int
    min: float
    median: float
    max: float


class ObdTripMore(BaseModel):
    """One drive's further figures (M78, ``v_obd_trip_more``); each None when the car did not send what it needs."""

    litres_standing: float | None = None
    litres_moving: float | None = None
    slowing_s: float | None = None  # moving and slower at the next pass
    fuel_cut_s: float | None = (
        None  # of that, with no fuel going in (fuel rate 0, or fuel system status 4)
    )
    power_max_kw: float | None = None  # from the car's own torque values
    ah_positive: float | None = (
        None  # hybrid battery current, ampere-hours either way (the sign as the car sends it)
    )
    ah_negative: float | None = None
    current_slowing_a: float | None = None  # median current while slowing down
    current_speeding_up_a: float | None = None
    boost_max_kpa: float | None = (
        None  # manifold above barometric pressure, when over 5 kPa
    )
    dpf_start: float | None = (
        None  # particulate filter: the car's trigger for a regeneration, % (100 = it starts one)
    )
    dpf_end: float | None = None
    dpf_regen: bool | None = None  # a regeneration status other than 0 was read
    dpf_dp_max: float | None = None  # pressure across the filter, kPa
    intake_start_c: float | None = None
    catalyst_max_c: float | None = None
    since_clear_km: float | None = (
        None  # distance and warm-ups since the fault codes were cleared
    )
    since_clear_warmups: float | None = None
    unlogged_km_before: float | None = (
        None  # M80: km driven since the previous logged drive that no log saw (01.31)
    )


class ObdBand(BaseModel):
    band: int  # 0 standing, 1 under 30 km/h, 2 30-60, 3 60-90, 4 90 and over
    seconds: float
    km: float
    litres: float | None = None
    has_fuel: bool


class ObdMapCell(BaseModel):
    rpm_from: int  # 500 rpm steps
    load_from: int  # 10 % steps (90 = 90-100)
    seconds: float


class ObdPedalBin(BaseModel):
    pedal_from: int  # 5-point steps of the pedal position as the car reports it
    seconds: float


class ObdGearGroup(BaseModel):
    """A gear estimated from the ratio of speed to engine speed (a car that does not report its gear, M78)."""

    k: int  # 1 = the lowest ratio
    kmh_per_1000rpm: float
    seconds: float
    clear: bool  # the groups hold most of the steady driving: shown only then


class ObdRoutePoint(BaseModel):
    t_s: float  # seconds from the start of the drive (the charts' clock)
    lat: float
    lon: float
    accuracy_m: float | None = None  # the phone's horizontal accuracy


class ObdRoute(BaseModel):
    """A drive's route for its map (M79, the Mac only): GPS fixes read from its trip log now, never stored, with
    the first and last ``privacy_m`` metres left out."""

    trip_id: str
    privacy_m: float
    route_m: float  # the whole route's length, ends included
    max_accuracy_m: float  # fixes less accurate than this are left out
    points: list[ObdRoutePoint]


class ObdTripDetail(BaseModel):
    trip: ObdTrip
    series: list[ObdSeries]  # the charted series the log has, in a fixed order
    gears: list[ObdGear]
    pids: list[ObdPidStats]  # every PID of the log
    more: ObdTripMore
    bands: list[ObdBand]
    engine_map: list[ObdMapCell]
    pedal: list[ObdPedalBin]
    gear_estimate: list[ObdGearGroup]
