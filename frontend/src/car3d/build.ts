// What the built-in car is made of (PLAN.md M39, M43; a file of its own since M88): its pieces as surfaces, with the
// colour role of each, the part it belongs to and where that part turns. Nothing is drawn here: `scene.ts` makes
// three.js meshes of the pieces for the web, and the native app draws the same ones (`mobile/native/model3d.ts`).

import { BoxGeometry, BufferGeometry, CylinderGeometry, ExtrudeGeometry, Float32BufferAttribute, Shape, ShapeUtils, Vector2 } from 'three'
import type { PartId } from '../car'
import { cabinHalfWidthAt, halfWidthAt, planShiftAt, type CarGeometry, type Vec2, type Vec3 } from './geometry'
import type { Kind } from './mesh'

/** The colour of a piece that is not a part with a state: neutral tones only, never red or amber. */
export type Role = 'body' | 'glass' | 'hub' | 'trim' | 'lamp' | 'panel'

/** A part that can be picked: its pieces move together about `hinge`. */
export interface PartGroup {
  kind: Kind
  hinge: Vec3
  /** Sign of the swing for a door: which way is outward. */
  side: number
}

export interface Piece {
  geometry: BufferGeometry
  /** The colour it has; for a piece that takes its part's state, the colour without one. */
  role: Role | 'tire'
  /** It takes the state colour of its part (the panel or the tire). */
  state: boolean
  /** Its part: the piece is placed relative to the part's hinge. */
  part?: PartId
  /** Draw its edges as lines (the web). */
  edges: boolean
  position?: Vec3
  /** Turned by these angles about x, y and z (radians). */
  rotation?: Vec3
  scale?: Vec3
}

export interface Pieces {
  parts: Map<PartId, PartGroup>
  pieces: Piece[]
}

function outline(points: readonly Vec2[], width: number, bevel: number): ExtrudeGeometry {
  const shape = new Shape(points.map(([x, y]) => new Vector2(x, y)))
  const depth = width - 2 * bevel
  const g = new ExtrudeGeometry(shape, {
    depth, steps: 1, curveSegments: 1, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelOffset: -bevel, bevelSegments: 2,
  })
  g.translate(0, 0, -depth / 2)
  return g
}

/** Where the cross-section of a lofted piece has its points: close together at the edges, so they can be rounded. */
const ACROSS = [-1, -0.94, -0.8, -0.4, 0, 0.4, 0.8, 0.94, 1]

interface LoftOptions {
  /** Half the piece's width at a point of its outline. */
  halfWidth: (x: number, y: number) => number
  /** How far its edges sit back from its middle, along the car (the rounding seen from above). */
  shift: (x: number) => number
  /** How far the long edges are rounded off. */
  fillet: number
}

/**
 * A piece of the body with a shape across the car too (M43): the side outline, as `outline()` extrudes it, but
 * with a width that changes along the car, edges that are rounded, and a nose and tail that curve in plan.
 * One vertex ring per outline point; the two side faces are the outline triangulated.
 */
function loft(points: readonly Vec2[], o: LoftOptions): BufferGeometry {
  let contour = points.map(([x, y]) => new Vector2(x, y))
  if (ShapeUtils.isClockWise(contour)) contour = contour.reverse()
  const n = contour.length
  const cols = ACROSS.length
  const position: number[] = []
  for (let i = 0; i < n; i++) {
    const p = contour[i]
    const before = contour[(i + n - 1) % n]
    const after = contour[(i + 1) % n]
    // outward direction at this corner of a counter-clockwise outline
    const normal = new Vector2(after.y - before.y, before.x - after.x).normalize()
    const half = o.halfWidth(p.x, p.y)
    const shift = o.shift(p.x)
    for (const t of ACROSS) {
      const edge = Math.max(0, (Math.abs(t) - 0.8) / 0.2) // 0 over the middle, 1 at the very edge
      const pull = o.fillet * edge * edge
      position.push(p.x - normal.x * pull - shift * t * t, p.y - normal.y * pull, t * half)
    }
  }
  const index: number[] = []
  for (let i = 0; i < n; i++) {
    const a = i * cols
    const b = ((i + 1) % n) * cols
    for (let j = 0; j < cols - 1; j++) index.push(a + j, b + j, b + j + 1, a + j, b + j + 1, a + j + 1)
  }
  for (const [a, b, c] of ShapeUtils.triangulateShape(contour, [])) {
    index.push(a * cols + cols - 1, b * cols + cols - 1, c * cols + cols - 1) // the right side faces +z
    index.push(c * cols, b * cols, a * cols) // the left side, turned round
  }
  const g = new BufferGeometry()
  g.setAttribute('position', new Float32BufferAttribute(position, 3))
  g.setIndex(index)
  g.computeVertexNormals()
  return g
}

/** A flat patch on each side of the cabin (a pillar): the outline at the cabin's own width there. */
function sidePatches(points: readonly Vec2[], halfWidth: (x: number, y: number) => number, shift: (x: number) => number): BufferGeometry {
  let contour = points.map(([x, y]) => new Vector2(x, y))
  if (ShapeUtils.isClockWise(contour)) contour = contour.reverse()
  const n = contour.length
  const position: number[] = []
  for (const side of [1, -1]) for (const p of contour) position.push(p.x - shift(p.x), p.y, side * (halfWidth(p.x, p.y) + 0.004))
  const index: number[] = []
  for (const [a, b, c] of ShapeUtils.triangulateShape(contour, [])) index.push(a, b, c, n + c, n + b, n + a)
  const g = new BufferGeometry()
  g.setAttribute('position', new Float32BufferAttribute(position, 3))
  g.setIndex(index)
  g.computeVertexNormals()
  return g
}

/** The pieces of the built-in car. */
export function builtInPieces(geo: CarGeometry): Pieces {
  const parts: Pieces['parts'] = new Map()
  const pieces: Piece[] = []
  const fixed = (geometry: BufferGeometry, role: Role, more: Partial<Piece> = {}) => void pieces.push({ geometry, role, state: false, edges: true, ...more })
  const part = (id: PartId, kind: Kind, hinge: Vec3, geometry: BufferGeometry, side = 1, more: Partial<Piece> = {}) => {
    parts.set(id, { kind, hinge, side })
    pieces.push({ geometry, role: kind === 'wheel' ? 'tire' : 'panel', state: true, part: id, edges: true, ...more })
  }
  const { width: W } = geo.body

  // a shape with a style is lofted (it narrows, leans and is rounded); without one it is a plain slab
  const style = geo.style
  const shift = (x: number) => planShiftAt(geo, x)
  const bodyLoft: LoftOptions = { halfWidth: (x) => halfWidthAt(geo, x), shift, fillet: style?.fillet ?? 0 }
  const cabinLoft: LoftOptions = { halfWidth: (x, y) => cabinHalfWidthAt(geo, x, y), shift, fillet: style?.fillet ?? 0 }
  /** A thin piece lying on the body (hood, tailgate, roof): the skin's width there, a touch narrower. */
  const skin = (scale: number): LoftOptions => ({
    halfWidth: (x, y) => scale * (style && y > style.beltY ? cabinHalfWidthAt(geo, x, y) : halfWidthAt(geo, x)),
    shift, fillet: 0.012,
  })
  if (style) {
    fixed(loft(geo.lower, bodyLoft), 'body')
    fixed(loft(geo.cabin, cabinLoft), 'glass')
    fixed(loft(style.roof, skin(1.01)), 'panel')
    for (const pillar of style.pillars) fixed(sidePatches(pillar, cabinLoft.halfWidth, shift), 'panel')
    for (const d of style.details) fixed(new BoxGeometry(...d.size), d.tone, { position: d.centre })
  } else {
    fixed(outline(geo.lower, W, 0.03), 'body')
    fixed(outline(geo.cabin, geo.cabinWidth, 0.03), 'glass')
  }

  const upright: Vec3 = [Math.PI / 2, 0, 0] // a cylinder stands on its end: turned, it is a wheel
  for (const w of geo.wheels) {
    part(w.id, 'wheel', w.centre, new CylinderGeometry(w.radius, w.radius, w.width, 32), 1, { rotation: upright })
    const spokes = style?.spokes ?? 0
    // a dark wheel with light spokes, or a plain disc; a click on it is a click on the wheel
    fixed(new CylinderGeometry(w.radius * 0.6, w.radius * 0.6, w.width + 0.012, 24), spokes ? 'trim' : 'hub', {
      part: w.id, rotation: upright, ...(spokes ? { scale: [1.25, 1, 1.25] as Vec3 } : {}),
    })
    for (let k = 0; k < spokes; k++) {
      const angle = (2 * Math.PI * k) / spokes + Math.PI / 2
      const reach = w.radius * 0.7
      fixed(new BoxGeometry(reach, w.radius * 0.17, w.width + 0.03), 'lamp', {
        part: w.id, edges: false, position: [(Math.cos(angle) * reach) / 2, (Math.sin(angle) * reach) / 2, 0], rotation: [0, 0, angle],
      })
    }
  }

  for (const d of geo.doors) {
    // the hinge: the door's front edge
    part(d.id, 'door', [d.x0, 0, d.z], outline(d.outline.map(([x, y]): Vec2 => [x - d.x0, y]), 0.03, 0.004), d.side)
  }

  {
    // a strip along the hood's line, standing a little proud of the body; it turns about its rear end
    const { hinge, line, width } = geo.hood
    const rel = line.map(([x, y]): Vec2 => [x - hinge[0], y - hinge[1]])
    const strip: Vec2[] = [...rel, ...[...rel].reverse().map(([x, y]): Vec2 => [x, y + 0.028])]
    const absolute = strip.map(([x, y]): Vec2 => [x + hinge[0], y + hinge[1]])
    const g = style ? loft(absolute, skin(0.93)).translate(-hinge[0], -hinge[1], 0) : outline(strip, width, 0.004)
    part('hood', 'hood', [hinge[0], hinge[1], 0], g)
  }

  {
    // the same for the tailgate, down the back of the car from its hinge on the roof
    const { hinge, line, width } = geo.trunk
    const t = 0.035
    const rel = line.map(([x, y]): Vec2 => [x - hinge[0], y - hinge[1]])
    const outer = [...rel].reverse().map(([x, y], i, all): Vec2 => (i === all.length - 1 ? [-t * 0.6, t * 0.6] : [x - t, y + 0.01]))
    const absolute = [...rel, ...outer].map(([x, y]): Vec2 => [x + hinge[0], y + hinge[1]])
    const g = style ? loft(absolute, skin(0.95)).translate(-hinge[0], -hinge[1], 0) : outline([...rel, ...outer], width, 0.008)
    part('trunk', 'trunk', [hinge[0], hinge[1], 0], g)
  }
  return { parts, pieces }
}
