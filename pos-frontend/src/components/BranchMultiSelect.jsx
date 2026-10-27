import { useEffect, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'

/**
 * Pick any number of branches; none picked means all of them. Ticks are kept
 * as a draft and applied when the list closes, so choosing three branches
 * loads the report once rather than three times.
 */
export default function BranchMultiSelect({ branches, value, onChange, allLabel = 'All branches' }) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(value)
  const ref = useRef(null)

  const sameAs = (a, b) => a.length === b.length && a.every((id) => b.includes(id))

  function close(commit = true) {
    setOpen(false)
    if (commit && !sameAs(draft, value)) onChange(draft)
  }

  useEffect(() => {
    if (!open) return
    const onDown = (e) => { if (ref.current && !ref.current.contains(e.target)) close() }
    const onKey = (e) => { if (e.key === 'Escape') close() }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  })

  function toggleOpen() {
    if (open) close()
    else { setDraft(value); setOpen(true) }
  }

  const toggle = (id) => setDraft((d) => (d.includes(id) ? d.filter((x) => x !== id) : [...d, id]))
  const names = branches.filter((b) => value.includes(b.id)).map((b) => b.name)
  const label = names.length === 0 ? allLabel
    : names.length === 1 ? names[0]
      : names.length === 2 ? names.join(', ')
        : `${names.length} branches`

  return (
    <div ref={ref} className={`product-select-combo${open ? ' is-open' : ''}`} style={{ minWidth: 160 }}>
      <button
        type="button"
        className="product-select-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        title={names.join(', ') || allLabel}
        onClick={toggleOpen}
        style={{ padding: '8px 12px' }}
      >
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 220 }}>{label}</span>
        <ChevronDown size={15} strokeWidth={2} />
      </button>
      {open && (
        <div className="product-select-dropdown" style={{ right: 'auto', minWidth: '100%', width: 'max-content', maxWidth: 'min(320px, calc(100vw - 32px))' }}>
          <div className="product-select-options" role="listbox" aria-multiselectable="true">
            <label className={`product-select-option${draft.length === 0 ? ' is-selected' : ''}`} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input type="checkbox" checked={draft.length === 0} onChange={() => setDraft([])} style={{ width: 'auto' }} />
              {allLabel}
            </label>
            {branches.map((b) => (
              <label key={b.id} className={`product-select-option${draft.includes(b.id) ? ' is-selected' : ''}`} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input type="checkbox" checked={draft.includes(b.id)} onChange={() => toggle(b.id)} style={{ width: 'auto' }} />
                {b.name}
              </label>
            ))}
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, padding: 8, borderTop: '1px solid var(--border)' }}>
            <button type="button" className="btn btn-outline btn-sm" onClick={() => close(false)}>Cancel</button>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => close()}>Apply</button>
          </div>
        </div>
      )}
    </div>
  )
}
