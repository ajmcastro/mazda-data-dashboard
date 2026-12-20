import { describe, expect, it } from 'vitest'
import { ENGLISH_LEFT, PT_VERDICT, inPortuguese } from './i18n/testing'
import { faultState, silentUnits, stateRank, unconfirmedLine } from './unconfirmed'

const f = (ecu: string, unconfirmed: boolean, last_answer_at: string | null = '2026-11-22T12:07:18Z') => ({ ecu, unconfirmed, last_answer_at })

describe('faults not confirmed', () => {
  it('names the unit that did not answer and when it last did', () => {
    expect(unconfirmedLine([f('ECM', true), f('BCM', false)])).toBe('1 fault not confirmed: no answer to the latest read-out from ECM (last answer 22 Nov 2026)')
  })
  it('names each unit once, and counts every fault', () => {
    const two = [f('ECM', true), f('ECM', true), f('BCM', true, null)]
    expect(silentUnits(two)).toEqual(['BCM', 'ECM (last answer 22 Nov 2026)'])
    expect(unconfirmedLine(two)).toMatch(/^3 faults not confirmed: /)
  })
  it('says nothing when every unit answered', () => {
    expect(unconfirmedLine([f('BCM', false)])).toBeNull()
    expect(unconfirmedLine(undefined)).toBeNull()
  })
  it('never says the fault is still there or gone, in either language', () => {
    expect(unconfirmedLine([f('ECM', true)])).not.toMatch(/still|gone|cleared|because|broken/i)
    const pt = inPortuguese(() => unconfirmedLine([f('ECM', true)]))!
    expect(pt).toMatch(/^1 avaria não confirmada: sem resposta/)
    expect(pt).not.toMatch(PT_VERDICT)
    expect(pt).not.toMatch(ENGLISH_LEFT)
  })
  it('stands between active and not listed', () => {
    const all = [{ active_in_latest_readout: false, unconfirmed: false }, { active_in_latest_readout: false, unconfirmed: true }, { active_in_latest_readout: true, unconfirmed: false }]
    expect(all.map(faultState)).toEqual(['past', 'unconfirmed', 'active'])
    expect(all.map(stateRank)).toEqual([0, 1, 2])
  })
})
