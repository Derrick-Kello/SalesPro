import { useEffect, useMemo, useState, useRef } from 'react'
import { api } from '../../api/client'
import RefreshButton from '../RefreshButton'
import { useCurrency } from '../../context/CurrencyContext'
import { useAsync } from '../../hooks/useAsync'
import { useTabRefresh } from '../../hooks/useTabRefresh'
import { SaveBtn } from '../LoadingRow'
import { PackagePlus, FileUp, ChevronDown } from 'lucide-react'
import * as XLSX from 'xlsx'
import { productDisplayName } from '../../utils/productDisplay'
import { destPayload, destValue, parseDestValue } from '../../utils/purchaseDestination'
import { matchesSearch } from '../../utils/search'
import PurchaseBulkReceive from './PurchaseBulkReceive'

function sheetRowsToBulkLines(rows) {
  const out = []
  for (const row of rows) {
    const n = {}
    Object.entries(row || {}).forEach(([k, v]) => {
      const key = String(k).trim().toLowerCase().replace(/\s+/g, '_')
      n[key] = v
    })
    const pidRaw = n.product_id ?? n.productid
    const pid = pidRaw !== undefined && pidRaw !== '' ? parseInt(String(pidRaw), 10) : NaN
    const barcode =
      n.barcode != null && String(n.barcode).trim() !== '' ? String(n.barcode).trim() : null
    const qty = parseInt(n.quantity ?? n.qty ?? n.units, 10)
    const supplier = n.supplier != null ? String(n.supplier).trim() : ''
    const note = n.note != null ? String(n.note).trim() : ''
    const paidRaw = n.is_paid ?? n.paid ?? n.payment_status ?? n.status
    const isPaid = ['1', 'true', 'yes', 'paid'].includes(String(paidRaw ?? '').trim().toLowerCase())
    if (!Number.isFinite(qty) || qty <= 0) continue
    if (!(Number.isFinite(pid) && pid > 0) && !barcode) continue
    out.push({
      productId: Number.isFinite(pid) && pid > 0 ? pid : undefined,
      barcode: barcode || undefined,
      quantity: qty,
      supplier,
      isPaid,
      note: note || undefined,
    })
  }
  return out
}

export default function PurchaseReceive() {
  const { fmt } = useCurrency()
  const csvRef = useRef(null)
  const productComboRef = useRef(null)
  const productSearchInputRef = useRef(null)

  const [warehouses, setWarehouses] = useState([])
  const [branches, setBranches] = useState([])
  const [products, setProducts] = useState([])
  const [suppliers, setSuppliers] = useState([])
  // "wh:3" / "br:2" — one dropdown covering both destinations
  const [destination, setDestination] = useState('')
  const [productId, setProductId] = useState('')
  const [productSearch, setProductSearch] = useState('')
  const [productDropdownOpen, setProductDropdownOpen] = useState(false)
  const [quantity, setQuantity] = useState('')
  const [supplier, setSupplier] = useState('')
  const [note, setNote] = useState('')
  const [paymentStatus, setPaymentStatus] = useState('unpaid')
  const [newVariantRows, setNewVariantRows] = useState([])
  const [lastSuccess, setLastSuccess] = useState(null)
  const [loading, setLoading] = useState(true)
  const [saving, saveErr, runSave, setSaveErr] = useAsync()
  const [bulkMsg, setBulkMsg] = useState(null)
  const [pendingBulkLines, setPendingBulkLines] = useState([])
  const [bulkLoading, bulkErr, runBulk, setBulkErr] = useAsync()
  const [mode, setMode] = useState('single')

  const productMap = useMemo(() => {
    const m = {}
    products.forEach((p) => {
      m[p.id] = p
    })
    return m
  }, [products])

  const selected = productMap[productId] || null
  const activeProducts = useMemo(
    () => products.filter((p) => p.isActive !== false),
    [products]
  )
  const filteredProducts = useMemo(() => {
    const q = productSearch.trim()
    if (!q) return activeProducts
    return activeProducts.filter((p) =>
      String(p.id) === q ||
      (p.barcode && String(p.barcode).toLowerCase().includes(q.toLowerCase())) ||
      matchesSearch(q, productDisplayName(p), p.name, p.category)
    )
  }, [activeProducts, productSearch])

  const productSelectOptions = useMemo(() => {
    if (!selected || filteredProducts.some((p) => p.id === selected.id)) {
      return filteredProducts
    }
    return [selected, ...filteredProducts]
  }, [filteredProducts, selected])

  function closeProductDropdown() {
    setProductDropdownOpen(false)
    setProductSearch('')
  }

  function selectProduct(p) {
    setProductId(String(p.id))
    setQuantity('')
    setNewVariantRows([])
    closeProductDropdown()
  }
  const subVariantQtyTotal = newVariantRows.reduce(
    (sum, r) => sum + (parseInt(r.quantity, 10) || 0),
    0
  )
  const isBranchDestination = parseDestValue(destination)?.branchId != null
  const destinationWord = isBranchDestination ? 'branch' : 'warehouse'
  const previewQty = newVariantRows.length ? subVariantQtyTotal : parseInt(quantity, 10) || 0
  const previewLine =
    selected && previewQty > 0 ? previewQty * (selected.costPrice || 0) : 0

  async function load(silent) {
    if (!silent) setLoading(true)
    try {
      const [wh, pr, sp, br] = await Promise.all([
        api.get('/warehouses'),
        api.get('/products'),
        api.get('/suppliers'),
        // Admins get every branch; everyone else only the branches they are assigned to
        api.get('/branches?assignedOnly=true').catch(() => []),
      ])
      setWarehouses(wh.filter((w) => w.isActive !== false))
      setProducts(pr)
      setSuppliers(Array.isArray(sp) ? sp : [])
      setBranches(Array.isArray(br) ? br.filter((b) => b.isActive !== false) : [])
    } catch {
      setWarehouses([])
      setProducts([])
      setSuppliers([])
      setBranches([])
    } finally {
      if (!silent) setLoading(false)
    }
  }

  useEffect(() => {
    load()
  }, [])
  useTabRefresh('purchase-receive', () => load(true))

  useEffect(() => {
    if (!productDropdownOpen) return
    function onDocClick(e) {
      if (productComboRef.current && !productComboRef.current.contains(e.target)) {
        closeProductDropdown()
      }
    }
    function onKeyDown(e) {
      if (e.key === 'Escape') closeProductDropdown()
    }
    document.addEventListener('mousedown', onDocClick)
    document.addEventListener('keydown', onKeyDown)
    productSearchInputRef.current?.focus()
    return () => {
      document.removeEventListener('mousedown', onDocClick)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [productDropdownOpen])

  async function submit(e) {
    e.preventDefault()
    setSaveErr('')
    setLastSuccess(null)
    if (!destination || !productId) {
      setSaveErr('Destination and product are required')
      return
    }
    const sup = supplier.trim()
    if (!sup) {
      setSaveErr('Supplier is required')
      return
    }
    await runSave(async () => {
      const dest = destPayload(destination)
      if (!dest) throw new Error('Select a destination')
      const pid = parseInt(productId, 10)
      const hasSubVariants = newVariantRows.length > 0
      const baseQty = parseInt(quantity, 10)
      if (!hasSubVariants && (!Number.isFinite(baseQty) || baseQty <= 0)) {
        throw new Error('Quantity must be a positive number')
      }
      const lines = []

      if (hasSubVariants) {
        const rows = newVariantRows
          .map((r) => ({
            label: String(r.name || '').trim(),
            qty: parseInt(r.quantity, 10),
          }))
          .filter((r) => r.label && Number.isFinite(r.qty) && r.qty > 0)

        if (!rows.length) {
          throw new Error('Enter at least one valid sub-variant row with a positive quantity')
        }

        // A single parent (e.g. Kaftan Long) gets real variants linked to it: Kaftan Long (XL).
        // A variant (e.g. Loafer (Black)) gets a sub-variant product: 31-Loafer (Black).
        // Reuse the product when that size already exists instead of creating a copy.
        const isSingleParent = selected?.parentId == null
        const baseName = selected?.name || `Product ${pid}`
        const createdNames = new Set()
        for (const row of rows) {
          const variantName = isSingleParent ? `${baseName} (${row.label})` : `${row.label}-${baseName}`
          const key = variantName.toLowerCase()
          if (createdNames.has(key)) continue
          createdNames.add(key)

          const existing = products.find((p) => (p.name || '').trim().toLowerCase() === key)
          if (existing) {
            lines.push({
              productId: existing.id,
              quantity: row.qty,
              supplier: sup,
              isPaid: paymentStatus === 'paid',
              note: note.trim() ? note.trim() : undefined,
            })
            continue
          }

          const created = await api.post('/products', {
            ...(isSingleParent ? { parentId: pid, variant: row.label } : {}),
            name: variantName,
            category: selected?.category || 'General',
            price: selected?.price ?? 0,
            costPrice: selected?.costPrice ?? 0,
            costPriceExpenses: selected?.costPriceExpenses ?? 0,
            barcode: null,
            description: selected?.description || '',
            quantity: 0,
            lowStockAlert: selected?.inventory?.lowStockAlert ?? 10,
            supplier: sup,
            branchIds: Array.isArray(selected?.branches)
              ? selected.branches.map((b) => b.id).filter(Boolean)
              : undefined,
            tags: [],
          })

          lines.push({
            productId: created.id,
            quantity: row.qty,
            supplier: sup,
            isPaid: paymentStatus === 'paid',
            note: note.trim() ? note.trim() : undefined,
          })
        }
      } else {
        lines.push({
          productId: pid,
          quantity: baseQty,
          supplier: sup,
          isPaid: paymentStatus === 'paid',
          note: note.trim() ? note.trim() : undefined,
        })
      }
      const res = await api.post('/purchase/warehouse-receipts/bulk', {
        ...dest,
        lines,
      })
      // The API answers 200 even when lines fail, so a save with nothing recorded is an error
      const reasons = (res.errors || []).map((e) => e.error).filter(Boolean)
      if (!res.createdCount) {
        throw new Error(`Nothing was recorded: ${reasons[0] || 'every line failed'}`)
      }
      const createdLines = new Set((res.success || []).map((r) => r.line))
      const qtyAdded = lines.reduce((s, l, i) => s + (createdLines.has(i + 1) ? l.quantity : 0), 0)
      setLastSuccess({
        bulk: true,
        qtyAdded,
        createdCount: res.createdCount,
        failedCount: res.failedCount,
        failedReason: reasons[0],
      })
      setQuantity('')
      setNote('')
      setPaymentStatus('unpaid')
      setNewVariantRows([])
      await load(true)
    })
  }

  function linePreviewLabel(L) {
    if (L.productId) {
      const p = productMap[L.productId]
      return p ? `#${L.productId} · ${productDisplayName(p)}` : `Product #${L.productId}`
    }
    if (L.barcode) {
      const p = products.find((x) => x.barcode === L.barcode)
      return p ? `#${p.id} · ${productDisplayName(p)} (${L.barcode})` : `Barcode ${L.barcode}`
    }
    return '—'
  }

  function handleCsvPopulate(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return

    setBulkMsg(null)
    setBulkErr('')

    void (async () => {
      try {
        const buf = await file.arrayBuffer()
        const wb = XLSX.read(buf, { type: 'array' })
        const ws = wb.Sheets[wb.SheetNames[0]]
        const rows = XLSX.utils.sheet_to_json(ws)
        const parsed = sheetRowsToBulkLines(rows)

        for (let i = 0; i < parsed.length; i++) {
          if (!parsed[i].supplier?.trim()) {
            setBulkErr(
              `Supplier required on spreadsheet row ${i + 2} (row 1 is the header).`
            )
            setPendingBulkLines([])
            return
          }
        }

        if (!parsed.length) {
          setBulkErr(
            'No valid rows — include product_id or barcode plus quantity and supplier.'
          )
          setPendingBulkLines([])
          return
        }

        setPendingBulkLines(parsed)
        setBulkErr('')
      } catch {
        setBulkErr('Could not read that file. Try a UTF-8 .csv or Excel file.')
        setPendingBulkLines([])
      }
    })()
  }

  async function submitPendingBulk() {
    setBulkMsg(null)
    setBulkErr('')
    const dest = destPayload(destination)
    if (!dest) {
      setBulkErr('Select a destination first.')
      return
    }
    if (!pendingBulkLines.length) return

    await runBulk(async () => {
      const lines = pendingBulkLines.map((L) => {
        const o = {
          quantity: L.quantity,
          supplier: L.supplier.trim(),
          isPaid: Boolean(L.isPaid),
          note: L.note || undefined,
        }
        if (L.productId) o.productId = L.productId
        else if (L.barcode) o.barcode = L.barcode
        return o
      })

      const res = await api.post('/purchase/warehouse-receipts/bulk', {
        ...dest,
        lines,
      })

      setBulkMsg(res)
      // Nothing is saved when a row is rejected, so keep the lines for another try
      if (res.createdCount) {
        setPendingBulkLines([])
        load(true)
      }
    })
  }

  /** First row → single receipt form */
  function applyFirstCsvRowToForm() {
    setSaveErr('')
    setBulkErr('')
    if (!pendingBulkLines.length) {
      setBulkErr('Load a CSV first.')
      return
    }
    const L = pendingBulkLines[0]
    if (L.productId) {
      setProductId(String(L.productId))
    } else if (L.barcode) {
      const p = products.find((x) => x.barcode === L.barcode && x.isActive !== false)
      if (p) setProductId(String(p.id))
      else setSaveErr(`No active product with barcode ${L.barcode}`)
    }
    setQuantity(String(L.quantity))
    if (suppliers.some((s) => s.name === L.supplier)) {
      setSupplier(L.supplier)
    } else {
      setSupplier('')
      setSaveErr(L.supplier ? `Supplier "${L.supplier}" is not in People > Suppliers. Select one from the list.` : 'Select a supplier from the list.')
    }
    setNote(L.note || '')
    setPaymentStatus(L.isPaid ? 'paid' : 'unpaid')
  }

  const destinationSelect = (
    <div className="form-group">
      <label>Destination *</label>
      <select
        value={destination}
        onChange={(e) => setDestination(e.target.value)}
        required
      >
        <option value="">Select destination</option>
        <optgroup label="Warehouses">
          {warehouses.map((w) => (
            <option key={`wh-${w.id}`} value={destValue('WAREHOUSE', w.id)}>
              {w.name}
              {w.branch?.name ? ` · ${w.branch.name}` : ''}
            </option>
          ))}
        </optgroup>
        {branches.length > 0 && (
          <optgroup label="Branches (direct)">
            {branches.map((b) => (
              <option key={`br-${b.id}`} value={destValue('BRANCH', b.id)}>
                {b.name}
                {b.location ? ` · ${b.location}` : ''}
              </option>
            ))}
          </optgroup>
        )}
      </select>
      {isBranchDestination && (
        <small style={{ color: 'var(--text-muted)' }}>
          Goes straight into branch stock — sellable at the register right away, with no
          transfer step.
        </small>
      )}
    </div>
  )

  return (
    <div>
      <div className="section-header">
        <div className="section-title"><h2>Purchase — Receive stock</h2><RefreshButton onRefresh={() => load(true)} /></div>
      </div>

      <p style={{ color: 'var(--text-muted)', fontSize: 14, maxWidth: 720, lineHeight: 1.5, marginBottom: 20 }}>
        Record stock entering a warehouse ledger. Each save creates a receipt line and updates that
        destination's quantities — <strong>supplier is required</strong> for every line.{' '}
        You can also receive a purchase <strong>straight into a branch</strong> you are assigned
        to, which adds to branch stock without a transfer.
      </p>

      {loading && <p style={{ color: 'var(--text-muted)' }}>Loading…</p>}

      {!loading && (
        <>
          <div className="report-tabs" role="tablist" style={{ marginBottom: 16 }}>
            <button type="button" role="tab" aria-selected={mode === 'single'}
              className={`tab-btn${mode === 'single' ? ' active' : ''}`} onClick={() => setMode('single')}>
              One item
            </button>
            <button type="button" role="tab" aria-selected={mode === 'bulk'}
              className={`tab-btn${mode === 'bulk' ? ' active' : ''}`} onClick={() => setMode('bulk')}>
              Several items
            </button>
          </div>

          {mode === 'bulk' && (
            <PurchaseBulkReceive
              products={products}
              suppliers={suppliers}
              destination={destination}
              destinationWord={destinationWord}
              destinationSelect={destinationSelect}
              fmt={fmt}
              onSaved={() => load(true)}
            />
          )}

          {mode === 'single' && (
          <div className="card" style={{ padding: 22, maxWidth: 640, borderRadius: 12, marginBottom: 22 }}>
            <h3 style={{ margin: '0 0 16px', fontSize: 16, fontWeight: 700 }}>Single receipt</h3>
            <p style={{ color: 'var(--text-muted)', fontSize: 13, marginBottom: 12 }}>
              <button type="button" className="btn btn-outline" style={{ marginRight: 8 }} onClick={() => csvRef.current?.click()}>
                <FileUp size={14} strokeWidth={2} style={{ marginRight: 6 }} />
                Choose CSV or Excel
              </button>
              {pendingBulkLines.length > 0 ? (
                <button type="button" className="btn btn-outline" onClick={applyFirstCsvRowToForm}>
                  Copy first row into this form
                </button>
              ) : null}
            </p>
            <form onSubmit={submit}>
              {destinationSelect}
              <div className="form-group">
                <label>Product *</label>
                <div
                  className={`product-select-combo${productDropdownOpen ? ' is-open' : ''}`}
                  ref={productComboRef}
                >
                  <button
                    type="button"
                    className="product-select-trigger"
                    aria-expanded={productDropdownOpen}
                    aria-haspopup="listbox"
                    onClick={() =>
                      productDropdownOpen ? closeProductDropdown() : setProductDropdownOpen(true)
                    }
                  >
                    <span className={!selected ? 'product-select-placeholder' : undefined}>
                      {selected
                        ? `#${selected.id} · ${productDisplayName(selected)}`
                        : 'Select product'}
                    </span>
                    <ChevronDown
                      size={16}
                      style={{
                        flexShrink: 0,
                        color: 'var(--text-muted)',
                        transform: productDropdownOpen ? 'rotate(180deg)' : undefined,
                        transition: 'transform 0.15s ease',
                      }}
                    />
                  </button>
                  {productDropdownOpen ? (
                    <div className="product-select-dropdown" role="listbox">
                      <input
                        ref={productSearchInputRef}
                        type="search"
                        value={productSearch}
                        onChange={(e) => setProductSearch(e.target.value)}
                        placeholder="Search by name, ID, or barcode…"
                        autoComplete="off"
                        aria-label="Search products"
                      />
                      <div className="product-select-options">
                        {productSelectOptions.length === 0 ? (
                          <div className="product-select-empty">No products match your search</div>
                        ) : (
                          productSelectOptions.slice(0, 100).map((p) => (
                            <button
                              key={p.id}
                              type="button"
                              role="option"
                              aria-selected={String(p.id) === String(productId)}
                              className={`product-select-option${
                                String(p.id) === String(productId) ? ' is-selected' : ''
                              }`}
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => selectProduct(p)}
                            >
                              #{p.id} · {productDisplayName(p)}
                            </button>
                          ))
                        )}
                      </div>
                    </div>
                  ) : null}
                </div>
              </div>
              <div className="form-group">
                <label>
                  Add sub-variants for this purchase{' '}
                  <span style={{ fontWeight: 400, fontSize: 12, color: 'var(--text-muted)' }}>
                    {selected?.parentId == null
                      ? `(adds variants like ${selected?.name || 'Product'} (31))`
                      : `(creates new products like 31-${selected?.name || 'Product'})`}
                  </span>
                </label>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {newVariantRows.map((row, idx) => (
                    <div key={idx} style={{ display: 'grid', gridTemplateColumns: '1fr 120px auto', gap: 8 }}>
                      <input
                        value={row.name}
                        onChange={(e) =>
                          setNewVariantRows((prev) =>
                            prev.map((r, i) => (i === idx ? { ...r, name: e.target.value } : r))
                          )}
                        placeholder="Sub-variant label (e.g. 31)"
                      />
                      <input
                        type="number"
                        min={0}
                        value={row.quantity}
                        onChange={(e) =>
                          setNewVariantRows((prev) =>
                            prev.map((r, i) => (i === idx ? { ...r, quantity: e.target.value } : r))
                          )}
                        placeholder="Qty"
                      />
                      <button
                        type="button"
                        className="btn btn-outline"
                        onClick={() =>
                          setNewVariantRows((prev) => prev.filter((_, i) => i !== idx))
                        }
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                </div>
                <button
                  type="button"
                  className="btn btn-outline"
                  style={{ marginTop: 8 }}
                  onClick={() => setNewVariantRows((prev) => [...prev, { name: '', quantity: '' }])}
                  disabled={!productId}
                >
                  Add sub-variant row
                </button>
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label>Quantity *</label>
                  <input
                    type="number"
                    min={1}
                    value={quantity}
                    onChange={(e) => setQuantity(e.target.value)}
                    placeholder={newVariantRows.length ? 'Auto from sub-variants' : 'Units received'}
                    required={newVariantRows.length === 0}
                    disabled={newVariantRows.length > 0}
                  />
                  {newVariantRows.length > 0 && (
                    <small style={{ color: 'var(--text-muted)' }}>
                      Total from sub-variants: <strong>{subVariantQtyTotal}</strong>
                    </small>
                  )}
                </div>
                <div className="form-group">
                  <label>Supplier *</label>
                  <select
                    value={supplier}
                    onChange={(e) => setSupplier(e.target.value)}
                    required
                  >
                    <option value="">Select supplier</option>
                    {suppliers.map((s) => (
                      <option key={s.id} value={s.name}>
                        {s.name}{s.company ? ` · ${s.company}` : ''}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="form-group">
                <label>Note (optional)</label>
                <input
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Reference, invoice #"
                />
              </div>
              <div className="form-group">
                <label>Payment status</label>
                <select value={paymentStatus} onChange={(e) => setPaymentStatus(e.target.value)}>
                  <option value="unpaid">Unpaid</option>
                  <option value="paid">Paid</option>
                </select>
              </div>

              {selected && previewQty > 0 && (
                <div
                  style={{
                    marginBottom: 16,
                    padding: '12px 14px',
                    borderRadius: 10,
                    background: 'var(--surface2)',
                    fontSize: 13,
                  }}
                >
                  <span style={{ color: 'var(--text-muted)' }}>
                    Snapshot cost × qty (product cost price):{' '}
                    <strong>{fmt(selected.costPrice ?? 0)}</strong> × {previewQty} ={' '}
                    <strong style={{ color: 'var(--primary)' }}>{fmt(previewLine)}</strong>
                  </span>
                </div>
              )}

              {saveErr && (
                <div className="error-message" style={{ marginBottom: 12 }}>
                  {saveErr}
                </div>
              )}
              {lastSuccess && (
                <div
                  role="status"
                  style={{
                    marginBottom: 14,
                    padding: '12px 14px',
                    borderRadius: 10,
                    background: 'var(--success-light, rgba(34,197,94,0.12))',
                    border: '1px solid rgba(34,197,94,0.35)',
                    fontSize: 13,
                  }}
                >
                  {lastSuccess.receipt ? (
                    <>
                      Saved receipt #{lastSuccess.receipt.id} — added{' '}
                      <strong>{lastSuccess.receipt.quantity}</strong> to {destinationWord} stock
                      {lastSuccess.receipt.tag?.name ? (
                        <>
                          {' '}
                          (tag: <strong>{lastSuccess.receipt.tag.name}</strong>)
                        </>
                      ) : (
                        ''
                      )}
                      .
                    </>
                  ) : (
                    <>
                      Recorded <strong>{lastSuccess.createdCount ?? 0}</strong> variant line(s), total{' '}
                      <strong>{lastSuccess.qtyAdded ?? 0}</strong> units to {destinationWord} stock.
                      {(lastSuccess.failedCount ?? 0) > 0 ? (
                        <>
                          {' '}Skipped <strong>{lastSuccess.failedCount}</strong> line(s)
                          {lastSuccess.failedReason ? `: ${lastSuccess.failedReason}` : ''}.
                        </>
                      ) : null}
                    </>
                  )}
                </div>
              )}

              <SaveBtn loading={saving}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  <PackagePlus size={17} strokeWidth={2} /> Record receipt
                </span>
              </SaveBtn>
            </form>
          </div>
          )}

          <input
            ref={csvRef}
            type="file"
            accept=".csv,.xlsx,.xls,text/csv"
            style={{ display: 'none' }}
            onChange={handleCsvPopulate}
          />

          <div
            className="card"
            style={{
              padding: 22,
              maxWidth: 720,
              borderRadius: 12,
              border: '1px solid var(--border)',
              background:
                'linear-gradient(155deg, var(--surface, #fff) 0%, rgba(0,100,160,0.04) 100%)',
            }}
          >
            <h3 style={{ margin: '0 0 10px', fontSize: 16, fontWeight: 700 }}>From spreadsheet</h3>
            <p style={{ color: 'var(--text-muted)', fontSize: 13, marginBottom: 14, lineHeight: 1.45 }}>
              Upload a <strong>.csv</strong> or Excel file to load lines here (nothing is saved until you confirm).{' '}
              Each row needs <strong>quantity</strong>, <strong>supplier</strong>, and either <strong>product_id</strong> or{' '}
              <strong>barcode</strong>. Optional column: <strong>note</strong>. Row 1 is the header. Uses the{' '}
              <strong>destination</strong> selected above.
            </p>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 16 }}>
              <button type="button" className="btn btn-primary" onClick={() => csvRef.current?.click()}>
                <FileUp size={16} strokeWidth={2} style={{ marginRight: 8 }} />
                Choose CSV or Excel
              </button>
              {pendingBulkLines.length > 0 ? (
                <>
                  <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>
                    {pendingBulkLines.length} line(s) loaded
                  </span>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={bulkLoading || !destination}
                    onClick={() => void submitPendingBulk()}
                  >
                    Record all to {destinationWord}
                  </button>
                </>
              ) : null}
              {bulkErr && (
                <span className="error-message" style={{ display: 'inline-block' }}>
                  {bulkErr}
                </span>
              )}
              {bulkLoading && (
                <span style={{ color: 'var(--text-muted)', fontSize: 13 }}>Saving…</span>
              )}
            </div>
            {pendingBulkLines.length > 0 && (
              <div className="table-container" style={{ marginBottom: bulkMsg ? 14 : 0, maxHeight: 280, overflow: 'auto' }}>
                <table className="data-table" style={{ fontSize: 13 }}>
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>Product</th>
                      <th>Qty</th>
                      <th>Supplier</th>
                      <th>Status</th>
                      <th>Note</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pendingBulkLines.map((L, idx) => (
                      <tr key={idx}>
                        <td>{idx + 1}</td>
                        <td>{linePreviewLabel(L)}</td>
                        <td>{L.quantity}</td>
                        <td>{L.supplier}</td>
                        <td>{L.isPaid ? 'Paid' : 'Unpaid'}</td>
                        <td>{L.note || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {bulkMsg && (
              <div
                style={{
                  marginTop: 8,
                  padding: '12px 14px',
                  borderRadius: 10,
                  background: 'var(--surface2)',
                  fontSize: 13,
                  lineHeight: 1.5,
                }}
              >
                {bulkMsg.createdCount > 0 ? (
                  <>
                    Recorded {bulkMsg.batchId ? <>stock receipt <strong>#{bulkMsg.batchId}</strong> with </> : ''}
                    <strong>{bulkMsg.createdCount}</strong> line(s).
                  </>
                ) : (
                  <>Nothing was saved. Fix these rows in the file and upload it again.</>
                )}
                {bulkMsg.errors?.length > 0 && (
                  <ul style={{ margin: '10px 0 0', paddingLeft: 18 }}>
                    {bulkMsg.errors.slice(0, 8).map((e) => (
                      <li key={e.line}>
                        {e.line ? `Row ${e.line}: ` : ''}{e.error}
                      </li>
                    ))}
                    {bulkMsg.errors.length > 8 ? <li>…</li> : null}
                  </ul>
                )}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}
