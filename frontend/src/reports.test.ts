import { describe, expect, it } from 'vitest'
import type { DiagHistoryPoint } from './api/types'
import { OBDLINK_REPORT, TOOL_REPORT, ignitionSeries, isMixed, reportKind } from './reports'

const point = (id: string, obdlink: boolean, ignition_cycles: number) =>
  ({ report_id: id, source_file: id, obdlink, ignition_cycles }) as DiagHistoryPoint

describe('two kinds of diagnostic report (M83)', () => {
  const tool = [point('a', false, 1225), point('b', false, 1232)]
  const app = [point('c', true, 1324), point('d', true, 1333)]

  it('keeps one ignition chart for one kind', () => {
    expect(ignitionSeries(tool)).toEqual([{ kind: null, data: tool }])
    expect(ignitionSeries(app)).toEqual([{ kind: null, data: app }])
    expect([isMixed(tool), isMixed(app), isMixed([])]).toEqual([false, false, false])
  })

  it('never joins the two counters in one line', () => {
    const mixed = [tool[0], app[0], tool[1], app[1]]
    expect(isMixed(mixed)).toBe(true)
    expect(ignitionSeries(mixed)).toEqual([{ kind: TOOL_REPORT, data: tool }, { kind: OBDLINK_REPORT, data: app }])
  })

  it('names the kind of a report', () => {
    expect([reportKind(tool[0]), reportKind(app[0])]).toEqual([TOOL_REPORT, OBDLINK_REPORT])
  })
})
