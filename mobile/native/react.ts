/** The shared modules hold a few React hooks next to their pure parts; the native bundle has no React (build.mjs). */
const none = () => {
  throw new Error('React is not part of the native app')
}
export const useSyncExternalStore = none
export const useEffect = none
export const useMemo = none
export const useRef = none
export const useState = none
