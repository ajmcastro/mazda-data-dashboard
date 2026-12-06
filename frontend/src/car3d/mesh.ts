// The owner's own 3D model of the car (PLAN.md M73): pure numbers about a `car.glb` made by `make car-mesh`.
// No three.js here (the scene reads the file and hands over the boxes of its parts), so the mapping of the file's
// parts to the dashboard's, the hinges and the points the labels hang on are unit tested.
//
// The file is in the project's axes (metres; front +x, up +y, right +z; standing on the ground, centred). Its
// nodes are named `part-<part>-<tone>` (a part with a state) or `body-<tone>` (the rest of the car): no colons,
// which three.js strips from node names.

import type { PartId } from '../car'
import type { Anchor, CarGeometry, Vec3 } from './shapes/common'

/** The parts a model file can give. Keep equal to MESH_PARTS in backend/src/mazda_dash/carmesh/core.py. */
export const MESH_PARTS = [
  'wheel_fl', 'wheel_fr', 'wheel_rl', 'wheel_rr',
  'door_front_left', 'door_front_right', 'door_rear_left', 'door_rear_right',
  'hood', 'trunk', 'fuel',
] as const
export type MeshPart = (typeof MESH_PARTS)[number]

/** The neutral colours of a piece. Keep equal to TONES in core.py. */
export const TONES = ['body', 'glass', 'trim', 'tire', 'lamp'] as const
export type Tone = (typeof TONES)[number]

/** Tones that take a part's state colour (the panel or the tire); glass, trim and lamps keep theirs. */
export const STATE_TONES: readonly Tone[] = ['body', 'tire']

export interface NodeName {
  part: MeshPart | null
  tone: Tone
}

/** What a node of car.glb is, or null for a name the dashboard does not know (left out). */
export function parseNodeName(name: string): NodeName | null {
  const bits = name.split('-')
  const tone = bits.at(-1) as Tone
  if (!TONES.includes(tone)) return null
  if (bits.length === 2 && bits[0] === 'body') return { part: null, tone }
  if (bits.length === 3 && bits[0] === 'part' && (MESH_PARTS as readonly string[]).includes(bits[1])) {
    return { part: bits[1] as MeshPart, tone }
  }
  return null
}

/** The dashboard's part for a part of the file: the data says "driver door", so the steering side decides. */
export function partIdOf(part: MeshPart, steering: 'left' | 'right'): PartId {
  switch (part) {
    case 'door_front_left':
      return steering === 'left' ? 'door_driver' : 'door_passenger'
    case 'door_front_right':
      return steering === 'left' ? 'door_passenger' : 'door_driver'
    default:
      return part
  }
}

export interface Box {
  min: Vec3
  max: Vec3
}

export type Kind = 'wheel' | 'door' | 'hood' | 'trunk' | 'fuel'

export function kindOf(id: PartId): Kind | null {
  if (id.startsWith('wheel_')) return 'wheel'
  if (id.startsWith('door_')) return 'door'
  if (id === 'hood' || id === 'trunk' || id === 'fuel') return id
  return null
}

/** +1 for a part on the car's right (+z), -1 on its left. */
export function sideOf(box: Box): 1 | -1 {
  return box.min[2] + box.max[2] >= 0 ? 1 : -1
}

/**
 * Where a part turns when it opens, from its box: a door at its front edge, on its outer face; the hood at its
 * rear edge, on top; the tailgate at its top edge, at the front of its box (the roof). A wheel does not turn.
 */
export function hingeOf(kind: Kind, box: Box): Vec3 {
  const side = sideOf(box)
  switch (kind) {
    case 'door':
      return [box.max[0], 0, side > 0 ? box.max[2] : box.min[2]]
    case 'hood':
      return [box.min[0], box.max[1], 0]
    case 'trunk':
      return [box.max[0], box.max[1], 0]
    default:
      return [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2]
  }
}

/** Where a part's label hangs, on the outside of its box, and which way that surface faces. */
export function anchorOf(kind: Kind, box: Box): Anchor {
  const c: Vec3 = [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2]
  const side = sideOf(box)
  switch (kind) {
    case 'wheel':
    case 'door':
    case 'fuel':
      return { pos: [c[0], kind === 'door' ? box.min[1] + 0.4 * (box.max[1] - box.min[1]) : c[1], side > 0 ? box.max[2] : box.min[2]], normal: [0, 0, side] }
    case 'hood':
      return { pos: [c[0], box.max[1], 0], normal: [0, 1, 0] }
    case 'trunk':
      return { pos: [box.min[0], c[1], 0], normal: [-1, 0, 0] }
  }
}

/** The box around everything in the file. */
export function unionBox(boxes: readonly Box[]): Box {
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  for (const b of boxes) {
    for (let i = 0; i < 3; i++) {
      min[i] = Math.min(min[i], b.min[i])
      max[i] = Math.max(max[i], b.max[i])
    }
  }
  return { min: min as unknown as Vec3, max: max as unknown as Vec3 }
}

export interface MeshFrame {
  /** Each part the file has, with where it turns and where its label hangs. */
  parts: Map<PartId, { kind: Kind; hinge: Vec3; side: 1 | -1 }>
  /** Labels: the file's parts where it has them, the built-in car's points for the rest (engine, dash, fuel). */
  anchors: Record<PartId, Anchor>
  centre: Vec3
  radius: number
}

/**
 * The parts, hinges, label points and camera target of a model file: `boxes` are the boxes of its parts (by the
 * file's names), `all` the box of the whole car, `base` the built-in car of the same body (for the parts the file
 * has no piece for). Their anchors are scaled from the built-in car to the file's size.
 */
export function meshFrame(boxes: ReadonlyMap<MeshPart, Box>, all: Box, base: CarGeometry, steering: 'left' | 'right'): MeshFrame {
  const size: Vec3 = [all.max[0] - all.min[0], all.max[1] - all.min[1], all.max[2] - all.min[2]]
  const scale: Vec3 = [size[0] / base.body.length, size[1] / base.body.height, size[2] / base.body.width]
  const middle: Vec3 = [(all.min[0] + all.max[0]) / 2, 0, (all.min[2] + all.max[2]) / 2]
  const anchors = Object.fromEntries(
    Object.entries(base.anchors).map(([id, a]) => [
      id,
      { ...a, pos: [middle[0] + a.pos[0] * scale[0], a.pos[1] * scale[1], middle[2] + a.pos[2] * scale[2]] as Vec3 },
    ]),
  ) as Record<PartId, Anchor>
  const parts: MeshFrame['parts'] = new Map()
  for (const [name, box] of boxes) {
    const id = partIdOf(name, steering)
    const kind = kindOf(id)
    if (!kind) continue
    parts.set(id, { kind, hinge: hingeOf(kind, box), side: sideOf(box) })
    anchors[id] = anchorOf(kind, box)
  }
  const centre: Vec3 = [middle[0], size[1] * 0.42, middle[2]]
  const radius = Math.hypot(size[0], size[1], size[2]) / 2
  return { parts, anchors, centre, radius }
}

// ---- the choice of drawing, per device ----

export type Drawing = 'model' | 'built-in'
export const DRAWING_KEY = 'cx5.car3d'

/** The stored choice; the model file is shown when there is one, unless the reader chose the built-in car. */
export function parseDrawing(value: string | null): Drawing {
  return value === 'built-in' ? 'built-in' : 'model'
}
