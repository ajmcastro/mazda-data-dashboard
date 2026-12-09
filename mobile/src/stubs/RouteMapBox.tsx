// The phone's stand-in for frontend/src/components/RouteMapBox.tsx (PLAN.md M79): a drive's map exists on the Mac
// only (the phone has no positions and no route), so the phone's build swaps the map panel for this, and neither
// MapLibre nor the map style is in the phone's build. See `stubs` in vite.config.ts.
import type { RouteMapBoxProps } from '@frontend/components/RouteMapBox'

export function RouteMapBox(_props: RouteMapBoxProps) {
  return null
}
