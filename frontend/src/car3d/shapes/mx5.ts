// The Mazda MX-5 roadster (PLAN.md M77), soft top up: an outline in the fractions `traced.ts` explains, set from
// the car's published dimensions and the proportions every MX-5 of this generation shares, NOT traced from the
// owner's photos (it can be, as M44 did for the CX-5, by changing only these numbers). A likeness, not a
// measured drawing and not a Mazda model file.
//
// Against the two SUVs: a long, low hood with the windshield set back almost half the wheelbase, a short cabin
// (the soft top) ending ahead of the rear axle, a flat deck with a boot lid instead of a tailgate, two doors
// and no rear ones, and short overhangs.

import type { Body, CarGeometry } from './common'
import { tracedGeometry, type Traced } from './traced'

const SILL = 0.17

export const MX5: Traced = {
  frontShare: 0.477,
  sill: SILL,
  nose: [
    [-0.85, SILL], [-0.97, 0.26], [-1, 0.4], [-0.97, 0.53], [-0.86, 0.6], [-0.5, 0.635], [0, 0.66], [0.2, 0.67],
    [0.42, 0.68],
  ],
  hoodPoints: 6,
  // the windshield, the soft top over two seats, and down its rear to the deck
  cabin: [
    [0.42, 0.68], [0.49, 0.79], [0.56, 0.9], [0.62, 0.985], [0.67, 1], [0.74, 1], [0.81, 0.993], [0.87, 0.978],
    [0.92, 0.95], [0.97, 0.9], [1.03, 0.8], [1.09, 0.715],
  ],
  // the deck falls a little to the tail, the lights sit at the top of it
  tail: [[1.09, 0.715], [1.6, 0.7], [1.93, 0.665], [2, 0.55], [1.985, 0.4], [1.9, 0.22], [1.72, SILL]],
  tailgateHinge: [1.13, 0.714],
  tailgateFoot: 3,
  boot: true,
  frontDoor: [[0.43, 0.665], [0.45, SILL], [0.79, SILL], [0.83, 0.38], [0.86, 0.69]],
  rearDoor: null,
  // one side window a side: no pillar between windows, a solid soft top behind it
  pillars: [],
  quarter: [0.9, 0.8],
  noseWidth: 0.8, noseRound: 0.25, tailWidth: 0.88, tailRound: 0.15, cabinBelt: 0.85, cabinRoof: 0.7,
  details: [
    { name: 'grille', tone: 'trim', at: [-0.99, 0.34], across: 0, size: (b) => [0.03, 0.12 * b.height, 0.45 * b.width] },
    { name: 'headlight', tone: 'lamp', at: [-0.86, 0.585], across: 0.6, size: () => [0.12, 0.03, 0.24] },
    { name: 'tail light', tone: 'lamp', at: [1.99, 0.6], across: 0.7, size: () => [0.04, 0.06, 0.25] },
    { name: 'mirror', tone: 'trim', at: [0.5, 0.72], across: 1.1, size: () => [0.1, 0.08, 0.16] },
  ],
  fuelFlap: { at: [1.35, 0.6], size: [0.15, 0.15, 0.02] },
  trunkLabel: 1.97,
  spokes: 5,
}

export const mx5Geometry = (body: Body): CarGeometry => tracedGeometry(body, MX5)
