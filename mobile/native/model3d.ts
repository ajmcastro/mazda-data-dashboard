/**
 * The car in 3D for the native app (PLAN.md M88): the surfaces, as plain lists of triangles, with what each piece
 * is. The built-in car comes from the web's own `car3d/build.ts`; the owner's model file (M73) is read here, since
 * three.js's reader wants a browser. Swift only draws them (`ios/MazdaDash/Car3D/`): nothing of the car's shape, of
 * its parts or of where they turn is decided there.
 */
import { strFromU8 } from 'fflate'
import { Euler, Matrix4, Quaternion, Vector3, type BufferGeometry } from 'three'
import type { PartId } from '@frontend/car'
import { builtInPieces, type Piece } from '@frontend/car3d/build'
import { OPEN_ANGLE, carGeometry, type Body, type CarGeometry, type Vec3 } from '@frontend/car3d/geometry'
import { STATE_TONES, meshFrame, parseNodeName, partIdOf, unionBox, type Box, type Kind, type MeshPart, type Tone } from '@frontend/car3d/mesh'

export interface Surface {
  positions: Float32Array
  normals: Float32Array
  indices: Uint32Array
}

export interface PieceOut {
  /** What it is made of; with `state`, the look it has while its part has nothing to show. */
  role: Piece['role']
  state: boolean
  part: PartId | null
  /** Where its vertices and indices are in the lists; the indices count from its own first vertex. */
  vertexStart: number
  vertexCount: number
  indexStart: number
  indexCount: number
}

export interface PartOut {
  id: PartId
  /** The point it turns about; its pieces are placed relative to it. */
  hinge: Vec3
  /** How it turns when it is open: the axis and the angle (radians); null for a part that does not. */
  open: { axis: Vec3; angle: number } | null
}

export interface ModelOut {
  /** Drawn from the owner's own file. */
  own: boolean
  parts: PartOut[]
  pieces: PieceOut[]
  /** Where each part is pointed at, and which way it faces (null: seen from everywhere). */
  anchors: { id: PartId; at: Vec3; normal: Vec3 | null }[]
  centre: Vec3
  radius: number
}

/** The swing of `scene.ts`: a door about its front edge, the hood about its rear one, the tailgate about the roof. */
function opening(kind: Kind, side: number): PartOut['open'] {
  if (kind === 'door') return { axis: [0, 1, 0], angle: side * OPEN_ANGLE.door }
  if (kind === 'hood') return { axis: [0, 0, 1], angle: OPEN_ANGLE.hood }
  if (kind === 'trunk') return { axis: [0, 0, 1], angle: -OPEN_ANGLE.trunk }
  return null
}

const anchorsOut = (anchors: CarGeometry['anchors']): ModelOut['anchors'] =>
  (Object.keys(anchors) as PartId[]).map((id) => ({ id, at: anchors[id].pos, normal: anchors[id].normal }))

/** One surface after the other in three lists. */
class Lists {
  readonly pieces: PieceOut[] = []
  private readonly surfaces: Surface[] = []
  private vertices = 0
  private indices = 0

  add(surface: Surface, piece: Pick<PieceOut, 'role' | 'state' | 'part'>): void {
    const vertexCount = surface.positions.length / 3
    this.pieces.push({ ...piece, vertexStart: this.vertices, vertexCount, indexStart: this.indices, indexCount: surface.indices.length })
    this.surfaces.push(surface)
    this.vertices += vertexCount
    this.indices += surface.indices.length
  }

  joined(): Surface {
    const all: Surface = { positions: new Float32Array(this.vertices * 3), normals: new Float32Array(this.vertices * 3), indices: new Uint32Array(this.indices) }
    this.surfaces.forEach((s, i) => {
      const p = this.pieces[i]
      all.positions.set(s.positions, p.vertexStart * 3)
      all.normals.set(s.normals, p.vertexStart * 3)
      all.indices.set(s.indices, p.indexStart)
    })
    return all
  }
}

// ---------------------------------------------------------------- the built-in car

function surfaceOf(piece: Piece): Surface {
  const g: BufferGeometry = piece.geometry
  const at = new Vector3(...(piece.position ?? [0, 0, 0]))
  const turn = new Quaternion().setFromEuler(new Euler(...(piece.rotation ?? [0, 0, 0])))
  g.applyMatrix4(new Matrix4().compose(at, turn, new Vector3(...(piece.scale ?? [1, 1, 1]))))
  const positions = Float32Array.from(g.attributes.position.array)
  const indices = g.index ? Uint32Array.from(g.index.array) : Uint32Array.from({ length: positions.length / 3 }, (_, i) => i)
  return { positions, normals: Float32Array.from(g.attributes.normal.array), indices }
}

export function builtInModel(body: Partial<Body> | undefined): { model: ModelOut; surface: Surface } {
  const geometry = carGeometry(body)
  const { parts, pieces } = builtInPieces(geometry)
  const lists = new Lists()
  for (const piece of pieces) lists.add(surfaceOf(piece), { role: piece.role, state: piece.state, part: piece.part ?? null })
  return {
    model: {
      own: false,
      parts: [...parts].map(([id, p]) => ({ id, hinge: p.hinge, open: opening(p.kind, p.side) })),
      pieces: lists.pieces,
      anchors: anchorsOut(geometry.anchors),
      centre: geometry.centre,
      radius: geometry.radius,
    },
    surface: lists.joined(),
  }
}

// ---------------------------------------------------------------- the owner's file

interface Glb {
  nodes: { name?: string; mesh?: number; children?: number[]; matrix?: number[]; translation?: number[]; rotation?: number[]; scale?: number[] }[]
  meshes: { primitives: { attributes: Record<string, number>; indices?: number; mode?: number }[] }[]
  accessors: { bufferView: number; byteOffset?: number; componentType: number; count: number; type: string }[]
  bufferViews: { byteOffset?: number; byteLength: number; byteStride?: number }[]
}

const FLOAT = 5126
const INTS: Record<number, Uint8ArrayConstructor | Uint16ArrayConstructor | Uint32ArrayConstructor> = { 5121: Uint8Array, 5123: Uint16Array, 5125: Uint32Array }

/** The named surfaces of a `car.glb` as `make car-mesh` writes it: plain triangles with normals, nothing else. */
function readGlb(file: Uint8Array): { name: string; surface: Surface }[] {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength)
  if (file.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67) throw new Error('The 3D model in this data pack cannot be read.')
  const length = view.getUint32(12, true)
  const gltf = JSON.parse(strFromU8(file.subarray(20, 20 + length))) as Glb
  const data = 20 + length + 8
  const read = (index: number, type: 'float' | 'int') => {
    const a = gltf.accessors[index]
    const v = gltf.bufferViews[a.bufferView]
    const Type = type === 'float' ? Float32Array : INTS[a.componentType]
    const width = type === 'float' ? 3 : 1
    if (!Type || v.byteStride && v.byteStride !== width * Type.BYTES_PER_ELEMENT || (type === 'float' && a.componentType !== FLOAT)) {
      throw new Error('The 3D model in this data pack cannot be read.')
    }
    const start = data + (v.byteOffset ?? 0) + (a.byteOffset ?? 0)
    // a copy: the place in the pack need not fall on a whole number
    return new Type(file.slice(start, start + a.count * width * Type.BYTES_PER_ELEMENT).buffer)
  }
  const out: { name: string; surface: Surface }[] = []
  for (const node of gltf.nodes) {
    if (node.mesh === undefined) continue
    // make car-mesh writes every piece in the project's axes: a file with placed nodes was made by something else
    if (node.matrix || node.translation || node.rotation || node.scale) throw new Error('The 3D model in this data pack cannot be read.')
    for (const p of gltf.meshes[node.mesh].primitives) {
      const positions = read(p.attributes.POSITION, 'float') as Float32Array
      const indices = p.indices === undefined ? Uint32Array.from({ length: positions.length / 3 }, (_, i) => i) : Uint32Array.from(read(p.indices, 'int'))
      out.push({ name: node.name ?? '', surface: { positions, normals: read(p.attributes.NORMAL, 'float') as Float32Array, indices } })
    }
  }
  return out
}

function boxOf(p: Float32Array): Box {
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < p.length; i++) {
    const axis = i % 3
    if (p[i] < min[axis]) min[axis] = p[i]
    if (p[i] > max[axis]) max[axis] = p[i]
  }
  return { min: min as unknown as Vec3, max: max as unknown as Vec3 }
}

/** The neutral look of each tone of the file, as `scene.ts` gives them. */
const ROLE: Record<Tone, Piece['role']> = { body: 'body', glass: 'glass', trim: 'trim', tire: 'tire', lamp: 'lamp' }

export function ownModel(file: Uint8Array, body: Partial<Body> | undefined): { model: ModelOut; surface: Surface } {
  const base = carGeometry(body)
  const { steering } = base.body
  const boxes = new Map<MeshPart, Box>()
  const every: Box[] = []
  const found = readGlb(file).flatMap(({ name, surface }) => {
    const named = parseNodeName(name)
    if (!named) return []
    const box = boxOf(surface.positions)
    every.push(box)
    if (named.part) boxes.set(named.part, boxes.has(named.part) ? unionBox([boxes.get(named.part)!, box]) : box)
    return [{ ...named, surface }]
  })
  if (!found.length) throw new Error('The 3D model in this data pack cannot be read.')
  const frame = meshFrame(boxes, unionBox(every), base, steering)
  const lists = new Lists()
  for (const { part, tone, surface } of found) {
    const id = part ? partIdOf(part, steering) : null
    const info = id ? frame.parts.get(id) : undefined
    if (info) for (let i = 0; i < surface.positions.length; i++) surface.positions[i] -= info.hinge[i % 3]
    lists.add(surface, { role: ROLE[tone], state: !!info && STATE_TONES.includes(tone), part: info ? id : null })
  }
  return {
    model: {
      own: true,
      parts: [...frame.parts].map(([id, p]) => ({ id, hinge: p.hinge, open: opening(p.kind, p.side) })),
      pieces: lists.pieces,
      anchors: anchorsOut(frame.anchors),
      centre: frame.centre,
      radius: frame.radius,
    },
    surface: lists.joined(),
  }
}
