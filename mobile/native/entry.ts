/**
 * The phone's data engine (`src/engine/`, unchanged) for the native apps: bundled by build.mjs into one script that
 * iOS runs in JavaScriptCore, with the SQL answered by native DuckDB (PLAN.md M86). The web app never loads this.
 * The other side is `ios/CarEngine/Sources/CarEngine/CarEngine.swift`.
 */
import { installUrl } from './url'
import { Api } from '../src/engine/api'
import { replayAcks, type AckStore } from '../src/engine/alerts'
import { Con } from '../src/engine/db'
import { alertsPage, dayPage, faultPage, faultsPage, rangeOf, statusPage, warningsPage } from './pages'
import type { RawDb } from '../src/engine/db'
import { loadPack, packMesh, type Manifest } from '../src/engine/pack'
import { bodyOfModel } from '@frontend/car3d/shapes/common'
import { builtInModel, ownModel } from './model3d'
import { carReminders, carSummary } from './summary'
import { checkNote, noteForm, notesList, type Note } from './notes'
import { comparePage, diagnosticsPage, healthPage, reportPage, trendsPage, tripsPage, type OtherCar } from './pages2'
import { phoneText } from '../src/messages'
import { beforeOf, cardScreen, carScreen, garageNote, importedLines, overviewScreen, setReader, type Before, type Period, type Reader } from './screens'

/** What Swift provides. A failing call throws. */
interface Host {
  query(sql: string): string
  writeFile(name: string, bytes: Uint8Array): void
  removeFile(name: string): void
  sha256(bytes: Uint8Array): number[]
  /** What was acknowledged on this device, per car: JSON of dedup_key -> when (UTC), and one more. */
  acks(model: string): string
  saveAck(model: string, key: string, at: string): void
  /** The triangles of the model being asked for, before its description is answered. */
  surface(positions: Float32Array, normals: Float32Array, indices: Uint32Array): void
}

installUrl()

const scope = globalThis as unknown as { host: Host; crypto?: unknown; carEngine: unknown }
const host = scope.host

// pack.ts checks each table against its checksum where this exists
scope.crypto ??= {
  subtle: { digest: async (_: string, data: Uint8Array) => new Uint8Array(host.sha256(data)).buffer },
}

const raw: RawDb = {
  query: async (sql) => JSON.parse(host.query(sql)),
  registerFile: async (name, bytes) => host.writeFile(name, bytes),
  dropFile: async (name) => host.removeFile(name),
}

/** Views worked out once when a pack is loaded: the ones the screens read again and again. The trip logs' alone took
 * hundreds of MB at every question (measured in M86 and M87). The goldens prove the answers stay the same. */
const PRECOMPUTE = [
  'v_obd_trip_summary', 'v_mazda_status', 'v_obd_status', 'v_tire_snapshots', 'v_tire_readings', 'v_odometer_readings', 'v_odometer_daily',
  'v_trip_segments', 'v_car_warning_readings', 'v_dtc_headers', 'v_dtc_readings', 'v_dtc_events', 'v_unit_last_answer',
  'v_warning_episodes', 'v_warning_flag_readings',
]

/** Acknowledgements made on this device, kept by the app per car (a new pack of the car keeps them). */
const acks: AckStore = {
  load: async () => (loaded ? (JSON.parse(host.acks(loaded.model.id)) as Record<string, string>) : {}),
  save: async (key, at) => {
    if (loaded) host.saveAck(loaded.model.id, key, at)
  },
}

let api = new Api({ acks })
let loaded: Manifest | null = null
let packBytes: Uint8Array | null = null

type Done = (json: string) => void
type Failed = (message: string) => void

const answer = (job: Promise<unknown>, done: Done, failed: Failed) =>
  void job.then(
    (value) => done(JSON.stringify(value)),
    (error) => failed(phoneText(error instanceof Error ? error.message : String(error))),
  )

scope.carEngine = {
  /** Replaces what is loaded by this pack; answers its manifest. `now` fixes the clock (tests). */
  load(pack: Uint8Array, now: string | null, done: Done, failed: Failed) {
    answer(
      (async () => {
        loaded = null
        api = new Api(now ? { acks, now: () => new Date(now) } : { acks })
        const manifest = await loadPack(raw, pack, { precompute: PRECOMPUTE })
        loaded = manifest
        packBytes = manifest.model.mesh ? pack : null
        await replayAcks(new Con(raw), acks)
        api.use(raw, manifest.model.id)
        return manifest
      })(),
      done,
      failed,
    )
  },
  /** One request of the dashboard's API; answers `{status, body}`. */
  handle(method: string, url: string, done: Done, failed: Failed) {
    answer(api.handle(method, url), done, failed)
  },
  /** The loaded car in 3D: the owner's own model when the pack has one and `own` is asked for, else the built-in. */
  model(own: boolean, done: Done, failed: Failed) {
    answer(
      (async () => {
        if (!loaded) throw new Error('No data pack is loaded')
        const body = bodyOfModel(loaded.model.body as Parameters<typeof bodyOfModel>[0])
        const file = own && packBytes ? packMesh(packBytes) : null
        const { model, surface } = file ? ownModel(file, body) : builtInModel(body)
        host.surface(surface.positions, surface.normals, surface.indices)
        return model
      })(),
      done,
      failed,
    )
  },
  /** A screen of the native app, ready to draw (screens.ts). `reader` and `input` are JSON. */
  screen(name: string, reader: string, input: string, done: Done, failed: Failed) {
    answer(
      (async () => {
        setReader(JSON.parse(reader) as Reader)
        const given: unknown = JSON.parse(input)
        if (name === 'garage-note') return garageNote()
        // the notes of every car; only the loaded one's can be looked up in its pack
        if (name === 'notes') {
          const { notes, today } = given as { notes: Note[]; today: string }
          return notesList(raw, loaded, notes, today)
        }
        if (name === 'note-check') {
          const { note, today } = given as { note: Note; today: string }
          return checkNote(note, today)
        }
        if (!loaded) throw new Error('No data pack is loaded')
        if (name === 'overview') return overviewScreen(api, loaded, given as Period)
        if (name === 'card') return cardScreen(api, loaded)
        if (name === 'car') return carScreen(api, loaded, given as Period & { index: number | null })
        const asked = given as Period & { [name: string]: string | null | undefined }
        if (name === 'alerts') return alertsPage(api, asked as never)
        if (name === 'faults') return faultsPage(api, await rangeOf(api, asked))
        if (name === 'fault') return faultPage(api, await rangeOf(api, asked), asked as never)
        if (name === 'warnings') return warningsPage(api, await rangeOf(api, asked as never), asked as never)
        if (name === 'day') return dayPage(api, asked as never)
        if (name === 'status') return statusPage(api, await rangeOf(api, asked))
        // the remaining pages (M93)
        const logsOnly = !loaded.first_data_day
        const state = asked as Record<string, string | undefined>
        if (name === 'trends') return trendsPage(api, await rangeOf(api, asked), state)
        if (name === 'health') return healthPage(api, await rangeOf(api, asked))
        if (name === 'trips') return tripsPage(api, state, logsOnly)
        if (name === 'diagnostics') return diagnosticsPage(api, state, logsOnly || loaded.model.data_source === 'trip_logs')
        if (name === 'compare') return comparePage(api, loaded, state, (given as { others?: OtherCar[] }).others ?? [])
        if (name === 'report') return reportPage(api, loaded, await rangeOf(api, asked), state)
        if (name === 'summary') return carSummary(api, loaded)
        if (name === 'note-form') return noteForm(api, loaded)
        if (name === 'reminders') return carReminders(api, loaded)
        if (name === 'before') return beforeOf(api)
        if (name === 'imported') return importedLines(api, given as Before | null)
        throw new Error(`No screen ${name}`)
      })(),
      done,
      failed,
    )
  },
}
