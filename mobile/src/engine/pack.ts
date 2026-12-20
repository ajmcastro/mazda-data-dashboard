/** Loads a data pack (`*.cx5pack`, see `backend/src/mazda_dash/pack.py`) into the in-browser database. */
import { unzipSync, strFromU8 } from 'fflate'
import viewsSql from '../../../backend/src/mazda_dash/model/views.sql?raw'
import type { RawDb } from './db'
import { Con } from './db'

export const SUPPORTED_FORMAT = 2 // 2: the manifest names the car model

/** The car model a pack holds (`model` in the manifest). */
export interface PackModel {
  id: string
  name: string
  platform: string | null
  hidden_pages: string[]
  /** The car's dimensions for the 3D drawing (`body:` in its model.yaml); absent in packs made before M41. */
  body?: PackBody | null
  /** the control units the owner placed (M59); absent in a pack made before */
  layout?: PackUnit[]
  /** the pack holds the owner's own 3D model as `car.glb` (M73); absent in a pack made before */
  mesh?: boolean
  /** M80: "trip_logs" when the car's figures come from its trip logs; absent in a pack made before */
  data_source?: string
}

/** A control unit the owner placed (`layout.yaml`): a zone, or fractions of the car. */
export interface PackUnit {
  ecu: string
  zone: string | null
  at: number[] | null
  source: string | null
}

export interface PackBody {
  length_mm: number | null
  width_mm: number | null
  height_mm: number | null
  wheelbase_mm: number | null
  track_mm: number | null
  wheel_diameter_mm: number | null
  steering: 'left' | 'right'
  /** The outline the 3D drawing uses; absent in packs made before M42 (drawn as the generic car). */
  shape?: string
}

export interface Manifest {
  format: number
  kind: string
  model: PackModel
  created_at: string
  views_sql_sha256: string
  first_data_day: string | null
  last_data_day: string | null
  signals: string[] | 'all'
  signal_prefixes?: string[]
  tables: Record<string, { rows: number; bytes: number; sha256: string }>
}

export class PackError extends Error {}

/** Where the owner's own 3D model is in a pack (`MESH_IN_PACK` in pack.py). */
export const MESH_IN_PACK = 'car.glb'

/** The owner's own 3D model in a pack (M73), or null; reads only that file of the zip. */
export function packMesh(bytes: Uint8Array): Uint8Array | null {
  const files = unzipSync(bytes, { filter: (f) => f.name === MESH_IN_PACK })
  return files[MESH_IN_PACK] ?? null
}

/** Signal families the views read (`starts_with(signal, '<prefix>')`): the warning-lamp bit flags. */
export function usedSignalPrefixes(sql: string = viewsSql): string[] {
  return [...new Set([...sql.matchAll(/starts_with\(signal, '([a-z0-9_]+)'\)/g)].map((m) => m[1]))].sort()
}

/** Tables the views read that older packs did not have (made before the app needed them). */
const REQUIRED_TABLES = ['ref_settings', 'ref_fuel_prices', 'ref_warning_flags']

/** Every `signal_readings` signal the views read (same rule as `used_signals` in pack.py). */
export function usedSignals(sql: string = viewsSql): string[] {
  return [...new Set([...sql.matchAll(/signal = '([a-z0-9_]+)'/g)].map((m) => m[1]))].sort()
}

async function sha256(data: Uint8Array): Promise<string | null> {
  const subtle = globalThis.crypto?.subtle
  if (!subtle) return null // plain-http pages have no crypto.subtle
  const digest = new Uint8Array(await subtle.digest('SHA-256', data as BufferSource))
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** Reads and checks the pack's manifest without touching the database. */
export function readPack(bytes: Uint8Array): { manifest: Manifest; files: Record<string, Uint8Array> } {
  let files: Record<string, Uint8Array>
  try {
    // the owner's 3D model (a few MB) is left zipped: `packMesh` takes it out when it is drawn
    files = unzipSync(bytes, { filter: (f) => f.name !== MESH_IN_PACK })
  } catch {
    throw new PackError('This file is not a data pack (it is not a zip file).')
  }
  if (!files['manifest.json']) throw new PackError('This file is not a data pack (manifest.json is missing).')
  const manifest = JSON.parse(strFromU8(files['manifest.json'])) as Manifest
  if (manifest.kind !== 'cx5pack') throw new PackError('This file is not a data pack.')
  if (manifest.format !== SUPPORTED_FORMAT) {
    throw new PackError(
      `This data pack has format ${manifest.format}; this app reads format ${SUPPORTED_FORMAT}. Update the app or export the pack again.`,
    )
  }
  const model = manifest.model as Partial<PackModel> | undefined
  if (!model || typeof model.id !== 'string' || typeof model.name !== 'string') {
    throw new PackError('This data pack does not say which car model it holds. Export it again with make mobile-pack.')
  }
  const missingTables = REQUIRED_TABLES.filter((t) => !(t in manifest.tables))
  if (missingTables.length) {
    throw new PackError(`This data pack was made by an older version and lacks ${missingTables.join(', ')}. Export it again with make mobile-pack.`)
  }
  if (manifest.signals !== 'all') {
    const prefixes = manifest.signal_prefixes ?? []
    const missingFamilies = usedSignalPrefixes().filter((p) => !prefixes.includes(p))
    if (missingFamilies.length) {
      throw new PackError(`This data pack was made by an older version and lacks signal families the app needs (${missingFamilies.join(', ')}). Export it again with make mobile-pack.`)
    }
    const missing = usedSignals().filter((s) => !(manifest.signals as string[]).includes(s))
    if (missing.length) {
      throw new PackError(`This data pack was made by an older version and lacks signals the app needs (${missing.join(', ')}). Export it again.`)
    }
  }
  return { manifest, files }
}

/** Removes every table, view and macro, so a pack can be loaded again (replace / delete data). */
export async function clearDatabase(raw: RawDb): Promise<void> {
  const con = new Con(raw)
  for (const r of await con.rows('SELECT view_name AS n FROM duckdb_views() WHERE NOT internal')) {
    await con.exec(`DROP VIEW IF EXISTS "${r.n}" CASCADE`)
  }
  for (const r of await con.rows('SELECT table_name AS n FROM duckdb_tables()')) {
    await con.exec(`DROP TABLE IF EXISTS "${r.n}" CASCADE`)
  }
  await con.exec('DROP MACRO IF EXISTS hex2int')
}

/** Statements of a SQL script (no `;` inside strings in views.sql), comments removed. */
function statements(sql: string): string[] {
  return sql
    .split('\n')
    .filter((l) => !l.trim().startsWith('--'))
    .join('\n')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)
}

/** Parquet files get a name of their own on every load: DuckDB remembers a file's metadata by its name, so a
 * second pack (another car, or a newer export) registered under the same name is read with the first one's
 * size and fails ("No magic bytes found"). */
let loads = 0

/** The table of `backend/src/mazda_dash/model/signal_values.py` (keep the two equal). */
export const SIGNAL_VALUES_DDL = 'CREATE TABLE ref_signal_values (signal VARCHAR, value DOUBLE, label VARCHAR, state VARCHAR)'

/** The trip-log tables of `backend/src/mazda_dash/ingest/schema.py` (OBD_DDL, M74; keep them equal). A pack made
 * before M74 has none: they are created empty, so the views that read them work. */
export const OBD_DDL = [
  'CREATE TABLE obd_trips (trip_id VARCHAR, vin VARCHAR, source_file VARCHAR, started_local TIMESTAMP, ' +
    'ended_local TIMESTAMP, app_km DOUBLE, app_fuel_l DOUBLE, app_idle_s DOUBLE, signals INTEGER)',
  'CREATE TABLE obd_readings (trip_id VARCHAR, pid VARCHAR, frame INTEGER, t_s DOUBLE, value DOUBLE)',
  'CREATE TABLE obd_pids (pid VARCHAR, name VARCHAR, unit VARCHAR)',
]

/** The remote control history (REMOTE_DDL there, M85; keep them equal), empty for an older pack. */
export const REMOTE_DDL = [
  'CREATE TABLE remote_commands (vin VARCHAR, registered_at TIMESTAMP, request_type VARCHAR, request_status VARCHAR, ' +
    'result_code VARCHAR, in_service BOOLEAN, requested_at TIMESTAMP, completed_at TIMESTAMP, created_at TIMESTAMP, ' +
    'pushed_at TIMESTAMP)',
]

export interface LoadOptions {
  /** Verify each table's SHA-256 against the manifest (skipped where crypto.subtle is unavailable). */
  verify?: boolean
  /** Views to work out once, as tables, instead of at every question (M87, the native app). A pack never changes
   * after it is loaded, so the answers are the same; it costs a little time here and saves memory and time later. */
  precompute?: readonly string[]
}

/** Replaces the database content with the pack's: tables from Parquet, then all views. */
export async function loadPack(raw: RawDb, bytes: Uint8Array, options: LoadOptions = {}): Promise<Manifest> {
  const { manifest, files } = readPack(bytes)
  await clearDatabase(raw)
  const con = new Con(raw)
  const load = ++loads
  for (const name of Object.keys(manifest.tables)) {
    const data = files[`tables/${name}.parquet`]
    if (!data) throw new PackError(`The data pack is damaged: table ${name} is missing.`)
    if (options.verify !== false) {
      const hash = await sha256(data)
      if (hash && hash !== manifest.tables[name].sha256) throw new PackError(`The data pack is damaged: table ${name} does not match its checksum.`)
    }
    const file = `pack_${load}_${name}.parquet`
    await raw.registerFile(file, data)
    await con.exec(`CREATE TABLE "${name}" AS SELECT * FROM read_parquet('${file}')`)
    await raw.dropFile(file)
  }
  // a pack made before M72 has no documented signal values: an empty table, so the views that read it work
  if (!('ref_signal_values' in manifest.tables)) await con.exec(SIGNAL_VALUES_DDL)
  for (const ddl of [...OBD_DDL, ...REMOTE_DDL]) {
    const table = ddl.split(' ')[2]
    if (!(table in manifest.tables)) await con.exec(ddl)
  }
  const once = new Set(options.precompute)
  for (const st of statements(viewsSql)) {
    const view = /^CREATE OR REPLACE VIEW (\w+) AS\b/.exec(st)?.[1]
    await con.exec(view && once.has(view) ? st.replace('CREATE OR REPLACE VIEW', 'CREATE TABLE') : st)
  }
  return manifest
}
