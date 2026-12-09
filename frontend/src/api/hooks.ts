import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useDateRange, useModelParam } from '../range'
import { client } from './client'

/** from/to of the selected period (undefined = no limit) and the car model (undefined = the default one).
 * Spread into the request and used in the query key, so another model never shows cached figures. */
function useRangeQuery() {
  const { from, to } = useDateRange()
  const model = useModelParam()
  return { from, to, model }
}

type Result<T> = { data?: T; error?: unknown; response: Response }

async function unwrap<T>(request: Promise<Result<T>>): Promise<T> {
  const { data, error, response } = await request
  if (data === undefined) {
    const detail = (error as { detail?: unknown } | undefined)?.detail
    throw new Error(typeof detail === 'string' ? detail : `Request failed (${response.status})`)
  }
  return data
}

export const useOverview = () => {
  const range = useRangeQuery()
  return useQuery({
    queryKey: ['overview', range],
    queryFn: () => unwrap(client.GET('/api/overview', { params: { query: range } })),
  })
}

/** The car models, with what data each has. The phone app has no such route (one pack, one model). */
/**
 * The owner's own 3D model of the car on screen (M73): the bytes of its car.glb, or null when it has none.
 * Asked only when `enabled` (the model list says there is one and the reader wants it); kept for the visit.
 */
export const useCarMesh = (enabled: boolean) => {
  const { model } = useRangeQuery()
  return useQuery({
    queryKey: ['car-mesh', model],
    enabled,
    staleTime: Infinity,
    queryFn: async () => {
      const { data, response } = await client.GET('/api/car-mesh', { params: { query: { model } }, parseAs: 'arrayBuffer' })
      if (response.status === 404) return null
      if (!response.ok || !(data instanceof ArrayBuffer)) throw new Error(`HTTP ${response.status}`)
      return data
    },
  })
}

export const useModels = () =>
  useQuery({
    queryKey: ['models'],
    queryFn: () => unwrap(client.GET('/api/models')),
    retry: false,
    staleTime: 60_000,
  })

export const useSpan = () => {
  const { model } = useRangeQuery()
  return useQuery({
    queryKey: ['span', model],
    queryFn: () => unwrap(client.GET('/api/span', { params: { query: { model } } })),
  })
}

export const useMonthly = () => {
  const range = useRangeQuery()
  return useQuery({
    queryKey: ['monthly', range],
    queryFn: () => unwrap(client.GET('/api/trends/monthly', { params: { query: range } })),
  })
}

/** One model's monthly figures over all its data (the Compare page needs two models at once, and no period). */
export const useMonthlyOf = (model: string | undefined) =>
  useQuery({
    queryKey: ['monthly-of', model],
    enabled: Boolean(model),
    queryFn: () => unwrap(client.GET('/api/trends/monthly', { params: { query: { model } } })),
  })

/** The "All cars" card of one model (the same options are used for every car and by the model selector). */
export const garageQuery = (model: string | undefined) => ({
  queryKey: ['garage', model],
  enabled: Boolean(model),
  retry: false,
  queryFn: () => unwrap(client.GET('/api/garage', { params: { query: { model } } })),
})

export const useGarageOf = (model: string | undefined) => useQuery(garageQuery(model))

/** A model's months inside a period (a month cut by the period only counts its days inside it): the Compare page's periods. */
export const useMonthlyRange = (model: string | undefined, from: string | undefined, to: string | undefined) =>
  useQuery({
    queryKey: ['monthly-range', model, from, to],
    enabled: Boolean(from && to),
    queryFn: () => unwrap(client.GET('/api/trends/monthly', { params: { query: { model, from, to } } })),
  })

export const useOdometerDaily = () => {
  const range = useRangeQuery()
  return useQuery({
    queryKey: ['odometer', range],
    queryFn: () => unwrap(client.GET('/api/odometer/daily', { params: { query: range } })),
  })
}

export const useFuelMonthly = () => {
  const range = useRangeQuery()
  return useQuery({
    queryKey: ['fuel', range],
    queryFn: () => unwrap(client.GET('/api/fuel/monthly', { params: { query: range } })),
  })
}

export const useTripSegments = (limit = 200) => {
  const range = useRangeQuery()
  return useQuery({
    queryKey: ['segments', limit, range],
    queryFn: () =>
      unwrap(client.GET('/api/trips/segments', { params: { query: { limit, ...range } } })),
  })
}

export const useStatusTimeline = () => {
  const range = useRangeQuery()
  return useQuery({
    queryKey: ['status', range],
    queryFn: () => unwrap(client.GET('/api/status/timeline', { params: { query: range } })),
  })
}

export const useDoors = (limit = 50, enabled = true) => {
  const range = useRangeQuery()
  return useQuery({
    enabled,
    queryKey: ['doors', limit, range],
    queryFn: () =>
      unwrap(client.GET('/api/doors/timeline', { params: { query: { limit, ...range } } })),
  })
}

export const useAlarms = () => {
  const range = useRangeQuery()
  return useQuery({
    queryKey: ['alarms', range],
    queryFn: () => unwrap(client.GET('/api/alarms', { params: { query: range } })),
  })
}

export const useWarningFrequency = () => {
  const range = useRangeQuery()
  return useQuery({
    queryKey: ['warning-frequency', range],
    queryFn: () => unwrap(client.GET('/api/warnings/frequency', { params: { query: range } })),
  })
}

export const useWarningDaily = () => {
  const range = useRangeQuery()
  return useQuery({
    queryKey: ['warning-daily', range],
    queryFn: () => unwrap(client.GET('/api/warnings/daily', { params: { query: range } })),
  })
}

export const useOccupancy = () => {
  const range = useRangeQuery()
  return useQuery({
    queryKey: ['occupancy', range],
    queryFn: () => unwrap(client.GET('/api/status/occupancy', { params: { query: range } })),
  })
}

/** The loads made from the dashboard, newest first (M53; the Mac only). */
export const useImports = (enabled = true) => {
  const { model } = useRangeQuery()
  return useQuery({
    enabled, // a car with no data yet has no database to ask
    queryKey: ['imports', model],
    queryFn: () => unwrap(client.GET('/api/imports', { params: { query: { model } } })),
    retry: false,
  })
}

/** Send one file of Mazda's download to the model on screen (M53; the Mac only). Everything is read again after. */
export const useImportFile = () => {
  const queryClient = useQueryClient()
  const { model } = useRangeQuery()
  return useMutation({
    mutationFn: (file: File) =>
      unwrap(
        client.POST('/api/import', {
          params: { query: { name: file.name, model } },
          body: file as unknown as string, // sent as it is: the route takes the raw bytes
          bodySerializer: (body) => body as unknown as BodyInit,
          headers: { 'Content-Type': 'application/octet-stream' },
        }),
      ),
    onSuccess: () => void queryClient.invalidateQueries(),
  })
}

/** The oil change and the year's distance at the recent pace (M52). A state counted from the newest data. */
export const useForecast = () => {
  const { model } = useRangeQuery()
  return useQuery({
    queryKey: ['forecast', model],
    queryFn: () => unwrap(client.GET('/api/forecast', { params: { query: { model } } })),
  })
}

/** The next 30 days at this pace as a range (M71). A state, counted from the newest day with data. */
export const useMonthForecast = () => {
  const { model } = useRangeQuery()
  return useQuery({
    queryKey: ['forecast-month', model],
    queryFn: () => unwrap(client.GET('/api/forecast/month', { params: { query: { model } } })),
  })
}

/** Per wheel, whether it is losing pressure against the others and when it reaches the limit (M51). A state. */
export const useTireForecast = () => {
  const { model } = useRangeQuery()
  return useQuery({
    queryKey: ['tire-forecast', model],
    queryFn: () => unwrap(client.GET('/api/status/tire-forecast', { params: { query: { model } } })),
  })
}

/** The service log: what the owner noted and what the data hints at (M50). A state: no period. */
export const useServiceLog = () => {
  const { model } = useRangeQuery()
  return useQuery({
    queryKey: ['service-log', model],
    queryFn: () => unwrap(client.GET('/api/service-log', { params: { query: { model } } })),
  })
}

/** What the values of some signals mean, as Mazda documents them for the model's platform (M72): a state. */
export const useSignalValues = () => {
  const { model } = useRangeQuery()
  return useQuery({
    queryKey: ['signal-values', model],
    queryFn: () => unwrap(client.GET('/api/signals/values', { params: { query: { model } } })),
  })
}

/** Whether this server may edit the model's own files (the Mac's API, not the demo, never the phone). */
export const useWritable = (): boolean => {
  const { model } = useRangeQuery()
  const health = useQuery({
    queryKey: ['health', model],
    queryFn: () => unwrap(client.GET('/api/health', { params: { query: { model } } })),
    staleTime: 60_000,
  })
  return health.data?.writable === true
}

/** Add one entry to the model's service log (the Mac only); the log and the day pages are read again. */
export const useAddServiceEntry = () => {
  const queryClient = useQueryClient()
  const { model } = useRangeQuery()
  return useMutation({
    mutationFn: (entry: { date: string; kind: string; note: string; odometer_km?: number | null }) =>
      unwrap(client.POST('/api/service-log', { params: { query: { model } }, body: entry })),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['service-log'] })
      void queryClient.invalidateQueries({ queryKey: ['day'] })
    },
  })
}

/** Everything about one day of the car's local calendar (M49); without a day, the newest one. A state: no period. */
export const useDay = (day: string | undefined) => {
  const { model } = useRangeQuery()
  return useQuery({
    queryKey: ['day', model, day ?? null],
    queryFn: () => unwrap(client.GET('/api/day', { params: { query: { model, date: day } } })),
  })
}

/** Every drive logged with an OBD adapter (M74): a state, not a period (a log is often newer than Mazda's data). */
export const useObdTrips = () => {
  const { model } = useRangeQuery()
  return useQuery({
    queryKey: ['obd-trips', model],
    queryFn: () => unwrap(client.GET('/api/obd/trips', { params: { query: { model } } })),
  })
}

/** One logged drive with its charts, gears and PIDs (M74). */
export const useObdTrip = (tripId: string | null | undefined) => {
  const { model } = useRangeQuery()
  return useQuery({
    queryKey: ['obd-trip', model, tripId ?? null],
    queryFn: () => unwrap(client.GET('/api/obd/trip', { params: { query: { model, trip_id: tripId ?? '' } } })),
    enabled: !!tripId,
  })
}

/** A logged drive's route for its map (M79; the Mac only: the phone has no such route). No retry: a drive whose
 * trip log is gone or has no positions answers 404, which the page shows as a note. */
export const useObdRoute = (tripId: string | null | undefined) => {
  const { model } = useRangeQuery()
  return useQuery({
    queryKey: ['obd-route', model, tripId ?? null],
    queryFn: () => unwrap(client.GET('/api/obd/route', { params: { query: { model, trip_id: tripId ?? '' } } })),
    enabled: !!tripId,
    retry: false,
  })
}

/** The supply voltage of the freeze frames over time, by engine state (M68; a state). */
export const useFrameVoltage = () => {
  const { model } = useRangeQuery()
  return useQuery({
    queryKey: ['frame-voltage', model],
    queryFn: () => unwrap(client.GET('/api/dtcs/frame-voltage', { params: { query: { model } } })),
  })
}

/** For every fault ever listed: when it stopped being listed and when it came back (M67; a state). */
export const useComeback = () => {
  const { model } = useRangeQuery()
  return useQuery({
    queryKey: ['comeback', model],
    queryFn: () => unwrap(client.GET('/api/dtcs/comeback', { params: { query: { model } } })),
  })
}

/** The stretches grouped into the car's recurring kinds of stretch, from all its data (M66; a state). */
export const useRoutines = () => {
  const { model } = useRangeQuery()
  return useQuery({
    queryKey: ['routines', model],
    queryFn: () => unwrap(client.GET('/api/trips/routines', { params: { query: { model } } })),
  })
}

/** Where the consumption stepped up or down, from all the car's data (M65; a state: no period). */
export const useChangePoints = () => {
  const { model } = useRangeQuery()
  return useQuery({
    queryKey: ['change-points', model],
    queryFn: () => unwrap(client.GET('/api/trends/change-points', { params: { query: { model } } })),
  })
}

/**
 * The status and door reports least like the car's other reports (M64): of the selected period, or of the
 * days given (the Day page asks for the days around one day, whatever the period).
 */
export const useUnusualReports = (days?: { from: string; to: string }) => {
  const range = useRangeQuery()
  const query = days ? { model: range.model, ...days } : range
  return useQuery({
    queryKey: ['unusual-reports', query],
    queryFn: () => unwrap(client.GET('/api/status/unusual', { params: { query } })),
  })
}

/** The warnings of the selected period as episodes and recurring patterns, learned from all the data (M63). */
export const useWarningEpisodes = () => {
  const range = useRangeQuery()
  return useQuery({
    queryKey: ['warning-episodes', range],
    queryFn: () => unwrap(client.GET('/api/warnings/episodes', { params: { query: range } })),
  })
}

/** How the car is driven in the selected period: stretches of driving by length (M48). */
export const useDrivingPattern = () => {
  const range = useRangeQuery()
  return useQuery({
    queryKey: ['driving-pattern', range],
    queryFn: () => unwrap(client.GET('/api/trips/pattern', { params: { query: range } })),
  })
}

/** The fill-ups of the selected period, with what was noted as paid (M47). */
export const useRefuels = () => {
  const range = useRangeQuery()
  return useQuery({
    queryKey: ['refuels', range],
    queryFn: () => unwrap(client.GET('/api/fuel/refuels', { params: { query: range } })),
  })
}

/** What the exports cover, the silences and the Invalid signals, for the selected period (M46). */
export const useDataHealth = () => {
  const range = useRangeQuery()
  return useQuery({
    queryKey: ['data-health', range],
    queryFn: () => unwrap(client.GET('/api/data/health', { params: { query: range } })),
  })
}

export const useActivityPattern = () => {
  const range = useRangeQuery()
  return useQuery({
    queryKey: ['activity-pattern', range],
    queryFn: () => unwrap(client.GET('/api/activity/pattern', { params: { query: range } })),
  })
}

export const useWarningEvents = (code: string | undefined, offset: number, limit = 25) => {
  const range = useRangeQuery()
  return useQuery({
    queryKey: ['warning-events', code, offset, limit, range],
    queryFn: () =>
      unwrap(
        client.GET('/api/warnings/events', { params: { query: { code, offset, limit, ...range } } }),
      ),
    placeholderData: keepPreviousData,
  })
}

export const useDtcFrequency = () => {
  const range = useRangeQuery()
  return useQuery({
    queryKey: ['dtc-frequency', range],
    queryFn: () => unwrap(client.GET('/api/dtcs/frequency', { params: { query: range } })),
  })
}

export const useDtcEvents = (ecu?: string, dtc_code?: string) => {
  const range = useRangeQuery()
  return useQuery({
    queryKey: ['dtc-events', ecu, dtc_code, range],
    queryFn: () =>
      unwrap(client.GET('/api/dtcs/events', { params: { query: { ecu, dtc_code, ...range } } })),
  })
}

export const useReadouts = () => {
  const range = useRangeQuery()
  return useQuery({
    queryKey: ['readouts', range],
    queryFn: () => unwrap(client.GET('/api/dtcs/readouts', { params: { query: range } })),
  })
}

export const useSnapshots = (ecu: string | undefined, dtc_code: string | undefined) => {
  const { model } = useRangeQuery()
  return useQuery({
    queryKey: ['snapshots', model, ecu, dtc_code],
    enabled: Boolean(ecu && dtc_code),
    queryFn: () =>
      unwrap(
        client.GET('/api/dtcs/snapshots', {
          params: { query: { ecu: ecu!, dtc_code: dtc_code!, model } },
        }),
      ),
  })
}

export const useDiagReports = () => {
  const { model } = useRangeQuery()
  return useQuery({
    queryKey: ['diag-reports', model],
    queryFn: () => unwrap(client.GET('/api/diag/reports', { params: { query: { model } } })),
  })
}

/** The car's own oil-change countdown: a state, so it ignores the selected period. */
export const useOilService = () => {
  const { model } = useRangeQuery()
  return useQuery({
    queryKey: ['oil', model],
    queryFn: () => unwrap(client.GET('/api/maintenance/oil', { params: { query: { model } } })),
  })
}

/** The car's own warning flags: a state, so it ignores the selected period. */
export const useCarWarnings = () => {
  const { model } = useRangeQuery()
  return useQuery({
    queryKey: ['car-warnings', model],
    queryFn: () => unwrap(client.GET('/api/status/car-warnings', { params: { query: { model } } })),
  })
}

/** Tire pressures by the time the car measured them, for the selected period. */
export const useTires = () => {
  const range = useRangeQuery()
  return useQuery({
    queryKey: ['tires', range],
    queryFn: () => unwrap(client.GET('/api/status/tires', { params: { query: range } })),
  })
}

/** The car's warning-lamp bit flags that ever change: a state, so it ignores the selected period. */
export const useWarningFlags = () => {
  const { model } = useRangeQuery()
  return useQuery({
    queryKey: ['warning-flags', model],
    queryFn: () => unwrap(client.GET('/api/status/warning-flags', { params: { query: { model } } })),
  })
}

/** What happens around the times a flag is on (loaded when a flag is opened). */
export const useFlagHints = (flag: string | undefined, windowHours: number) => {
  const { model } = useRangeQuery()
  return useQuery({
    queryKey: ['flag-hints', model, flag, windowHours],
    enabled: Boolean(flag),
    queryFn: () =>
      unwrap(
        client.GET('/api/status/warning-flags/hints', {
          params: { query: { flag: flag!, window_hours: windowHours, model } },
        }),
      ),
  })
}

export const useDiagHistory = () => {
  const { model } = useRangeQuery()
  return useQuery({
    queryKey: ['diag-history', model],
    queryFn: () => unwrap(client.GET('/api/diag/history', { params: { query: { model } } })),
  })
}

export const useDiagReport = (id: string | undefined) => {
  const { model } = useRangeQuery()
  return useQuery({
    queryKey: ['diag-report', model, id],
    enabled: Boolean(id),
    queryFn: () =>
      unwrap(
        client.GET('/api/diag/reports/{report_id}', {
          params: { path: { report_id: id! }, query: { model } },
        }),
      ),
  })
}

export const useDiagFrames = (id: string | undefined) => {
  const { model } = useRangeQuery()
  return useQuery({
    queryKey: ['diag-frames', model, id],
    enabled: Boolean(id),
    queryFn: () =>
      unwrap(
        client.GET('/api/diag/reports/{report_id}/frames', {
          params: { path: { report_id: id! }, query: { model } },
        }),
      ),
  })
}

export const useDiagCompare = (a: string | undefined, b: string | undefined) => {
  const { model } = useRangeQuery()
  return useQuery({
    queryKey: ['diag-compare', model, a, b],
    enabled: Boolean(a && b && a !== b),
    queryFn: () =>
      unwrap(client.GET('/api/diag/compare', { params: { query: { a: a!, b: b!, model } } })),
  })
}

export const useFrameSummary = (ecu: string | undefined, dtc_code: string | undefined) => {
  const { model } = useRangeQuery()
  return useQuery({
    queryKey: ['frame-summary', model, ecu, dtc_code],
    enabled: Boolean(ecu && dtc_code),
    queryFn: () =>
      unwrap(
        client.GET('/api/dtcs/frame-summary', {
          params: { query: { ecu: ecu!, dtc_code: dtc_code!, model } },
        }),
      ),
  })
}

export const useFreezeFrames = (ecu: string | undefined, dtc_code: string | undefined) => {
  const { model } = useRangeQuery()
  return useQuery({
    queryKey: ['frames', model, ecu, dtc_code],
    enabled: Boolean(ecu && dtc_code),
    queryFn: () =>
      unwrap(
        client.GET('/api/dtcs/frames', {
          params: { query: { ecu: ecu!, dtc_code: dtc_code!, model } },
        }),
      ),
  })
}

export const useFaultContext = (transaction_id: string | undefined) => {
  const { model } = useRangeQuery()
  return useQuery({
    queryKey: ['fault-context', model, transaction_id],
    enabled: Boolean(transaction_id),
    queryFn: () =>
      unwrap(
        client.GET('/api/dtcs/context', {
          params: { query: { transaction_id: transaction_id!, model } },
        }),
      ),
  })
}

export const useUnmapped = () => {
  const { model } = useRangeQuery()
  return useQuery({
    queryKey: ['unmapped', model],
    queryFn: () => unwrap(client.GET('/api/codes/unmapped', { params: { query: { model } } })),
  })
}

export const useAlerts = (status: 'new' | 'acknowledged') => {
  const { model } = useRangeQuery()
  return useQuery({
    queryKey: ['alerts', model, status],
    queryFn: () => unwrap(client.GET('/api/alerts', { params: { query: { status, model } } })),
  })
}

/** Acknowledging changes alert lists and the overview/nav counters (of the model shown). */
function useAlertMutation<T = void>(run: (arg: T, model: string | undefined) => Promise<unknown>) {
  const queryClient = useQueryClient()
  const { model } = useRangeQuery()
  return useMutation({
    mutationFn: (arg: T) => run(arg, model),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['alerts'] })
      void queryClient.invalidateQueries({ queryKey: ['overview'] })
      void queryClient.invalidateQueries({ queryKey: ['garage'] })
    },
  })
}

export const useAcknowledge = () =>
  useAlertMutation((alert_id: number, model) =>
    unwrap(
      client.POST('/api/alerts/{alert_id}/acknowledge', {
        params: { path: { alert_id }, query: { model } },
      }),
    ),
  )

export const useAcknowledgeAll = () =>
  useAlertMutation((_: void, model) =>
    unwrap(client.POST('/api/alerts/acknowledge-all', { params: { query: { model } } })),
  )
