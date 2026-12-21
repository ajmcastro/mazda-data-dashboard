/**
 * The pieces the native app's pages are drawn from (PLAN.md M89): a page is a list of sections, a section a list of
 * blocks. The web's panels are told in these, with the web's own wording, and one Swift renderer draws them all
 * (`ios/MazdaDash/Views/Sections.swift`; its types are in `Model/Screens.swift`: change both together).
 *
 * A block can change what the page shows: a row, a choice, a switch or a page turn sets one value of the page's state
 * (`set`), and the native app asks for the page again with it. A link opens another page.
 */
import type { Tone } from './screens'

/** A colour of a chart series. Red and amber are the colours of faults and warnings, as on the web. */
export type Ink = 'soul' | 'caution' | 'calm' | 'steel' | 'violet' | 'sand' | 'mint' | 'muted'

/** Another page; `arg` is what it is about (a day, a code). Pages the native app does not have yet are not linked. */
export interface Link {
  page: 'alerts' | 'faults' | 'warnings' | 'day' | 'car' | 'trends' | 'compare' | 'trips' | 'diagnostics' | 'report' | 'health'
  arg?: string
}

/** One value of the page's state, to set. */
export interface Set {
  name: string
  value: string
}

export interface Row {
  id: string
  title: string
  value?: string | null
  /** lines under the title */
  lines?: string[]
  badge?: { tone: Tone; text: string } | null
  /** marks the row */
  tone?: Tone | null
  mono?: boolean
  selected?: boolean
  link?: Link | null
  set?: Set | null
}

export interface Series {
  name: string
  ink: Ink
  /** `t`: milliseconds (time) or `label` (a category), and the value */
  points: { t?: number; label?: string; v: number | null }[]
}

export interface ChartBlock {
  type: 'chart'
  kind: 'line' | 'bar' | 'step' | 'dots'
  /** x is time, a day (whole days), a category, or a plain number (`t`; `xUnit` names it) */
  x: 'time' | 'day' | 'category' | 'number'
  xUnit?: string
  unit: string
  stacked?: boolean
  fromZero?: boolean
  series: Series[]
  /** tapping a day opens it */
  daysOpen?: boolean
}

/** A stat tile, as the web's `Stat`. */
export interface Figure {
  label: string
  value: string
  unit?: string | null
  sub?: string | null
  tone?: Tone | null
}

/** A Trends card: the newest month, its change against the one before, and the months as small bars. */
export interface MetricBlock {
  type: 'metric'
  label: string
  /** the newest month's figure, or null: no data */
  value: string | null
  unit: string
  sub: string | null
  change: { text: string; tone: Tone } | null
  bars: { label: string; v: number | null; last: boolean; partial: boolean }[]
}

export type Block =
  | { type: 'text'; text: string; muted?: boolean; tone?: Tone | null }
  | { type: 'rows'; rows: Row[] }
  | ChartBlock
  | { type: 'chips'; chips: { text: string; ink?: Ink | null; set?: Set | null }[] }
  | { type: 'choice'; name: string; label: string; options: { id: string; label: string }[]; selected: string }
  /** sets `whenOn` (default "") or `whenOff` (default "true") */
  | { type: 'toggle'; name: string; label: string; on: boolean; whenOn?: string; whenOff?: string }
  | { type: 'pager'; text: string; name: string; previous: string | null; next: string | null }
  | { type: 'figures'; figures: Figure[] }
  | MetricBlock

export interface Section {
  id: string
  title: string | null
  hint?: string | null
  blocks: Block[]
  /** small print at the end */
  notes?: string[]
}

export const text = (t: string | null | undefined, more: { muted?: boolean; tone?: Tone } = {}): Block[] => (t ? [{ type: 'text', text: t, ...more }] : [])
export const notes = (...lines: (string | null | undefined | false)[]): string[] => lines.filter((l): l is string => !!l)

/** The severity a code or an alert has, as a badge. */
export const SEVERITY_TONE: Record<string, Tone> = { critical: 'bad', warning: 'warn', info: 'info' }

/** The colours of several series, in turn (the web's palette of the warnings chart, without its red for the first). */
export const INKS: Ink[] = ['steel', 'caution', 'calm', 'violet', 'sand', 'mint', 'muted']
