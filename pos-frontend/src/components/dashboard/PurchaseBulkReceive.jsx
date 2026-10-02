import { useMemo, useState } from 'react'
import { api } from '../../api/client'
import { useAsync } from '../../hooks/useAsync'
import { SaveBtn } from '../LoadingRow'
import { PackagePlus, Search, X } from 'lucide-react'
import { productDisplayName } from '../../utils/productDisplay'
import { destPayload } from '../../utils/purchaseDestination'
import { matchesSearch } from '../../utils/search'

const PICKER_LIMIT = 100

function newLine(product, defaults) {
  return {
    productId: product.id,
    quantity: '',
    supplier: defaults.supplier,
    paymentStatus: defaults.paymentStatus,
    note: defaults.note,
    error: '',
  }
}

/** Why a line can't be sent yet, or '' when it is ready. */
function lineProblem(line) {
  const qty = parseInt(line.quantity, 10)
  if (!Number.isFinite(qty) || qty <= 0) return 'Enter a quantity'
  if (!line.supplier.trim()) return 'Pick a supplier'
  return ''
}

/**
 * Receive several products into one destination in a single save. Pick the
 * products from the list, set quantity, supplier, payment status and note per
 * line (or fill them down from the defaults), then record them all at once.
 * The save is one stock receipt: if any line is rejected nothing is recorded,
 * and the table keeps every line with the reason so it can be fixed and sent
 * again.
 */
export default function PurchaseBulkReceive({
  products,
  suppliers,
  destination,
  destinationWord,
  destinationSelect,
  fmt,
  onSaved,
}) {
  const [search, setSearch] = useState('')
  const [lines, setLines] = useState([])
  const [defaults, setDefaults] = useState({ supplier: '', paymentStatus: 'unpaid', note: '' })
  const [showErrors, setShowErrors] = useState(false)
  const [result, setResult] = useState(null)
  const [saving, saveErr, runSave, setSaveErr] = useAsync()

  const productMap = useMemo(() => {
    const m = {}
    products.forEach((p) => {
      m[p.id] = p
    })
    return m
  }, [products])

  const activeProducts = useMemo(() => products.filter((p) => p.isActive !== false), [products])
  const pickedIds = useMemo(() => new Set(lines.map((l) => l.productId)), [lines])

  const matches = useMemo(() => {
    const q = search.trim()
    if (!q) return activeProducts
    return activeProducts.filter((p) =>
      String(p.id) === q ||
      (p.barcode && String(p.barcode).toLowerCase().includes(q.toLowerCase())) ||
      matchesSearch(q, productDisplayName(p), p.name, p.category)
    )
  }, [activeProducts, search])
  const shown = matches.slice(0, PICKER_LIMIT)
  const allShownPicked = shown.length > 0 && shown.every((p) => pickedIds.has(p.id))

  function toggleProduct(p) {
    setResult(null)
    setLines((prev) =>
      prev.some((l) => l.productId === p.id)
        ? prev.filter((l) => l.productId !== p.id)
        : [...prev, newLine(p, defaults)]
    )
  }

  function toggleAllShown() {
    setResult(null)
    if (allShownPicked) {
      const ids = new Set(shown.map((p) => p.id))
      setLines((prev) => prev.filter((l) => !ids.has(l.productId)))
      return
    }
    setLines((prev) => {
      const have = new Set(prev.map((l) => l.productId))
      return [...prev, ...shown.filter((p) => !have.has(p.id)).map((p) => newLine(p, defaults))]
    })
  }

  function updateLine(productId, patch) {
    setLines((prev) => prev.map((l) => (l.productId === productId ? { ...l, ...patch, error: '' } : l)))
  }

  function removeLine(productId) {
    setLines((prev) => prev.filter((l) => l.productId !== productId))
  }

  function applyDefaultsToAll() {
    setLines((prev) =>
      prev.map((l) => ({
        ...l,
        supplier: defaults.supplier || l.supplier,
        paymentStatus: defaults.paymentStatus,
        note: defaults.note,
        error: '',
      }))
    )
  }

  const totals = lines.reduce(
    (acc, l) => {
      const qty = parseInt(l.quantity, 10) || 0
      return {
        pieces: acc.pieces + qty,
        cost: acc.cost + qty * (productMap[l.productId]?.costPrice || 0),
      }
    },
    { pieces: 0, cost: 0 }
  )
  const problemCount = lines.filter((l) => lineProblem(l)).length

  async function submit() {
    setSaveErr('')
    setResult(null)
    const dest = destPayload(destination)
    if (!dest) {
      setSaveErr('Select a destination first')
      return
    }
    if (!lines.length) {
      setSaveErr('Pick at least one product')
      return
    }
    if (problemCount) {
      setShowErrors(true)
      setSaveErr(`${problemCount} line(s) need a quantity and supplier before saving`)
      return
    }

    await runSave(async () => {
      const sent = lines
      const res = await api.post('/purchase/warehouse-receipts/bulk', {
        ...dest,
        lines: sent.map((l) => ({
          productId: l.productId,
          quantity: parseInt(l.quantity, 10),
          supplier: l.supplier.trim(),
          isPaid: l.paymentStatus === 'paid',
          note: l.note.trim() ? l.note.trim() : undefined,
        })),
      })

      // The API numbers lines from 1 in the order they were sent
      const failed = new Map((res.errors || []).map((e) => [e.line, e.error || 'Failed']))
      const savedPieces = res.createdCount
        ? sent.reduce((sum, l) => sum + parseInt(l.quantity, 10), 0)
        : 0
      // The whole receipt is saved or none of it is, so a failure keeps every line
      setLines(
        res.createdCount
          ? []
          : sent.map((l, i) => ({ ...l, error: failed.get(i + 1) || '' }))
      )
      setShowErrors(false)
      setResult({
        createdCount: res.createdCount || 0,
        batchId: res.batchId,
        failedCount: failed.size,
        generalError: failed.get(0),
        pieces: savedPieces,
      })
      if (res.createdCount) await onSaved?.()
    })
  }

  return (
    <div className="card bulk-receipt" style={{ padding: 22, borderRadius: 12, marginBottom: 22 }}>
      <h3 style={{ margin: '0 0 6px', fontSize: 16, fontWeight: 700 }}>Several items</h3>
      <p style={{ color: 'var(--text-muted)', fontSize: 13, margin: '0 0 16px', lineHeight: 1.45 }}>
        Tick the products that arrived, fill in each line, then record them all as one stock
        receipt.
        Supplier, payment status and note below are used for every product you add, and you
        can still change any line.
      </p>

      <div style={{ maxWidth: 640 }}>{destinationSelect}</div>

      <div className="bulk-receipt-defaults">
        <div className="form-group">
          <label>Supplier for new lines</label>
          <select
            value={defaults.supplier}
            onChange={(e) => setDefaults((d) => ({ ...d, supplier: e.target.value }))}
          >
            <option value="">Select supplier</option>
            {suppliers.map((s) => (
              <option key={s.id} value={s.name}>
                {s.name}{s.company ? ` · ${s.company}` : ''}
              </option>
            ))}
          </select>
        </div>
        <div className="form-group">
          <label>Payment status</label>
          <select
            value={defaults.paymentStatus}
            onChange={(e) => setDefaults((d) => ({ ...d, paymentStatus: e.target.value }))}
          >
            <option value="unpaid">Unpaid</option>
            <option value="paid">Paid</option>
          </select>
        </div>
        <div className="form-group">
          <label>Note</label>
          <input
            value={defaults.note}
            onChange={(e) => setDefaults((d) => ({ ...d, note: e.target.value }))}
            placeholder="Reference, invoice #"
          />
        </div>
        <div className="form-group bulk-receipt-apply">
          <button
            type="button"
            className="btn btn-outline"
            onClick={applyDefaultsToAll}
            disabled={!lines.length}
            title="Copy supplier, payment status and note onto every line below"
          >
            Apply to all lines
          </button>
        </div>
      </div>

      <div className="bulk-receipt-picker">
        <div className="bulk-receipt-picker-head">
          <div style={{ position: 'relative', flex: 1 }}>
            <Search size={15} style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-light)', pointerEvents: 'none' }} />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search products by name, ID, barcode or category…"
              aria-label="Search products"
              autoComplete="off"
              style={{ paddingLeft: 36 }}
            />
          </div>
          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={toggleAllShown}
            disabled={!shown.length}
          >
            {allShownPicked ? 'Untick shown' : `Tick all shown (${shown.length})`}
          </button>
        </div>
        <div className="bulk-receipt-picker-list" role="listbox" aria-multiselectable="true">
          {shown.length === 0 && <div className="product-select-empty">No products match your search</div>}
          {shown.map((p) => {
            const on = pickedIds.has(p.id)
            return (
              <label key={p.id} className={`bulk-receipt-option${on ? ' is-selected' : ''}`}>
                <input type="checkbox" checked={on} onChange={() => toggleProduct(p)} />
                <span style={{ flex: 1, minWidth: 0 }}>#{p.id} · {productDisplayName(p)}</span>
                {p.category && <span className="bulk-receipt-option-meta">{p.category}</span>}
              </label>
            )
          })}
          {matches.length > PICKER_LIMIT && (
            <div className="product-select-empty">
              Showing the first {PICKER_LIMIT} of {matches.length}. Search to narrow the list.
            </div>
          )}
        </div>
      </div>

      {lines.length > 0 && (
        <div className="table-container" style={{ marginTop: 16 }}>
          <table className="data-table bulk-receipt-table">
            <thead>
              <tr>
                <th style={{ width: 40, textAlign: 'center' }}>#</th>
                <th>Product</th>
                <th style={{ width: 100 }}>Qty *</th>
                <th style={{ minWidth: 170 }}>Supplier *</th>
                <th style={{ width: 110 }}>Payment</th>
                <th style={{ minWidth: 150 }}>Note</th>
                <th style={{ textAlign: 'right' }}>Line cost</th>
                <th style={{ width: 44 }} />
              </tr>
            </thead>
            <tbody>
              {lines.map((l, idx) => {
                const p = productMap[l.productId]
                const qty = parseInt(l.quantity, 10) || 0
                const problem = showErrors ? lineProblem(l) : ''
                const message = l.error || problem
                return (
                  <tr key={l.productId} className={message ? 'has-error' : undefined}>
                    <td style={{ textAlign: 'center', color: 'var(--text-muted)' }}>{idx + 1}</td>
                    <td>
                      <div style={{ fontWeight: 600 }}>
                        {p ? productDisplayName(p) : `Product #${l.productId}`}
                      </div>
                      <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                        #{l.productId} · cost {fmt(p?.costPrice ?? 0)}
                      </div>
                      {message && <div className="bulk-receipt-line-error">{message}</div>}
                    </td>
                    <td>
                      <input
                        type="number"
                        min={1}
                        value={l.quantity}
                        onChange={(e) => updateLine(l.productId, { quantity: e.target.value })}
                        placeholder="Qty"
                        aria-label={`Quantity for ${p ? productDisplayName(p) : l.productId}`}
                        aria-invalid={problem === 'Enter a quantity' || undefined}
                      />
                    </td>
                    <td>
                      <select
                        value={l.supplier}
                        onChange={(e) => updateLine(l.productId, { supplier: e.target.value })}
                        aria-invalid={problem === 'Pick a supplier' || undefined}
                      >
                        <option value="">Select supplier</option>
                        {suppliers.map((s) => (
                          <option key={s.id} value={s.name}>{s.name}</option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <select
                        value={l.paymentStatus}
                        onChange={(e) => updateLine(l.productId, { paymentStatus: e.target.value })}
                      >
                        <option value="unpaid">Unpaid</option>
                        <option value="paid">Paid</option>
                      </select>
                    </td>
                    <td>
                      <input
                        value={l.note}
                        onChange={(e) => updateLine(l.productId, { note: e.target.value })}
                        placeholder="Optional"
                      />
                    </td>
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      {qty > 0 ? fmt(qty * (p?.costPrice || 0)) : '—'}
                    </td>
                    <td>
                      <button
                        type="button"
                        className="btn btn-sm btn-outline"
                        onClick={() => removeLine(l.productId)}
                        aria-label="Remove line"
                        title="Remove line"
                        style={{ padding: 6, display: 'inline-flex' }}
                      >
                        <X size={14} />
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
            <tfoot>
              <tr style={{ fontWeight: 700 }}>
                <td />
                <td>{lines.length} product(s)</td>
                <td>{totals.pieces}</td>
                <td colSpan={3} />
                <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>{fmt(totals.cost)}</td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
      )}

      {saveErr && (
        <div className="error-message" style={{ margin: '14px 0 0' }}>{saveErr}</div>
      )}
      {result && (
        <div
          role="status"
          style={{
            marginTop: 14,
            padding: '12px 14px',
            borderRadius: 10,
            background: result.createdCount ? 'var(--success-light, rgba(34,197,94,0.12))' : 'var(--surface2)',
            border: result.createdCount ? '1px solid rgba(34,197,94,0.35)' : '1px solid var(--border)',
            fontSize: 13,
          }}
        >
          {result.createdCount > 0 ? (
            <>
              Recorded {result.batchId ? <>stock receipt <strong>#{result.batchId}</strong> with </> : ''}
              <strong>{result.createdCount}</strong> item(s), <strong>{result.pieces}</strong> units to{' '}
              {destinationWord} stock.
            </>
          ) : (
            <>
              Nothing was saved. {result.generalError || `Fix the ${result.failedCount} line(s) marked in red and record again.`}
            </>
          )}
        </div>
      )}

      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 16, flexWrap: 'wrap' }}>
        <SaveBtn type="button" loading={saving} onClick={() => void submit()} disabled={saving || !lines.length}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <PackagePlus size={17} strokeWidth={2} />
            {lines.length ? `Record receipt (${lines.length} item${lines.length === 1 ? '' : 's'})` : 'Record receipt'}
          </span>
        </SaveBtn>
        {lines.length > 0 && (
          <button type="button" className="btn btn-outline" onClick={() => { setLines([]); setResult(null); setSaveErr('') }} disabled={saving}>
            Clear all
          </button>
        )}
      </div>
    </div>
  )
}
