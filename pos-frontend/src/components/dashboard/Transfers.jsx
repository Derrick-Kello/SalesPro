import { useEffect, useState, useMemo } from 'react'
import { api } from '../../api/client'
import RefreshButton from '../RefreshButton'
import Modal from '../Modal'
import { LoadingRow, SaveBtn } from '../LoadingRow'
import { useAsync } from '../../hooks/useAsync'
import { useTabRefresh } from '../../hooks/useTabRefresh'
import { Plus, ArrowRight, Trash2, Search, ChevronLeft, Pencil, Eye } from 'lucide-react'
import { usePermissions } from '../../context/PermissionContext'
import { useBranch } from '../../context/BranchContext'
import { useCurrency } from '../../context/CurrencyContext'
import { useAlert } from '../../context/AlertContext'
import { fmtDateTime, toDatetimeLocalValue } from '../../utils/dateFormat'
import { productDisplayName } from '../../utils/productDisplay'
import { useTableSelection } from '../../hooks/useTableSelection'
import { TableBulkBar, TableNumberCell, TableSelectCell, TableSelectHeader } from '../table/TableColumns'
import { bulkDeleteLoop } from '../../utils/bulkDelete'
import { matchesSearch } from '../../utils/search'

const EMPTY = {
  fromType: 'branch',
  fromBranchId: '',
  fromWarehouseId: '',
  toType: 'branch',
  toBranchId: '',
  toWarehouseId: '',
  note: '',
  backdate: false,
  transferDate: '',
  lines: [],
}

function LocationSelector({ label, type, onTypeChange, branchValue, onBranchChange, warehouseValue, onWarehouseChange, branches, warehouses, excludeBranchId }) {
  return (
    <div className="form-group" style={{ marginBottom: 0 }}>
      <label>{label} *</label>
      <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
        <button
          type="button"
          className={`filter-btn${type === 'branch' ? ' active' : ''}`}
          style={{ padding: '4px 12px', fontSize: 12 }}
          onClick={() => onTypeChange('branch')}
        >Branch</button>
        <button
          type="button"
          className={`filter-btn${type === 'warehouse' ? ' active' : ''}`}
          style={{ padding: '4px 12px', fontSize: 12 }}
          onClick={() => onTypeChange('warehouse')}
        >Warehouse</button>
      </div>
      {type === 'branch' ? (
        <select value={branchValue} onChange={e => onBranchChange(e.target.value)}>
          <option value="">Select branch</option>
          {branches.filter(b => b.isActive && String(b.id) !== excludeBranchId).map(b =>
            <option key={b.id} value={b.id}>{b.name}</option>
          )}
        </select>
      ) : (
        <select value={warehouseValue} onChange={e => onWarehouseChange(e.target.value)}>
          <option value="">Select warehouse</option>
          {warehouses.filter(w => w.isActive).map(w =>
            <option key={w.id} value={w.id}>{w.name}{w.branch ? ` (${w.branch.name})` : ''}</option>
          )}
        </select>
      )}
    </div>
  )
}

export default function Transfers() {
  const { can } = usePermissions()
  const { fmt } = useCurrency()
  const { showError } = useAlert()
  const canDelete = can('transfers.delete')
  const canEdit = can('transfers.edit')
  const canBackdate = can('transfers.backdate')
  const { selectedBranchId } = useBranch()
  const [transfers, setTransfers]       = useState([])
  const [branches, setBranches]         = useState([])
  const [myBranches, setMyBranches]     = useState([])
  const [filterBranch, setFilterBranch] = useState('')
  const [warehouses, setWarehouses]     = useState([])
  const [products, setProducts]         = useState([])
  const [modal, setModal]               = useState(false)
  const [form, setForm]                 = useState(EMPTY)
  const [transferStep, setTransferStep]   = useState('select')
  const [pickerIds, setPickerIds]       = useState([])
  const [productSearch, setProductSearch] = useState('')
  const [tableLoading, setTableLoading] = useState(true)
  const [saving, saveError, runSave, setSaveError] = useAsync()
  const [detailGroup, setDetailGroup]   = useState(null)
  const [editGroup, setEditGroup]       = useState(null)
  const [editForm, setEditForm]         = useState({ lines: [], note: '', changeDate: false, transferDate: '' })
  const [editSaving, editError, runEdit, setEditError] = useAsync()

  const productMap = useMemo(() => {
    const m = {}
    products.forEach(p => { m[p.id] = p })
    return m
  }, [products])

  const activeProducts = useMemo(
    () => products.filter(p => p.isActive !== false),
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

  const allFilteredSelected = useMemo(
    () =>
      filteredProducts.length > 0 &&
      filteredProducts.every((p) => pickerIds.includes(String(p.id))),
    [filteredProducts, pickerIds]
  )

  const previewTotalValue = useMemo(() => {
    return form.lines.reduce((sum, line) => {
      const qty = parseInt(line.quantity, 10) || 0
      const product = productMap[line.productId]
      if (!product || qty <= 0) return sum
      return sum + (product.costPrice || 0) * qty
    }, 0)
  }, [form.lines, productMap])

  const validLineCount = useMemo(() => {
    return form.lines.filter((line) => {
      const qty = parseInt(line.quantity, 10)
      return line.productId && Number.isFinite(qty) && qty > 0
    }).length
  }, [form.lines])

  async function load(silent) {
    if (!silent) setTableLoading(true)
    try {
      const branchId = filterBranch || selectedBranchId
      // Only the transfer list is required; a lookup the user cannot read must not blank the table.
      const [tr, br, wh, pr] = await Promise.all([
        api.get(`/transfers${branchId ? `?branchId=${branchId}` : ''}`),
        api.get('/branches').catch(() => []),
        api.get('/warehouses').catch(() => []),
        api.get('/products').catch(() => []),
      ])
      setTransfers(tr); setBranches(br); setWarehouses(wh); setProducts(pr)
    } catch (err) {
      console.error('Transfers load error:', err)
    } finally { if (!silent) setTableLoading(false) }
  }

  useEffect(() => { setFilterBranch('') }, [selectedBranchId])
  useEffect(() => { load() }, [selectedBranchId, filterBranch])
  useEffect(() => {
    // Admins get every branch; everyone else the branches they are assigned to
    api.get('/branches?assignedOnly=true')
      .then((br) => setMyBranches(Array.isArray(br) ? br.filter((b) => b.isActive !== false) : []))
      .catch(() => setMyBranches([]))
  }, [])
  useTabRefresh('transfers', () => load(true))

  function openModal() {
    setForm(EMPTY)
    setTransferStep('select')
    setPickerIds([])
    setProductSearch('')
    setSaveError('')
    setModal(true)
  }

  function closeModal() {
    setModal(false)
    setTransferStep('select')
    setPickerIds([])
    setProductSearch('')
  }

  function f(key, val) { setForm(prev => ({ ...prev, [key]: val })) }

  function togglePickerProduct(id) {
    const sid = String(id)
    setPickerIds((prev) =>
      prev.includes(sid) ? prev.filter((x) => x !== sid) : [...prev, sid]
    )
  }

  function toggleSelectAllFiltered() {
    const filteredSet = new Set(filteredProducts.map((p) => String(p.id)))
    if (allFilteredSelected) {
      setPickerIds((prev) => prev.filter((id) => !filteredSet.has(id)))
    } else {
      setPickerIds((prev) => [...new Set([...prev, ...filteredSet])])
    }
  }

  function selectAllProducts() {
    setPickerIds(activeProducts.map((p) => String(p.id)))
  }

  function clearProductSelection() {
    setPickerIds([])
  }

  function confirmProductSelection() {
    if (!pickerIds.length) {
      setSaveError('Select at least one product')
      return
    }
    setSaveError('')
    const existingQty = Object.fromEntries(
      form.lines.map((line) => [String(line.productId), line.quantity])
    )
    const lines = pickerIds.map((id) => ({
      productId: id,
      quantity: existingQty[id] ?? '',
    }))
    setForm((prev) => ({ ...prev, lines }))
    setTransferStep('quantities')
  }

  function backToSelection() {
    setPickerIds(form.lines.map((line) => String(line.productId)))
    setSaveError('')
    setTransferStep('select')
  }

  function updateLine(idx, field, value) {
    setForm(prev => ({
      ...prev,
      lines: prev.lines.map((line, i) => (i === idx ? { ...line, [field]: value } : line)),
    }))
  }

  function removeLine(idx) {
    setForm((prev) => {
      const nextLines = prev.lines.filter((_, i) => i !== idx)
      setPickerIds(nextLines.map((line) => String(line.productId)))
      return { ...prev, lines: nextLines }
    })
  }

  async function save() {
    const fromId = form.fromType === 'branch' ? form.fromBranchId : form.fromWarehouseId
    const toId   = form.toType   === 'branch' ? form.toBranchId   : form.toWarehouseId

    const lines = form.lines
      .map((line) => ({
        productId: parseInt(line.productId, 10),
        quantity: parseInt(line.quantity, 10),
      }))
      .filter((line) => Number.isFinite(line.productId) && line.productId > 0 && Number.isFinite(line.quantity) && line.quantity > 0)

    if (!lines.length || !fromId || !toId) {
      setSaveError('Enter a quantity for at least one product, and choose source and destination'); return
    }
    if (form.fromType === 'branch' && form.toType === 'branch' && form.fromBranchId === form.toBranchId) {
      setSaveError('Source and destination branches must be different'); return
    }
    if (form.fromType === 'warehouse' && form.toType === 'warehouse' && form.fromWarehouseId === form.toWarehouseId) {
      setSaveError('Choose two different warehouses'); return
    }

    const backdated = canBackdate && form.backdate
    if (backdated && !form.transferDate) {
      setSaveError('Choose the date the transfer happened'); return
    }
    if (backdated && new Date(form.transferDate) > new Date()) {
      setSaveError('The transfer date cannot be in the future'); return
    }

    await runSave(async () => {
      const payload = {
        fromBranchId:    form.fromType === 'branch' ? parseInt(form.fromBranchId) : null,
        fromWarehouseId: form.fromType === 'warehouse' ? parseInt(form.fromWarehouseId) : null,
        toBranchId:      form.toType === 'branch' ? parseInt(form.toBranchId) : null,
        toWarehouseId:   form.toType === 'warehouse' ? parseInt(form.toWarehouseId) : null,
        note:            form.note || null,
        lines,
        ...(backdated ? { transferDate: new Date(form.transferDate).toISOString() } : {}),
      }

      if (lines.length === 1) {
        await api.post('/transfers', { ...payload, productId: lines[0].productId, quantity: lines[0].quantity })
      } else {
        await api.post('/transfers/bulk', payload)
      }

      closeModal()
      setForm(EMPTY)
      load(true)
    })
  }

  async function deleteGroup(g) {
    const what = g.lines.length > 1 ? `transfer #${g.batchId} (${g.lines.length} products)` : 'this transfer record'
    if (!confirm(`Delete ${what}? Inventory changes will be reversed.`)) return
    try { await bulkDeleteLoop(api, '/transfers', g.lines.map((t) => t.id)); load(true) } catch (err) { showError(err.message) }
  }

  function locationLabel(t) {
    return t.fromWarehouse?.name
      ? `${t.fromWarehouse.name} (WH)`
      : t.fromBranch?.name || '—'
  }
  function destLabel(t) {
    return t.toWarehouse?.name
      ? `${t.toWarehouse.name} (WH)`
      : t.toBranch?.name || '—'
  }

  // Products moved in one save share a batch and show as a single transfer.
  const groups = useMemo(() => {
    const map = new Map()
    for (const t of transfers) {
      const key = t.batchId ? `b${t.batchId}` : `t${t.id}`
      if (!map.has(key)) map.set(key, { key, batchId: t.batchId || null, first: t, lines: [] })
      map.get(key).lines.push(t)
    }
    return [...map.values()].map((g) => ({
      ...g,
      qty: g.lines.reduce((sum, t) => sum + (t.quantity || 0), 0),
      value: g.lines.reduce((sum, t) => sum + (t.totalValue || 0), 0),
    }))
  }, [transfers])

  const { selectedIds, bulkDeleting, setBulkDeleting, toggle, toggleAll, allSelected, clear } =
    useTableSelection(groups, (g) => g.key)
  const colCount = canDelete ? 13 : 12

  async function deleteSelected() {
    if (!selectedIds.length) return
    const chosen = groups.filter((g) => selectedIds.includes(g.key))
    const ids = chosen.flatMap((g) => g.lines.map((t) => t.id))
    if (!confirm(`Delete ${chosen.length} transfer(s) (${ids.length} product line(s))? Inventory will be reversed.`)) return
    setBulkDeleting(true)
    try {
      await bulkDeleteLoop(api, '/transfers', ids)
      clear()
      load(true)
    } catch (err) {
      showError(err.message || 'Bulk delete failed')
    } finally {
      setBulkDeleting(false)
    }
  }

  function openEdit(g) {
    setEditError('')
    setEditForm({
      lines: g.lines.map((t) => ({ id: t.id, quantity: String(t.quantity), original: t.quantity })),
      note: g.first.note || '',
      changeDate: false,
      transferDate: toDatetimeLocalValue(new Date(g.first.createdAt)),
    })
    setEditGroup(g)
  }

  function updateEditLine(id, quantity) {
    setEditForm((prev) => ({
      ...prev,
      lines: prev.lines.map((l) => (l.id === id ? { ...l, quantity } : l)),
    }))
  }

  async function saveEdit() {
    const bad = editForm.lines.find((l) => !(parseInt(l.quantity, 10) > 0))
    if (bad) { setEditError('Every product needs a quantity of at least 1. Delete the transfer to undo it completely.'); return }
    const dated = canBackdate && editForm.changeDate
    if (dated && !editForm.transferDate) { setEditError('Choose the date the transfer happened'); return }
    if (dated && new Date(editForm.transferDate) > new Date()) { setEditError('The transfer date cannot be in the future'); return }

    await runEdit(async () => {
      await api.patch('/transfers/bulk-edit', {
        lines: editForm.lines.map((l) => ({ id: l.id, quantity: parseInt(l.quantity, 10) })),
        note: editForm.note,
        ...(dated ? { transferDate: new Date(editForm.transferDate).toISOString() } : {}),
      })
      setEditGroup(null)
      load(true)
    })
  }

  const transferById = useMemo(() => Object.fromEntries(transfers.map((t) => [t.id, t])), [transfers])

  return (
    <div>
      <div className="section-header">
        <div className="section-title"><h2>Stock Transfers</h2><RefreshButton onRefresh={() => load(true)} /></div>
        <button className="btn btn-primary" onClick={openModal}>
          <Plus size={15} strokeWidth={2.5} /> New Transfer
        </button>
      </div>

      {myBranches.length > 1 && !selectedBranchId && (
        <div className="date-filters" style={{ marginBottom: 16, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <select value={filterBranch} onChange={e => setFilterBranch(e.target.value)} style={{ minWidth: 160 }} aria-label="Filter by branch">
            <option value="">All Branches</option>
            {myBranches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </div>
      )}

      {canDelete && (
        <TableBulkBar selectedCount={selectedIds.length} onDelete={deleteSelected} onClear={clear} deleting={bulkDeleting} />
      )}

      <div className="table-container">
        <table className="data-table">
          <thead>
            <tr>
              {canDelete && (
                <TableSelectHeader checked={allSelected} disabled={tableLoading || !groups.length} onChange={toggleAll} />
              )}
              <th style={{ width: 44, textAlign: 'center' }}>#</th>
              <th>Date</th><th>Product</th><th>Qty</th>
              <th>Cost Price</th><th>Unit Price</th><th>Total Value</th>
              <th>From</th><th>To</th><th>By</th><th>Note</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {tableLoading && <LoadingRow cols={colCount} />}
            {!tableLoading && groups.length === 0 && (
              <tr><td colSpan={colCount} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '32px 0' }}>{filterBranch || selectedBranchId ? 'No transfers for this branch' : 'No transfers yet'}</td></tr>
            )}
            {!tableLoading && groups.map((g, idx) => {
              const t = g.first
              const multi = g.lines.length > 1
              return (
                <tr key={g.key}>
                  {canDelete && (
                    <TableSelectCell checked={selectedIds.includes(g.key)} onChange={(c) => toggle(g.key, c)} />
                  )}
                  <TableNumberCell index={idx} />
                  <td style={{ fontSize: 13, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{fmtDateTime(t.createdAt)}</td>
                  <td style={{ fontWeight: 600 }}>
                    {multi ? (
                      <>
                        Transfer #{g.batchId}
                        <div style={{ fontWeight: 400, fontSize: 12, color: 'var(--text-muted)' }}>
                          {g.lines.length} products: {g.lines.slice(0, 2).map((l) => (l.product ? productDisplayName(l.product) : '—')).join(', ')}
                          {g.lines.length > 2 ? ` +${g.lines.length - 2}` : ''}
                        </div>
                      </>
                    ) : (t.product ? productDisplayName(t.product) : '—')}
                  </td>
                  <td style={{ fontWeight: 700 }}>{g.qty}</td>
                  <td style={{ fontSize: 13 }}>{multi ? '—' : fmt(t.costPrice || 0)}</td>
                  <td style={{ fontSize: 13 }}>{multi ? '—' : fmt(t.unitPrice || 0)}</td>
                  <td style={{ fontWeight: 600, color: 'var(--primary)' }}>{fmt(g.value)}</td>
                  <td><span className="badge badge-warning">{locationLabel(t)}</span></td>
                  <td><span className="badge badge-success">{destLabel(t)}</span></td>
                  <td style={{ color: 'var(--text-muted)', fontSize: 13 }}>{t.transferredBy?.fullName}</td>
                  <td style={{ color: 'var(--text-muted)', fontSize: 12 }}>{t.note || '—'}</td>
                  <td>
                    <div className="action-group">
                      {multi && (
                        <button className="icon-btn" title="View products" onClick={() => setDetailGroup(g)}>
                          <Eye size={13} strokeWidth={2} />
                        </button>
                      )}
                      {canEdit && (
                        <button className="icon-btn primary" title="Edit transfer" onClick={() => openEdit(g)}>
                          <Pencil size={13} strokeWidth={2} />
                        </button>
                      )}
                      {canDelete && (
                        <button className="icon-btn danger" title="Delete transfer" onClick={() => deleteGroup(g)}>
                          <Trash2 size={13} strokeWidth={2} />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {detailGroup && (
        <Modal
          title={`Transfer #${detailGroup.batchId} — ${detailGroup.lines.length} products`}
          size="lg"
          onClose={() => setDetailGroup(null)}
          footer={
            <>
              {canEdit && (
                <button className="btn btn-outline" onClick={() => { const g = detailGroup; setDetailGroup(null); openEdit(g) }}>
                  <Pencil size={14} strokeWidth={2} style={{ marginRight: 6, verticalAlign: -2 }} /> Edit
                </button>
              )}
              <button className="btn btn-primary" onClick={() => setDetailGroup(null)}>Close</button>
            </>
          }
        >
          <p className="modal-subtitle">
            {locationLabel(detailGroup.first)} → {destLabel(detailGroup.first)} · {fmtDateTime(detailGroup.first.createdAt)}
            {detailGroup.first.transferredBy?.fullName ? ` · by ${detailGroup.first.transferredBy.fullName}` : ''}
            {detailGroup.first.note ? ` · ${detailGroup.first.note}` : ''}
          </p>
          <div className="table-container">
            <table className="data-table">
              <thead>
                <tr>
                  <th style={{ width: 44, textAlign: 'center' }}>#</th>
                  <th>Product</th>
                  <th style={{ textAlign: 'right' }}>Qty</th>
                  <th style={{ textAlign: 'right' }}>Cost Price</th>
                  <th style={{ textAlign: 'right' }}>Unit Price</th>
                  <th style={{ textAlign: 'right' }}>Total Value</th>
                </tr>
              </thead>
              <tbody>
                {detailGroup.lines.map((l, i) => (
                  <tr key={l.id}>
                    <TableNumberCell index={i} />
                    <td style={{ fontWeight: 600 }}>{l.product ? productDisplayName(l.product) : '—'}</td>
                    <td style={{ textAlign: 'right', fontWeight: 700 }}>{l.quantity}</td>
                    <td style={{ textAlign: 'right' }}>{fmt(l.costPrice || 0)}</td>
                    <td style={{ textAlign: 'right' }}>{fmt(l.unitPrice || 0)}</td>
                    <td style={{ textAlign: 'right', fontWeight: 600 }}>{fmt(l.totalValue || 0)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr style={{ fontWeight: 700 }}>
                  <td />
                  <td>Total</td>
                  <td style={{ textAlign: 'right' }}>{detailGroup.qty}</td>
                  <td colSpan={2} />
                  <td style={{ textAlign: 'right' }}>{fmt(detailGroup.value)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </Modal>
      )}

      {editGroup && (
        <Modal
          title={editGroup.lines.length > 1 ? `Edit Transfer #${editGroup.batchId}` : 'Edit Transfer'}
          size="lg"
          onClose={() => !editSaving && setEditGroup(null)}
          footer={
            <>
              <button className="btn btn-outline" onClick={() => setEditGroup(null)} disabled={editSaving}>Cancel</button>
              <SaveBtn loading={editSaving} onClick={saveEdit}>Save changes</SaveBtn>
            </>
          }
        >
          <p className="modal-subtitle">
            {locationLabel(editGroup.first)} → {destLabel(editGroup.first)}. Changing a quantity moves only the
            difference: more takes extra stock from the source, less sends it back from the destination.
          </p>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 360, overflowY: 'auto' }}>
            {editForm.lines.map((l) => {
              const t = transferById[l.id]
              const qty = parseInt(l.quantity, 10) || 0
              const diff = qty - l.original
              return (
                <div
                  key={l.id}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr 100px 120px',
                    gap: 8,
                    alignItems: 'center',
                    padding: '10px 12px',
                    background: 'var(--bg-secondary, #f5f6fa)',
                    borderRadius: 8,
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>{t?.product ? productDisplayName(t.product) : `Transfer #${l.id}`}</div>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>Recorded: {l.original}</div>
                  </div>
                  <input
                    type="number"
                    min="1"
                    value={l.quantity}
                    onChange={(e) => updateEditLine(l.id, e.target.value)}
                    aria-label={`Quantity for ${t?.product ? productDisplayName(t.product) : l.id}`}
                  />
                  <div style={{ fontSize: 12, color: diff ? 'var(--text)' : 'var(--text-muted)', fontWeight: diff ? 600 : 400 }}>
                    {diff > 0 ? `+${diff} from source` : diff < 0 ? `${-diff} back to source` : 'No change'}
                  </div>
                </div>
              )
            })}
          </div>

          <div className="form-group" style={{ marginTop: 14 }}>
            <label>Note</label>
            <input value={editForm.note} onChange={(e) => setEditForm((p) => ({ ...p, note: e.target.value }))} placeholder="Optional reason for transfer" />
          </div>

          {canBackdate && (
            <div className="form-group">
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontWeight: 600 }}>
                <input
                  type="checkbox"
                  checked={editForm.changeDate}
                  onChange={(e) => setEditForm((p) => ({ ...p, changeDate: e.target.checked }))}
                  style={{ width: 'auto' }}
                />
                Change the transfer date
              </label>
              {editForm.changeDate && (
                <input
                  type="datetime-local"
                  value={editForm.transferDate}
                  onChange={(e) => setEditForm((p) => ({ ...p, transferDate: e.target.value }))}
                  max={toDatetimeLocalValue(new Date())}
                  style={{ marginTop: 8 }}
                />
              )}
            </div>
          )}

          {editError && <div className="error-message">{editError}</div>}
        </Modal>
      )}

      {modal && (
        <Modal
          title={transferStep === 'select' ? 'New Transfer — Select Products' : 'New Transfer — Enter Quantities'}
          size="lg"
          onClose={closeModal}
          footer={
            transferStep === 'select' ? (
              <>
                <button className="btn btn-outline" onClick={closeModal}>Cancel</button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={!pickerIds.length}
                  onClick={confirmProductSelection}
                >
                  Continue ({pickerIds.length} selected)
                </button>
              </>
            ) : (
              <>
                <button type="button" className="btn btn-outline" onClick={backToSelection} disabled={saving}>
                  <ChevronLeft size={14} style={{ marginRight: 4, verticalAlign: -2 }} />
                  Change products
                </button>
                <button className="btn btn-outline" onClick={closeModal} disabled={saving}>Cancel</button>
                <SaveBtn loading={saving} onClick={save}>
                  {validLineCount > 1 ? `Transfer ${validLineCount} products` : 'Transfer Stock'}
                </SaveBtn>
              </>
            )
          }
        >

          <div style={{ display: 'grid', gridTemplateColumns: '1fr auto 1fr', gap: 10, alignItems: 'flex-start', marginBottom: 16 }}>
            <LocationSelector
              label="From"
              type={form.fromType}
              onTypeChange={v => f('fromType', v)}
              branchValue={form.fromBranchId}
              onBranchChange={v => f('fromBranchId', v)}
              warehouseValue={form.fromWarehouseId}
              onWarehouseChange={v => f('fromWarehouseId', v)}
              branches={branches}
              warehouses={warehouses}
            />
            <ArrowRight size={18} color="var(--text-muted)" style={{ marginTop: 44 }} />
            <LocationSelector
              label="To"
              type={form.toType}
              onTypeChange={v => f('toType', v)}
              branchValue={form.toBranchId}
              onBranchChange={v => f('toBranchId', v)}
              warehouseValue={form.toWarehouseId}
              onWarehouseChange={v => f('toWarehouseId', v)}
              branches={branches}
              warehouses={warehouses}
              excludeBranchId={form.fromType === 'branch' ? form.fromBranchId : ''}
            />
          </div>

          {transferStep === 'select' && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                <label style={{ fontWeight: 600, fontSize: 13 }}>Select products to transfer</label>
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  {pickerIds.length} of {activeProducts.length} selected
                </span>
              </div>

              <div style={{ display: 'flex', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
                <button type="button" className="btn btn-sm btn-outline" onClick={selectAllProducts}>
                  Select all products
                </button>
                <button type="button" className="btn btn-sm btn-outline" onClick={clearProductSelection}>
                  Clear selection
                </button>
              </div>

              <div style={{ position: 'relative', marginBottom: 10 }}>
                <Search
                  size={15}
                  style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }}
                />
                <input
                  type="search"
                  value={productSearch}
                  onChange={(e) => setProductSearch(e.target.value)}
                  placeholder="Search by name, ID, or barcode…"
                  style={{ paddingLeft: 34, width: '100%' }}
                />
              </div>

              <div
                style={{
                  maxHeight: 320,
                  overflowY: 'auto',
                  border: '1px solid var(--border)',
                  borderRadius: 8,
                }}
              >
                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    padding: '10px 12px',
                    borderBottom: '1px solid var(--border)',
                    background: 'var(--bg-secondary, #f5f6fa)',
                    cursor: 'pointer',
                    fontWeight: 600,
                    fontSize: 13,
                    position: 'sticky',
                    top: 0,
                    zIndex: 1,
                  }}
                >
                  <input
                    type="checkbox"
                    checked={allFilteredSelected}
                    onChange={toggleSelectAllFiltered}
                    disabled={!filteredProducts.length}
                    style={{ width: 15, height: 15, cursor: 'pointer' }}
                  />
                  Select all {productSearch.trim() ? 'matching' : 'shown'} ({filteredProducts.length})
                </label>

                {!filteredProducts.length && (
                  <div style={{ padding: '24px 12px', textAlign: 'center', color: 'var(--text-muted)', fontSize: 13 }}>
                    No products match your search.
                  </div>
                )}

                {filteredProducts.map((p) => {
                  const sid = String(p.id)
                  const checked = pickerIds.includes(sid)
                  return (
                    <label
                      key={p.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 10,
                        padding: '9px 12px',
                        borderBottom: '1px solid var(--border)',
                        cursor: 'pointer',
                        fontSize: 13,
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => togglePickerProduct(p.id)}
                        style={{ width: 15, height: 15, cursor: 'pointer', flexShrink: 0 }}
                      />
                      <span style={{ flex: 1, fontWeight: checked ? 600 : 400 }}>
                        {productDisplayName(p)}
                      </span>
                      <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>
                        Cost {fmt(p.costPrice || 0)}
                      </span>
                    </label>
                  )
                })}
              </div>
            </>
          )}

          {transferStep === 'quantities' && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                <label style={{ fontWeight: 600, fontSize: 13 }}>
                  Enter quantity for each product ({form.lines.length})
                </label>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 360, overflowY: 'auto' }}>
                {form.lines.map((line, idx) => {
                  const product = productMap[line.productId]
                  const qty = parseInt(line.quantity, 10) || 0
                  const lineValue = product && qty > 0 ? (product.costPrice || 0) * qty : 0
                  return (
                    <div
                      key={line.productId}
                      style={{
                        display: 'grid',
                        gridTemplateColumns: '1fr 100px 110px 36px',
                        gap: 8,
                        alignItems: 'center',
                        padding: '10px 12px',
                        background: 'var(--bg-secondary, #f5f6fa)',
                        borderRadius: 8,
                      }}
                    >
                      <div>
                        <div style={{ fontWeight: 600, fontSize: 13 }}>
                          {product ? productDisplayName(product) : `Product #${line.productId}`}
                        </div>
                        {product && (
                          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                            Cost {fmt(product.costPrice || 0)} · Sell {fmt(product.price || 0)}
                          </div>
                        )}
                      </div>
                      <input
                        type="number"
                        min="1"
                        value={line.quantity}
                        onChange={e => updateLine(idx, 'quantity', e.target.value)}
                        placeholder="Qty"
                        aria-label={`Quantity for ${product ? productDisplayName(product) : line.productId}`}
                      />
                      <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                        {lineValue > 0 ? (
                          <span style={{ color: 'var(--primary)', fontWeight: 600 }}>{fmt(lineValue)}</span>
                        ) : (
                          '—'
                        )}
                      </div>
                      <button
                        type="button"
                        className="icon-btn danger"
                        title="Remove product"
                        onClick={() => removeLine(idx)}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  )
                })}
              </div>

              {previewTotalValue > 0 && (
                <div style={{ marginTop: 12, padding: '10px 14px', background: 'var(--bg-secondary, #f5f6fa)', borderRadius: 8, fontSize: 13, textAlign: 'right' }}>
                  <span style={{ color: 'var(--text-muted)' }}>Total transfer value: </span>
                  <strong style={{ color: 'var(--primary)' }}>{fmt(previewTotalValue)}</strong>
                  {validLineCount > 0 && (
                    <span style={{ color: 'var(--text-muted)', fontSize: 11 }}> ({validLineCount} with quantity)</span>
                  )}
                </div>
              )}

              <div className="form-group" style={{ marginTop: 14 }}>
                <label>Note</label>
                <input value={form.note} onChange={e => f('note', e.target.value)} placeholder="Optional reason for transfer" />
              </div>

              {canBackdate && (
                <div className="form-group">
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontWeight: 600 }}>
                    <input
                      type="checkbox"
                      checked={form.backdate}
                      onChange={e => f('backdate', e.target.checked)}
                      style={{ width: 'auto' }}
                    />
                    This transfer happened in the past
                  </label>
                  {form.backdate && (
                    <>
                      <input
                        type="datetime-local"
                        value={form.transferDate}
                        onChange={e => f('transferDate', e.target.value)}
                        max={toDatetimeLocalValue(new Date())}
                        style={{ marginTop: 8 }}
                      />
                      <p style={{ fontSize: 12.5, color: 'var(--text-muted)', marginTop: 6, lineHeight: 1.5 }}>
                        Stock moves now. Reports and history show the transfer on this date.
                      </p>
                    </>
                  )}
                </div>
              )}
            </>
          )}

          {saveError && <div className="error-message">{saveError}</div>}
        </Modal>
      )}
    </div>
  )
}
