/** The car in 3D as the native app gets it (mobile/native/model3d.ts, PLAN.md M88). */
import { describe, expect, it } from 'vitest'
import { carGeometry } from '@frontend/car3d/geometry'
import { SHAPES } from '@frontend/car3d/shapes/common'
import { builtInModel, ownModel, type ModelOut, type Surface } from '../native/model3d'

/** Every index points inside its own piece, every normal has length one, every number is a number. */
function sound({ model, surface }: { model: ModelOut; surface: Surface }) {
  expect(surface.normals.length).toBe(surface.positions.length)
  expect(surface.positions.every(Number.isFinite)).toBe(true)
  let vertices = 0
  let indices = 0
  for (const p of model.pieces) {
    expect([p.vertexStart, p.indexStart]).toEqual([vertices, indices])
    expect(p.indexCount % 3).toBe(0)
    expect(p.indexCount).toBeGreaterThan(0)
    expect(Math.max(...surface.indices.subarray(p.indexStart, p.indexStart + p.indexCount))).toBeLessThan(p.vertexCount)
    vertices += p.vertexCount
    indices += p.indexCount
  }
  expect([vertices * 3, indices]).toEqual([surface.positions.length, surface.indices.length])
  for (let i = 0; i < surface.normals.length; i += 3) {
    expect(Math.hypot(surface.normals[i], surface.normals[i + 1], surface.normals[i + 2])).toBeCloseTo(1, 2)
  }
}

/** The box of the whole car, its pieces put back at their hinges. */
function size({ model, surface }: { model: ModelOut; surface: Surface }) {
  const hinge = new Map(model.parts.map((p) => [p.id, p.hinge]))
  const lo = [Infinity, Infinity, Infinity]
  const hi = [-Infinity, -Infinity, -Infinity]
  for (const p of model.pieces) {
    const at = (p.part && hinge.get(p.part)) || [0, 0, 0]
    for (let i = p.vertexStart * 3; i < (p.vertexStart + p.vertexCount) * 3; i++) {
      const v = surface.positions[i] + at[i % 3]
      lo[i % 3] = Math.min(lo[i % 3], v)
      hi[i % 3] = Math.max(hi[i % 3], v)
    }
  }
  return hi.map((v, i) => v - lo[i])
}

describe.each(SHAPES)('the built-in %s', (shape) => {
  const made = builtInModel({ shape })
  const geometry = carGeometry({ shape })
  it('is sound and has the size of the car', () => {
    sound(made)
    const [length, height, width] = size(made)
    expect(Math.abs(length - geometry.body.length)).toBeLessThan(0.15)
    expect(Math.abs(height - geometry.body.height)).toBeLessThan(0.15)
    expect(width).toBeGreaterThan(geometry.body.width - 0.05)
  })
  it('has every wheel, door, hood and trunk as a part that takes a state', () => {
    const stateful = new Set(made.model.pieces.filter((p) => p.state).map((p) => p.part))
    expect(stateful.size).toBe(made.model.parts.length)
    expect([...stateful]).toEqual(expect.arrayContaining(['wheel_fl', 'door_driver', 'hood', 'trunk']))
    expect(made.model.parts.find((p) => p.id === 'wheel_fl')!.open).toBeNull()
    expect(made.model.parts.find((p) => p.id === 'hood')!.open!.axis).toEqual([0, 0, 1])
  })
})

/** A car.glb as `make car-mesh` writes it: one triangle per named piece. */
function glb(pieces: [name: string, corners: number[]][], extra: object = {}): Uint8Array {
  const bytes = new Uint8Array(pieces.length * (72 + 8))
  const floats = new DataView(bytes.buffer)
  const gltf = { nodes: [] as object[], meshes: [] as object[], accessors: [] as object[], bufferViews: [] as object[] }
  pieces.forEach(([name, corners], i) => {
    const start = i * 80
    ;[...corners, 0, 0, 1, 0, 0, 1, 0, 0, 1].forEach((v, k) => floats.setFloat32(start + k * 4, v, true))
    ;[0, 1, 2].forEach((v, k) => floats.setUint16(start + 72 + k * 2, v, true))
    const n = gltf.accessors.length
    gltf.bufferViews.push({ byteOffset: start, byteLength: 36 }, { byteOffset: start + 36, byteLength: 36 }, { byteOffset: start + 72, byteLength: 6 })
    gltf.accessors.push(
      { bufferView: n, componentType: 5126, count: 3, type: 'VEC3' }, { bufferView: n + 1, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: n + 2, componentType: 5123, count: 3, type: 'SCALAR' },
    )
    gltf.meshes.push({ primitives: [{ attributes: { POSITION: n, NORMAL: n + 1 }, indices: n + 2 }] })
    gltf.nodes.push({ name, mesh: i, ...extra })
  })
  let json = JSON.stringify(gltf)
  while (json.length % 4) json += ' '
  const out = new Uint8Array(20 + json.length + 8 + bytes.length + 3).subarray(3) // not at a whole number, as in a pack
  const head = new DataView(out.buffer, out.byteOffset)
  ;[0x46546c67, 2, out.length, json.length, 0x4e4f534a].forEach((v, i) => head.setUint32(i * 4, v, true))
  out.set([...json].map((c) => c.charCodeAt(0)), 20)
  head.setUint32(20 + json.length, bytes.length, true)
  out.set(bytes, 28 + json.length)
  return out
}

const body = [2.3, 0, 0.9, -2.3, 0, -0.9, 0, 1.7, 0]
const door = [0.9, 0.4, -0.9, -0.1, 0.4, -0.9, 0.4, 1.2, -0.9]

describe("the owner's own model", () => {
  it('keeps its pieces, names its parts by the steering side and turns a door about its front edge', () => {
    const file = glb([['body-body', body], ['part-door_front_left-body', door], ['part-door_front_left-glass', door], ['something else', body]])
    const left = ownModel(file, { steering: 'left' })
    sound(left)
    expect(left.model.own).toBe(true)
    expect(left.model.pieces.map((p) => [p.role, p.state, p.part])).toEqual([['body', false, null], ['body', true, 'door_driver'], ['glass', false, 'door_driver']])
    const [part] = left.model.parts
    expect(part.hinge.map((v) => Math.round(v * 100) / 100)).toEqual([0.9, 0, -0.9])
    expect(part.open!.angle).toBeLessThan(0) // outward, on the left
    expect(left.surface.positions[left.model.pieces[1].vertexStart * 3]).toBeCloseTo(0, 5)
    expect(ownModel(file, { steering: 'right' }).model.parts[0].id).toBe('door_passenger')
  })
  it('refuses what make car-mesh did not write', () => {
    expect(() => ownModel(new Uint8Array(40), undefined)).toThrow('cannot be read')
    expect(() => ownModel(glb([['nothing known', body]]), undefined)).toThrow('cannot be read')
    expect(() => ownModel(glb([['body-body', body]], { translation: [1, 0, 0] }), undefined)).toThrow('cannot be read')
  })
})
