/**
 * JavaScriptCore is the language only: it has no `URL` / `URLSearchParams`. The engine needs them to read
 * `/api/...?a=b` addresses, so this is the small part it uses (not a general implementation).
 */
const decode = (s: string) => decodeURIComponent(s.replaceAll('+', ' '))

export class SearchParams {
  private readonly pairs: [string, string][]

  constructor(query = '') {
    this.pairs = query
      .replace(/^\?/, '')
      .split('&')
      .filter(Boolean)
      .map((pair) => {
        const i = pair.indexOf('=')
        return i < 0 ? [decode(pair), ''] : [decode(pair.slice(0, i)), decode(pair.slice(i + 1))]
      })
  }

  get(name: string): string | null {
    return this.pairs.find(([k]) => k === name)?.[1] ?? null
  }

  getAll(name: string): string[] {
    return this.pairs.filter(([k]) => k === name).map(([, v]) => v)
  }

  has(name: string): boolean {
    return this.pairs.some(([k]) => k === name)
  }
}

export class Address {
  readonly pathname: string
  readonly search: string
  readonly searchParams: SearchParams

  constructor(url: string, base?: string) {
    const path = (url.startsWith('/') ? (base ?? '') + url : url).replace(/^https?:\/\/[^/?]*/, '').split('#')[0]
    const i = path.indexOf('?')
    this.pathname = (i < 0 ? path : path.slice(0, i)) || '/'
    this.search = i < 0 ? '' : path.slice(i)
    this.searchParams = new SearchParams(this.search)
  }
}

/** Only where they are missing (the tests run in Node, which has the real ones). */
export function installUrl(target: Record<string, unknown> = globalThis as never): void {
  target.URL ??= Address
  target.URLSearchParams ??= SearchParams
}
