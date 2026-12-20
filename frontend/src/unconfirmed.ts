// Faults that are "not confirmed" (PLAN.md M85): their unit did not answer the latest read-out and listed them the
// last time it did answer. No React in here. It says what was read and when, never whether the fault is still there.

import { tr, trn } from './i18n'
import type { DtcFrequency } from './api/types'
import { fmtDate } from './lib'

type Fault = Pick<DtcFrequency, 'ecu' | 'unconfirmed' | 'last_answer_at'>

/** "ECM (last answer 22 Nov 2026)": each unit that did not answer, once. */
export function silentUnits(faults: readonly Fault[] | undefined): string[] {
  const units = new Map<string, string>()
  for (const f of faults ?? []) {
    if (f.unconfirmed && !units.has(f.ecu)) units.set(f.ecu, f.last_answer_at ? tr('{unit} (last answer {date})', { unit: f.ecu, date: fmtDate(f.last_answer_at) }) : f.ecu)
  }
  return [...units.values()].sort()
}

export const unconfirmedLabel = (n: number): string => trn('{n} fault not confirmed', '{n} faults not confirmed', n)

/** The whole sentence, or null when every unit answered. */
export function unconfirmedLine(faults: readonly Fault[] | undefined): string | null {
  const n = (faults ?? []).filter((f) => f.unconfirmed).length
  if (n === 0) return null
  return `${unconfirmedLabel(n)}: ${tr('no answer to the latest read-out from {units}', { units: silentUnits(faults).join(', ') })}`
}

/** Where a fault stands, for a table: in the latest read-out, not confirmed, or not in it. */
export type FaultState = 'active' | 'unconfirmed' | 'past'
export const faultState = (f: Pick<DtcFrequency, 'active_in_latest_readout' | 'unconfirmed'>): FaultState =>
  f.active_in_latest_readout ? 'active' : f.unconfirmed ? 'unconfirmed' : 'past'
/** Active first, then not confirmed, then the rest. */
export const stateRank = (f: Pick<DtcFrequency, 'active_in_latest_readout' | 'unconfirmed'>): number => ({ active: 2, unconfirmed: 1, past: 0 })[faultState(f)]
