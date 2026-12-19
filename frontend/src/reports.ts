/**
 * The two kinds of diagnostic report a car can have side by side (M83): the diagnostic tool's dump (M10) and the
 * OBDLink app's report (M81). They share no value, and their ignition cycles are two different counters.
 */
import type { DiagHistoryPoint } from './api/types'
import { msg } from './i18n'

export const TOOL_REPORT = msg('Diagnostic tool')
export const OBDLINK_REPORT = msg('OBDLink')

export const reportKind = (r: { obdlink?: boolean }): string => (r.obdlink ? OBDLINK_REPORT : TOOL_REPORT)

/** Does this list hold reports of both kinds? */
export const isMixed = (list: readonly { obdlink?: boolean }[]): boolean =>
  list.some((r) => r.obdlink) && list.some((r) => !r.obdlink)

/** The ignition cycles to chart: one series, or one per kind (`kind` then says which) when the list is mixed. */
export function ignitionSeries(data: DiagHistoryPoint[]): { kind: string | null; data: DiagHistoryPoint[] }[] {
  if (!isMixed(data)) return [{ kind: null, data }]
  return [
    { kind: TOOL_REPORT, data: data.filter((p) => !p.obdlink) },
    { kind: OBDLINK_REPORT, data: data.filter((p) => p.obdlink) },
  ]
}

export const DIFFERENT_KINDS = msg(
  'These are two kinds of report (the diagnostic tool and the OBDLink app), with no value in common: compare two of the same kind.',
)
