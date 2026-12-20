/**
 * Takes the place of `src/engine/convert.ts` in the native bundle (see build.mjs): the native side hands over a
 * query's result as columns of plain values instead of an Arrow table. The formatting stays that module's.
 */
import { isoDate, isoTimestamp, type Row } from '../src/engine/convert'

/** What `ResultJSON.swift` writes. `ts`: microseconds since 1970; `date`: days since 1970; anything else as it is. */
export interface NativeResult {
  names: string[]
  kinds: ('ts' | 'date' | 'plain')[]
  columns: unknown[][]
  count: number
}

export type { Row }

export function tableToRows(result: NativeResult): Row[] {
  const columns = result.columns.map((values, i) => {
    const kind = result.kinds[i]
    if (kind === 'ts') return values.map((v) => (v === null ? null : isoTimestamp((v as number) / 1000)))
    if (kind === 'date') return values.map((v) => (v === null ? null : isoDate((v as number) * 86_400_000)))
    return values
  })
  const rows: Row[] = []
  for (let r = 0; r < result.count; r++) {
    const row: Row = {}
    for (let c = 0; c < columns.length; c++) row[result.names[c]] = columns[c][r]
    rows.push(row)
  }
  return rows
}
