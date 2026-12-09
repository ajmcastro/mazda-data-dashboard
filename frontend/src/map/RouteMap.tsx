// The map of one drive (PLAN.md M79, the Mac only). The only file that imports the map libraries: it is loaded with
// lazy() from components/RouteMapBox.tsx, and the phone's build replaces it with a stub, so neither the first chunk
// nor the phone carries MapLibre. The base map is the offline PMTiles file the Mac serves at /api/map/tiles (no
// request to another host); without one the route is drawn on a plain background. Place and street names are drawn
// when the label fonts are on the Mac too (`make map-fonts`, served at /api/map/fonts), in the app's language;
// without them the map has no names. Colours come from the page's CSS variables, in neutral tones.

import * as maplibregl from 'maplibre-gl'
import type { GeoJSONSource, MapLayerMouseEvent, Map as MapLibre, StyleSpecification } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import { layers, namedFlavor } from '@protomaps/basemaps'
import { PMTiles, Protocol } from 'pmtiles'
// MapLibre's worker, bundled by Vite as a module worker of its own (the default URL does not resolve once bundled)
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url'
import { useEffect, useRef, useState } from 'react'
import { getLang, tr } from '../i18n'
import type { ObdRoutePoint } from '../api/types'
import { BANDS, bounds, nearest } from '../route'

const TILES = '/api/map/tiles'
const FONTS = '/api/map/fonts/{fontstack}/{range}.pbf'
let protocol: Protocol | null = null

/** Whether the Mac has the label fonts (asked once per page load, for the first file of the regular font). */
let hasFonts: Promise<boolean> | null = null
function fontsAvailable(): Promise<boolean> {
  // the map library asks for the fonts itself; this one request to the Mac's own API only checks they are there
  hasFonts ??= fetch(new URL('/api/map/fonts/Noto Sans Regular/0-255.pbf', location.href).href)
    .then((r) => r.ok)
    .catch(() => false)
  return hasFonts
}

/** Whether the Mac has an offline map file (asked once per page load). */
let hasMap: Promise<boolean> | null = null
function mapAvailable(): Promise<boolean> {
  if (!protocol) {
    maplibregl.setWorkerUrl(workerUrl)
    protocol = new Protocol()
    maplibregl.addProtocol('pmtiles', protocol.tile)
  }
  hasMap ??= (async () => {
    try {
      const file = new PMTiles(new URL(TILES, location.href).href)
      await file.getHeader()
      protocol!.add(file)
      return true
    } catch {
      return false
    }
  })()
  return hasMap
}

function cssColour(el: HTMLElement, name: string): [number, number, number] {
  const probe = document.createElement('span')
  probe.style.color = `var(${name})`
  el.appendChild(probe)
  const m = getComputedStyle(probe).color.match(/\d+(\.\d+)?/g) ?? ['0', '0', '0']
  probe.remove()
  return [Number(m[0]), Number(m[1]), Number(m[2])]
}

const mix = (a: number[], b: number[], t: number) => `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * t)).join(', ')})`

/** The band colours, low to high: steel to teal to the text colour (no red or amber: they mean "check" here). */
function bandColours(el: HTMLElement): string[] {
  const steel = cssColour(el, '--steel')
  const teal = cssColour(el, '--teal')
  const text = cssColour(el, '--text')
  return Array.from({ length: BANDS }, (_, b) => {
    const t = b / (BANDS - 1)
    return t <= 0.5 ? mix(steel, teal, t * 2) : mix(teal, text, (t - 0.5) * 2)
  })
}

const isDark = () => {
  const forced = document.documentElement.dataset.theme
  return forced ? forced === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches
}

function style(withMap: boolean, withFonts: boolean, el: HTMLElement): StyleSpecification {
  const bg = mix(cssColour(el, '--panel'), cssColour(el, '--panel'), 0)
  if (!withMap) return { version: 8, sources: {}, layers: [{ id: 'background', type: 'background', paint: { 'background-color': bg } }] }
  return {
    version: 8,
    sources: {
      protomaps: { type: 'vector', url: `pmtiles://${new URL(TILES, location.href).href}`, attribution: '© OpenStreetMap' },
    },
    ...(withFonts ? { glyphs: decodeURI(new URL(FONTS, location.href).href) } : {}),
    // with the fonts, the names in the app's language (the base map falls back to the local name)
    layers: layers('protomaps', namedFlavor(isDark() ? 'dark' : 'light'), withFonts ? { lang: getLang() } : undefined),
  }
}

export interface Piece {
  from: [number, number]
  to: [number, number]
  band: number | null
}

export interface RouteMapProps {
  route: ObdRoutePoint[]
  pieces: Piece[]
  stops: ObdRoutePoint[]
  /** The moment the charts point at (seconds from the start), to mark on the route. */
  hoverT: number | null
  /** Called with the moment of the route point under the pointer (null when it leaves). */
  onHover: (t: number | null) => void
  onMapFile: (has: boolean) => void
}

export default function RouteMap({ route, pieces, stops, hoverT, onHover, onMapFile }: RouteMapProps) {
  const box = useRef<HTMLDivElement>(null)
  const map = useRef<MapLibre | null>(null)
  const [ready, setReady] = useState(false)
  const hover = useRef(onHover)
  hover.current = onHover

  useEffect(() => {
    const el = box.current
    if (!el) return
    let gone = false
    void Promise.all([mapAvailable(), fontsAvailable()]).then(([withMap, withFonts]) => {
      if (gone) return
      onMapFile(withMap)
      const colours = bandColours(el)
      const area = bounds(route)
      const m = new maplibregl.Map({
        container: el,
        style: style(withMap, withFonts, el),
        bounds: area ?? undefined,
        fitBoundsOptions: { padding: 32 },
        attributionControl: withMap ? { compact: true } : false,
        dragRotate: false,
        cooperativeGestures: true, // the plain wheel scrolls the page, as on the 3D car
      })
      m.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right')
      map.current = m
      m.on('load', () => {
        const line = cssColour(el, '--muted')
        m.addSource('route', {
          type: 'geojson',
          data: {
            type: 'FeatureCollection',
            features: pieces.map((p) => ({
              type: 'Feature',
              properties: { band: p.band ?? -1 },
              geometry: { type: 'LineString', coordinates: [p.from, p.to] },
            })),
          },
        })
        m.addLayer({
          id: 'route',
          type: 'line',
          source: 'route',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: {
            'line-width': 4,
            'line-color': ['match', ['get', 'band'], ...colours.flatMap((c, b) => [b, c]), mix(line, line, 0)] as never,
          },
        })
        const ends = route.length ? [route[0], route[route.length - 1]] : []
        m.addSource('marks', {
          type: 'geojson',
          data: {
            type: 'FeatureCollection',
            features: [
              ...ends.map((p, i) => ({ type: 'Feature' as const, properties: { kind: i === 0 ? 'start' : 'end' }, geometry: { type: 'Point' as const, coordinates: [p.lon, p.lat] } })),
              ...stops.map((p) => ({ type: 'Feature' as const, properties: { kind: 'stop' }, geometry: { type: 'Point' as const, coordinates: [p.lon, p.lat] } })),
            ],
          },
        })
        const text = mix(cssColour(el, '--text'), cssColour(el, '--text'), 0)
        const panel = mix(cssColour(el, '--panel'), cssColour(el, '--panel'), 0)
        m.addLayer({
          id: 'marks',
          type: 'circle',
          source: 'marks',
          paint: {
            'circle-radius': ['match', ['get', 'kind'], 'stop', 3.5, 6],
            'circle-color': ['match', ['get', 'kind'], 'end', panel, text],
            'circle-stroke-color': text,
            'circle-stroke-width': 2,
          },
        })
        m.addSource('hover', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } })
        m.addLayer({ id: 'hover', type: 'circle', source: 'hover', paint: { 'circle-radius': 7, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': text, 'circle-stroke-width': 3 } })
        m.on('mousemove', 'route', (e: MapLayerMouseEvent) => {
          const { lng, lat } = e.lngLat
          let best: ObdRoutePoint | null = null
          let d = Infinity
          for (const p of route) {
            const dd = (p.lon - lng) ** 2 + (p.lat - lat) ** 2
            if (dd < d) {
              d = dd
              best = p
            }
          }
          hover.current(best ? best.t_s : null)
        })
        m.on('mouseleave', 'route', () => hover.current(null))
        setReady(true)
      })
    })
    return () => {
      gone = true
      map.current?.remove()
      map.current = null
    }
    // the route and its pieces are fixed for one drive (the parent remounts the map for another colouring)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const m = map.current
    if (!m || !ready) return
    const src = m.getSource('hover') as GeoJSONSource | undefined
    const p = hoverT === null ? null : nearest(route, hoverT)
    src?.setData({ type: 'FeatureCollection', features: p ? [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [p.lon, p.lat] } }] : [] })
  }, [hoverT, ready, route])

  return <div ref={box} className="route-map" role="img" aria-label={tr('The route of the drive on a map')} />
}
