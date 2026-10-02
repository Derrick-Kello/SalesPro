import { useEffect, useState } from 'react'

/** Phones get the drawer sidebar or the bottom tab bar; matches the CSS breakpoint. */
export const PHONE_QUERY = '(max-width: 768px)'

export function useMediaQuery(query) {
  const [matches, setMatches] = useState(() => window.matchMedia?.(query).matches ?? false)
  useEffect(() => {
    const mql = window.matchMedia?.(query)
    if (!mql) return
    const onChange = (e) => setMatches(e.matches)
    setMatches(mql.matches)
    mql.addEventListener('change', onChange)
    return () => mql.removeEventListener('change', onChange)
  }, [query])
  return matches
}
