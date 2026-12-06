import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { carGeometry } from './geometry'
import {
  MESH_PARTS, TONES, anchorOf, hingeOf, kindOf, meshFrame, parseDrawing, parseNodeName, partIdOf, sideOf, unionBox, type Box, type MeshPart,
} from './mesh'

const box = (min: [number, number, number], max: [number, number, number]): Box => ({ min, max })

describe('the parts of a model file (M73)', () => {
  it('lists the same parts and tones as the converter', () => {
    const core = readFileSync(fileURLToPath(new URL('../../../backend/src/mazda_dash/carmesh/core.py', import.meta.url)), 'utf8')
    const listed = (name: string) => [...core.match(new RegExp(`${name} = \\(([^)]*)\\)`))![1].matchAll(/"([a-z_]+)"/g)].map((m) => m[1])
    expect(listed('MESH_PARTS')).toEqual([...MESH_PARTS])
    expect(listed('TONES')).toEqual([...TONES])
  })

  it('reads the node names the converter writes', () => {
    expect(parseNodeName('part-door_front_left-body')).toEqual({ part: 'door_front_left', tone: 'body' })
    expect(parseNodeName('part-wheel_fl-tire')).toEqual({ part: 'wheel_fl', tone: 'tire' })
    expect(parseNodeName('body-glass')).toEqual({ part: null, tone: 'glass' })
    // what it does not know is left out
    expect(parseNodeName('part-door_driver-body')).toBeNull()
    expect(parseNodeName('body-chrome')).toBeNull()
    expect(parseNodeName('Object_138')).toBeNull()
    expect(parseNodeName('partdoor_front_leftbody')).toBeNull() // what three.js makes of "part:...:body"
  })

  it('puts the driver door on the steering side', () => {
    expect(partIdOf('door_front_left', 'left')).toBe('door_driver')
    expect(partIdOf('door_front_right', 'left')).toBe('door_passenger')
    expect(partIdOf('door_front_left', 'right')).toBe('door_passenger')
    expect(partIdOf('door_front_right', 'right')).toBe('door_driver')
    expect(partIdOf('door_rear_left', 'right')).toBe('door_rear_left')
    expect(partIdOf('wheel_rr', 'left')).toBe('wheel_rr')
    expect(kindOf('door_driver')).toBe('door')
    expect(kindOf('engine')).toBeNull()
  })

  it('finds the hinges from the boxes', () => {
    const leftDoor = box([-0.25, 0.4, -0.93], [0.88, 1.15, -0.79])
    expect(sideOf(leftDoor)).toBe(-1)
    expect(hingeOf('door', leftDoor)).toEqual([0.88, 0, -0.93]) // front edge, outer face
    expect(hingeOf('door', box([-0.25, 0.4, 0.79], [0.88, 1.15, 0.93]))).toEqual([0.88, 0, 0.93])
    expect(hingeOf('hood', box([1.07, 0.93, -0.8], [2.21, 1.17, 0.8]))).toEqual([1.07, 1.17, 0]) // rear edge, on top
    expect(hingeOf('trunk', box([-2.35, 0.63, -0.71], [-1.63, 1.61, 0.71]))).toEqual([-1.63, 1.61, 0]) // the roof end
  })

  it('hangs the labels outside the parts', () => {
    const wheel = anchorOf('wheel', box([1, 0, 0.72], [1.74, 0.72, 0.93]))
    expect(wheel.pos[2]).toBe(0.93)
    expect(wheel.normal).toEqual([0, 0, 1])
    expect(anchorOf('hood', box([1, 0.9, -0.8], [2.2, 1.2, 0.8]))).toEqual({ pos: [1.6, 1.2, 0], normal: [0, 1, 0] })
    expect(anchorOf('trunk', box([-2.3, 0.6, -0.7], [-1.6, 1.6, 0.7])).normal).toEqual([-1, 0, 0])
  })

  it('frames the whole car, the file where it has a part and the built-in car elsewhere', () => {
    const base = carGeometry({ length: 4.6, width: 1.85, height: 1.68 })
    const boxes = new Map<MeshPart, Box>([
      ['door_front_left', box([-0.25, 0.4, -0.93], [0.88, 1.15, -0.79])],
      ['wheel_rr', box([-1.79, 0, 0.72], [-1.07, 0.72, 0.93])],
    ])
    const all = box([-2.3, 0, -0.93], [2.3, 1.68, 0.93])
    const frame = meshFrame(boxes, all, base, 'left')
    expect([...frame.parts.keys()]).toEqual(['door_driver', 'wheel_rr'])
    expect(frame.parts.get('door_driver')).toEqual({ kind: 'door', hinge: [0.88, 0, -0.93], side: -1 })
    expect(frame.anchors.door_driver.pos[2]).toBe(-0.93)
    // the engine has no piece in the file: the built-in car's point, scaled to the file's size
    expect(frame.anchors.engine.pos[0]).toBeCloseTo(base.anchors.engine.pos[0] * (4.6 / 4.6))
    expect(frame.anchors.engine.pos[2]).toBeCloseTo(base.anchors.engine.pos[2] * (1.86 / 1.85))
    expect(frame.radius).toBeCloseTo(Math.hypot(4.6, 1.68, 1.86) / 2)
    expect(unionBox([...boxes.values()])).toEqual(box([-1.79, 0, -0.93], [0.88, 1.15, 0.93]))
  })

  it('shows the model file unless the reader chose the built-in car', () => {
    expect(parseDrawing(null)).toBe('model')
    expect(parseDrawing('built-in')).toBe('built-in')
    expect(parseDrawing('nonsense')).toBe('model')
  })
})
