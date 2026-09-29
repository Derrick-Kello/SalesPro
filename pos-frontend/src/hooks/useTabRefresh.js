import { createContext, useContext, useEffect, useRef } from 'react'

// Dashboard sets this to the currently active tab key
export const ActiveTabContext = createContext('overview')

/** Coming back to the app refreshes at most this often, per page. */
const FOCUS_REFRESH_MIN_MS = 30_000

/**
 * Call `onRefresh` silently whenever this tab becomes active again
 * (not on first mount — that's handled by the component's own useEffect),
 * and when the user comes back to the app while this tab is showing, so
 * figures changed elsewhere (another till, another admin) appear on their own.
 */
export function useTabRefresh(tabKey, onRefresh) {
  const activeTab = useContext(ActiveTabContext)
  const mounted = useRef(false)
  const activeRef = useRef(activeTab)
  const refreshRef = useRef(onRefresh)
  const lastRun = useRef(Date.now())
  activeRef.current = activeTab
  refreshRef.current = onRefresh

  useEffect(() => {
    // Skip the initial mount — component already loads its own data
    if (!mounted.current) {
      mounted.current = true
      return
    }
    if (activeTab === tabKey) {
      lastRun.current = Date.now()
      onRefresh()
    }
  }, [activeTab])

  useEffect(() => {
    function onReturn() {
      if (document.visibilityState !== 'visible') return
      if (activeRef.current !== tabKey) return
      if (!navigator.onLine) return
      const now = Date.now()
      if (now - lastRun.current < FOCUS_REFRESH_MIN_MS) return
      lastRun.current = now
      refreshRef.current()
    }
    document.addEventListener('visibilitychange', onReturn)
    window.addEventListener('focus', onReturn)
    return () => {
      document.removeEventListener('visibilitychange', onReturn)
      window.removeEventListener('focus', onReturn)
    }
  }, [tabKey])
}
