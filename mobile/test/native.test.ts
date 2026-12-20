/** The pieces the native apps' bundle adds around the engine (mobile/native/, PLAN.md M86). */
import { describe, expect, it } from 'vitest'
import { tableToRows } from '../native/rows'
import { Address, SearchParams } from '../native/url'

describe('the stand-in for URL reads addresses like the real one', () => {
  const addresses = [
    '/api/overview',
    '/api/overview?from=2026-06-01&to=2026-06-30',
    '/api/dtcs/frames?ecu=PCM&dtc_code=U2701%3A89',
    '/api/warnings/events?code=%24182&limit=5&limit=6',
    '/api/x?a=&b&c=1+2&d=%C3%A7',
    '/api/x?',
    '/api/alerts/12/acknowledge',
  ]
  it.each(addresses)('%s', (address) => {
    const real = new URL(address, 'http://phone.invalid')
    const ours = new Address(address, 'http://phone.invalid')
    expect(ours.pathname).toBe(real.pathname)
    for (const name of ['from', 'to', 'ecu', 'dtc_code', 'code', 'limit', 'a', 'b', 'c', 'd', 'missing']) {
      expect(ours.searchParams.get(name)).toBe(real.searchParams.get(name))
      expect(ours.searchParams.getAll(name)).toEqual(real.searchParams.getAll(name))
      expect(ours.searchParams.has(name)).toBe(real.searchParams.has(name))
    }
  })

  it('an empty query has nothing in it', () => expect(new SearchParams().has('a')).toBe(false))
})

describe('rows from native DuckDB', () => {
  it('formats times and dates like the API and keeps the rest', () => {
    const rows = tableToRows({
      names: ['at', 'day', 'km'],
      kinds: ['ts', 'date', 'plain'],
      columns: [
        [1781340348000000, 1781340348000001, null],
        [20617, null, 0],
        [1.5, null, 3],
      ],
      count: 3,
    })
    expect(rows).toEqual([
      { at: '2026-06-13T08:45:48Z', day: '2026-06-13', km: 1.5 },
      { at: '2026-06-13T08:45:48.000001Z', day: null, km: null },
      { at: null, day: '1970-01-01', km: 3 },
    ])
  })

  it('no rows', () => expect(tableToRows({ names: ['a'], kinds: ['plain'], columns: [[]], count: 0 })).toEqual([]))
})
