import type { Overview } from '../api/types'
import { unconfirmedLabel } from '../unconfirmed'

/** The numbers next to "Faults" in both menus: the active ones and, apart, the not confirmed ones (M85). */
export function FaultCount({ o }: { o: Pick<Overview, 'active_faults' | 'unconfirmed_faults'> | undefined }) {
  const unsure = o?.unconfirmed_faults ?? 0
  return (
    <>
      {o && o.active_faults > 0 && <span className="count">{o.active_faults}</span>}
      {unsure > 0 && <span className="count unsure" title={unconfirmedLabel(unsure)} aria-label={unconfirmedLabel(unsure)}>{unsure}?</span>}
    </>
  )
}
