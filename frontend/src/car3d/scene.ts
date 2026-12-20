// The three.js scene of the car (PLAN.md M39). Everything it draws comes from `geometry.ts` (the shape) and
// `car.ts` (what each part reports), in the pieces of `build.ts`; this file only makes meshes, colours them and renders on request.
// It never runs a render loop: `render()` is called when something changed, so an idle page draws nothing.
// Every colour of the car is read from the page's CSS variables, so both themes work (only the lights are white).

import {
  BufferGeometry, CircleGeometry, Color, DirectionalLight, DoubleSide, EdgesGeometry, Group, HemisphereLight,
  LineBasicMaterial, LineDashedMaterial, LineSegments, Material, Mesh, MeshBasicMaterial, MeshLambertMaterial, Object3D,
  PerspectiveCamera, Raycaster, Scene, Vector2, Vector3, WebGLRenderer,
} from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import type { CarState, PartId, PartState } from '../car'
import { builtInPieces, type Role } from './build'
import { STATE_TONES, parseNodeName, partIdOf, unionBox, type Box, type Kind, type MeshFrame, type MeshPart, type Tone } from './mesh'
import { OPEN_ANGLE, facesCamera, type CarGeometry, type Vec3 } from './geometry'
import type { Point } from './labels'
import { cameraPosition, type Orbit } from './orbit'

interface PartObject {
  kind: Kind
  group: Group
  /** What takes the part's state colour (the built-in car: one panel; a model file: its body and tire pieces). */
  meshes: Mesh<BufferGeometry, MeshLambertMaterial>[]
  /** The base colour of each of those (the panel, the body or the tire). */
  base: ('panel' | 'body' | 'tire')[]
  edges: LineSegments
  /** A model file's part has an outline per piece (the first is `edges`). */
  extraEdges?: LineSegments[]
  /** Sign of the swing for a door (which way is outward), or the closed angle for the hood. */
  side: number
  rest: number
}

/** A model file read (M73): its scene, and the box of each of its parts and of the whole car. */
export interface LoadedMesh {
  root: Object3D
  boxes: Map<MeshPart, Box>
  all: Box
}

/** Reads a car.glb made by `make car-mesh`. Everything is in the file (no textures): nothing else is fetched. */
export async function loadCarMesh(bytes: ArrayBuffer): Promise<LoadedMesh> {
  const gltf = await new GLTFLoader().parseAsync(bytes, '')
  const root = gltf.scene
  root.updateMatrixWorld(true)
  const boxes = new Map<MeshPart, Box>()
  const every: Box[] = []
  root.traverse((o) => {
    const mesh = o as Mesh
    if (!mesh.isMesh) return
    const named = parseNodeName(nodeName(mesh))
    if (!named) return
    mesh.geometry.computeBoundingBox()
    const b = mesh.geometry.boundingBox!.clone().applyMatrix4(mesh.matrixWorld)
    const box: Box = { min: [b.min.x, b.min.y, b.min.z], max: [b.max.x, b.max.y, b.max.z] }
    every.push(box)
    if (named.part) boxes.set(named.part, boxes.has(named.part) ? unionBox([boxes.get(named.part)!, box]) : box)
  })
  if (!every.length) throw new Error('the file has no pieces the dashboard knows (was it made by make car-mesh?)')
  return { root, boxes, all: unionBox(every) }
}

/** A glTF node with one material is the mesh itself; with several it is a group whose children are the meshes. */
function nodeName(o: Object3D): string {
  return parseNodeName(o.name) ? o.name : o.parent ? o.parent.name : o.name
}

const TONE_ROLE: Record<Tone, Role> = { body: 'body', glass: 'glass', trim: 'trim', tire: 'trim', lamp: 'lamp' }

interface Palette {
  body: Color
  panel: Color
  glass: Color
  tire: Color
  hub: Color
  ground: Color
  line: Color
  strong: Color
  muted: Color
  attention: Color
  open: Color
}

/** Vertical angle of view (degrees) on a wide view. */
const FOV = 30

const BEHIND_LINES = { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 } as const

/** The colour of everything that is not a part with a state: neutral tones only, never red or amber. */
const ROLE_COLOUR: Record<SceneRole, (p: Palette) => Color> = {
  body: (p) => p.body, glass: (p) => p.glass, hub: (p) => p.hub, ground: (p) => p.ground,
  trim: (p) => p.tire, lamp: (p) => p.hub, panel: (p) => p.panel,
}

const mix = (a: Color, b: Color, t: number) => a.clone().lerp(b, t)

const luma = (c: Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b

function readPalette(el: Element): Palette {
  const css = getComputedStyle(el)
  const v = (name: string) => new Color().setStyle(css.getPropertyValue(name).trim() || 'gray')
  const bg = v('--bg')
  const panel2 = v('--panel-2')
  const muted = v('--muted')
  const text = v('--text')
  return {
    body: mix(panel2, muted, 0.42),
    panel: mix(panel2, muted, 0.58),
    glass: mix(v('--steel'), bg, 0.45),
    // tires are dark in both themes: the darker of the page's background and text colours
    tire: mix(luma(bg) < luma(text) ? bg : text, muted, 0.22),
    hub: mix(muted, text, 0.25),
    ground: mix(v('--panel'), muted, 0.08),
    line: mix(muted, text, 0.35),
    strong: text,
    muted,
    attention: v('--accent'),
    open: v('--amber'),
  }
}

type SceneRole = Role | 'ground'

export class CarScene {
  private renderer: WebGLRenderer
  private scene = new Scene()
  private camera = new PerspectiveCamera(FOV, 2, 0.1, 100)
  private parts = new Map<PartId, PartObject>()
  private fixed: { mesh: Mesh; role: SceneRole }[] = []
  private bodyEdges: LineSegments[] = []
  private solid = new LineBasicMaterial()
  private strong = new LineBasicMaterial()
  private dashed = new LineDashedMaterial({ dashSize: 0.06, gapSize: 0.05 })
  private palette: Palette
  private car: CarState | null = null
  private selected: PartId | null = null
  private width = 1
  private height = 1
  private cameraAt: Vec3 = [0, 0, 0]
  private raycaster = new Raycaster()
  private canvas: HTMLCanvasElement
  private geometry: CarGeometry
  private anchors: CarGeometry['anchors']
  private centre: Vec3
  private fromFile = false

  /**
   * Throws when the browser cannot give a WebGL context. `onLost` is called if the context is taken away later.
   * With `file`, the owner's model file is drawn instead of the built-in shapes (M73).
   */
  constructor(
    canvas: HTMLCanvasElement,
    geometry: CarGeometry,
    onLost: () => void,
    file?: { loaded: LoadedMesh; frame: MeshFrame; steering: 'left' | 'right' },
  ) {
    this.canvas = canvas
    this.geometry = geometry
    this.anchors = file ? file.frame.anchors : geometry.anchors
    this.centre = file ? file.frame.centre : geometry.centre
    this.renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true })
    this.renderer.setClearColor(0x000000, 0)
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault()
      onLost()
    })
    this.palette = readPalette(canvas)
    if (file) this.buildFromFile(file.loaded, file.frame, file.steering)
    else this.build()
    this.recolor()
  }

  // ---- building ----

  private edgesOf(g: BufferGeometry, angle = 28): LineSegments {
    const lines = new LineSegments(new EdgesGeometry(g, angle), this.solid)
    lines.computeLineDistances() // needed when a part switches to the dashed material
    return lines
  }

  private addFixed(g: BufferGeometry, role: Role, parent: Object3D = this.scene, edges = true): Mesh {
    // the faces are pushed back a little so the outline drawn on their edges is not half hidden by them
    const material = new MeshLambertMaterial({ ...BEHIND_LINES, side: DoubleSide, ...(role === 'glass' ? { transparent: true, opacity: 0.55 } : {}) })
    const mesh = new Mesh(g, material)
    parent.add(mesh)
    this.fixed.push({ mesh, role })
    if (edges) {
      const lines = this.edgesOf(g)
      parent.add(lines)
      this.bodyEdges.push(lines)
    }
    return mesh
  }

  /**
   * The owner's model file instead of the built-in shapes (M73): its pieces in neutral colours, each part's
   * pieces in a group that turns about the part's hinge. Outlines only on the part picked out (a whole bought
   * mesh outlined would be too dense, and slow).
   */
  private buildFromFile(loaded: LoadedMesh, frame: MeshFrame, steering: 'left' | 'right') {
    const groups = new Map<PartId, Group>()
    const meshes: Mesh[] = []
    loaded.root.traverse((o) => {
      if ((o as Mesh).isMesh) meshes.push(o as Mesh)
    })
    for (const source of meshes) {
      const named = parseNodeName(nodeName(source))
      if (!named) continue
      const g = source.geometry.clone().applyMatrix4(source.matrixWorld)
      const id = named.part ? partIdOf(named.part, steering) : null
      const info = id ? frame.parts.get(id) : undefined
      if (!id || !info) {
        this.addFixed(g, TONE_ROLE[named.tone], this.scene, false)
        continue
      }
      let group = groups.get(id)
      if (!group) {
        group = new Group()
        group.position.set(...info.hinge)
        this.scene.add(group)
        groups.set(id, group)
      }
      g.translate(-info.hinge[0], -info.hinge[1], -info.hinge[2])
      if (STATE_TONES.includes(named.tone)) {
        const mesh = new Mesh(g, new MeshLambertMaterial({ ...BEHIND_LINES, side: DoubleSide }))
        mesh.userData.part = id
        group.add(mesh)
        const edges = new LineSegments(new EdgesGeometry(g, 40), this.solid)
        edges.computeLineDistances()
        group.add(edges)
        const part = this.parts.get(id)
        if (part) {
          part.meshes.push(mesh)
          part.base.push(named.tone === 'tire' ? 'tire' : 'body')
          ;(part.extraEdges ??= []).push(edges)
        } else {
          this.parts.set(id, {
            kind: info.kind, group, meshes: [mesh], base: [named.tone === 'tire' ? 'tire' : 'body'], edges, side: info.side, rest: 0, extraEdges: [],
          })
        }
      } else {
        const piece = this.addFixed(g, TONE_ROLE[named.tone], group, false)
        piece.userData.part = id
      }
    }
    // a part whose pieces are all glass or trim still turns: give it an empty state list
    for (const [id, group] of groups) {
      if (!this.parts.has(id)) {
        const info = frame.parts.get(id)!
        const edges = new LineSegments(new BufferGeometry(), this.solid)
        this.parts.set(id, { kind: info.kind, group, meshes: [], base: [], edges, side: info.side, rest: 0, extraEdges: [] })
      }
    }
    this.fromFile = true
    this.addGroundAndLights(frame.radius)
  }

  private addGroundAndLights(radius: number) {
    const ground = new Mesh(new CircleGeometry(radius * 1.25, 72), new MeshBasicMaterial({ transparent: true, opacity: 0.55 }))
    ground.rotation.x = -Math.PI / 2
    ground.position.y = -0.002
    this.scene.add(ground)
    this.fixed.push({ mesh: ground, role: 'ground' })
    this.scene.add(new HemisphereLight(0xffffff, 0x888888, 2.1))
    const sun = new DirectionalLight(0xffffff, 1.6)
    sun.position.set(4, 8, -5)
    this.scene.add(sun)
  }

  /** The built-in car (`build.ts`), made into meshes. */
  private build() {
    const { parts, pieces } = builtInPieces(this.geometry)
    const groups = new Map<PartId, Group>()
    for (const [id, part] of parts) {
      const group = new Group()
      group.position.set(...part.hinge)
      this.scene.add(group)
      groups.set(id, group)
    }
    for (const piece of pieces) {
      const parent: Object3D = (piece.part && groups.get(piece.part)) || this.scene
      const place = (o: Object3D) => {
        if (piece.position) o.position.set(...piece.position)
        if (piece.rotation) o.rotation.set(...piece.rotation)
      }
      let mesh: Mesh
      if (piece.state && piece.part) {
        const { kind, side } = parts.get(piece.part)!
        const panel = new Mesh(piece.geometry, new MeshLambertMaterial({ ...BEHIND_LINES, side: DoubleSide }))
        const edges = this.edgesOf(piece.geometry)
        place(edges)
        parent.add(panel, edges)
        this.parts.set(piece.part, { kind, group: parent as Group, meshes: [panel], base: [piece.role === 'tire' ? 'tire' : 'panel'], edges, side, rest: 0 })
        mesh = panel
      } else {
        mesh = this.addFixed(piece.geometry, piece.role as Role, parent, piece.edges)
        if (piece.edges) place(this.bodyEdges.at(-1)!)
      }
      place(mesh)
      if (piece.scale) mesh.scale.set(...piece.scale)
      if (piece.part) mesh.userData.part = piece.part
    }
    this.addGroundAndLights(this.geometry.radius)
  }

  // ---- state ----

  /** What the car reports, and which part is picked out. Call `render()` afterwards. */
  setCar(car: CarState, selected: PartId | null) {
    this.car = car
    this.selected = selected
    this.apply()
  }

  /** Re-reads the page's colours (after a theme change). */
  recolor() {
    const p = (this.palette = readPalette(this.canvas))
    this.solid.color.copy(p.line)
    this.strong.color.copy(p.strong)
    this.dashed.color.copy(p.muted)
    for (const { mesh, role } of this.fixed) {
      const material = mesh.material as MeshLambertMaterial | MeshBasicMaterial
      material.color.copy(ROLE_COLOUR[role](p))
    }
    this.apply()
  }

  private apply() {
    const p = this.palette
    const states = new Map<PartId, PartState>((this.car?.parts ?? []).map((part) => [part.id, part.state]))
    for (const [id, o] of this.parts) {
      const state = states.get(id) ?? 'absent'
      o.meshes.forEach((mesh, i) => {
        const material = mesh.material
        material.color.copy(state === 'attention' ? p.attention : state === 'open' ? p.open : p[o.base[i]])
        material.transparent = state === 'unknown'
        material.opacity = state === 'unknown' ? 0.22 : 1
        material.depthWrite = state !== 'unknown'
        material.needsUpdate = true
      })
      const line = id === this.selected ? this.strong : state === 'unknown' ? this.dashed : this.solid
      for (const edges of [o.edges, ...(o.extraEdges ?? [])]) {
        edges.material = line
        // a model file's parts are outlined only when picked out or unknown
        edges.visible = !this.fromFile || id === this.selected || state === 'unknown'
      }
      const open = state === 'open'
      if (o.kind === 'door') o.group.rotation.y = open ? o.side * OPEN_ANGLE.door : 0
      else if (o.kind === 'hood') o.group.rotation.z = o.rest + (open ? OPEN_ANGLE.hood : 0)
      else if (o.kind === 'trunk') o.group.rotation.z = open ? -OPEN_ANGLE.trunk : 0
    }
  }

  // ---- camera, size, drawing ----

  setOrbit(orbit: Orbit) {
    const target = this.centre
    this.cameraAt = cameraPosition(orbit, target)
    this.camera.position.set(...this.cameraAt)
    this.camera.lookAt(target[0], target[1], target[2])
    this.camera.updateMatrixWorld()
  }

  resize(width: number, height: number) {
    this.width = Math.max(1, width)
    this.height = Math.max(1, height)
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    this.renderer.setSize(this.width, this.height, false)
    this.camera.aspect = this.width / this.height
    // on a view narrower than 3:2 the angle opens up so the car's length still fits across (a phone in portrait)
    const half = Math.tan((FOV / 2) * (Math.PI / 180)) * Math.max(1, 1.5 / this.camera.aspect)
    this.camera.fov = 2 * Math.atan(half) * (180 / Math.PI)
    this.camera.updateProjectionMatrix()
  }

  render() {
    this.renderer.render(this.scene, this.camera)
  }

  /** Where the given parts are on screen (pixels), and whether each is turned towards the camera. */
  project(ids: readonly PartId[]): Point[] {
    const v = new Vector3()
    return ids.map((id) => {
      const anchor = this.anchors[id]
      v.set(...anchor.pos).project(this.camera)
      return { id, x: ((v.x + 1) / 2) * this.width, y: ((1 - v.y) / 2) * this.height, facing: facesCamera(anchor, this.cameraAt) }
    })
  }

  /** The part under a point of the canvas (pixels), or null: the body hides what is behind it. */
  pick(x: number, y: number): PartId | null {
    this.raycaster.setFromCamera(new Vector2((x / this.width) * 2 - 1, 1 - (y / this.height) * 2), this.camera)
    const targets = [...[...this.parts.values()].flatMap((o) => o.meshes), ...this.fixed.filter((f) => f.role !== 'ground').map((f) => f.mesh)]
    const hit = this.raycaster.intersectObjects(targets, false)[0]
    return (hit?.object.userData.part as PartId | undefined) ?? null
  }

  /** Frees the GPU memory. The scene cannot be used afterwards. */
  dispose() {
    this.scene.traverse((o) => {
      const mesh = o as Partial<Mesh>
      mesh.geometry?.dispose()
      const material = mesh.material as Material | Material[] | undefined
      for (const m of Array.isArray(material) ? material : material ? [material] : []) m.dispose()
    })
    this.solid.dispose()
    this.strong.dispose()
    this.dashed.dispose()
    this.renderer.dispose()
  }
}

/** Whether this browser can draw the scene at all (asked before the canvas is shown). */
export function webglAvailable(): boolean {
  try {
    const canvas = document.createElement('canvas')
    return !!(canvas.getContext('webgl2') || canvas.getContext('webgl'))
  } catch {
    return false
  }
}
