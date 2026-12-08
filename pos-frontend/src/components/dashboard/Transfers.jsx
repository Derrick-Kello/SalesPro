import { useEffect, useState, useMemo } from 'react'
import { api } from '../../api/client'
import RefreshButton from '../RefreshButton'
import Modal from '../Modal'
import { LoadingRow, SaveBtn } from '../LoadingRow'
import { useAsync } from '../../hooks/useAsync'
import { useTabRefresh } from '../../hooks/useTabRefresh'
import { Plus, ArrowRight, Trash2, Search, ChevronLeft, Pencil, Eye, ClipboardCheck } from 'lucide-react'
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

const STATUS_FILTERS = [
  { key: '', label: 'All statuses' },
  { key: 'pending', label: 'Awaiting confirmation' },
  { key: 'received', label: 'Received in full' },
  { key: 'missing', label: 'Items missing' },
]

function StatusBadge({ g }) {
  if (g.pending) {
    return <span className="badge badge-warning" style={{ whiteSpace: 'nowrap' }}>Awaiting confirmation</span>
  }
  const by = g.first.receivedBy?.fullName
  const title = by ? `Confirmed by ${by}${g.first.receivedAt ? ` on ${fmtDateTime(g.first.receivedAt)}` : ''}` : undefined
  if (g.missing > 0) {
    return <span className="badge badge-danger" title={title} style={{ whiteSpace: 'nowrap' }}>{g.missing} missing</span>
  }
  return <span className="badge badge-success" title={title} style={{ whiteSpace: 'nowrap' }}>{by ? 'Confirmed' : 'Received'}</span>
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
  const { showError, showSuccess } = useAlert()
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
  const [editForm, setEditForm]         = useState({ ...EMPTY, lines: [], note: '', changeDate: false, transferDate: '' })
  const [editSaving, editError, runEdit, setEditError] = useAsync()
  const [statusFilter, setStatusFilter] = useState('')
  const [receiveGroup, setReceiveGroup] = useState(null)
  const [receiveForm, setReceiveForm]   = useState({ lines: [], note: '' })
  const [receiving, receiveError, runReceive, setReceiveError] = useAsync()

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

      const result = lines.length === 1
        ? await api.post('/transfers', { ...payload, productId: lines[0].productId, quantity: lines[0].quantity })
        : await api.post('/transfers/bulk', payload)

      if (result?.status === 'PENDING') {
        showSuccess('Stock has left the source. It is added to the destination once their receiver ticks off what arrived.', 'Transfer sent')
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
    return [...map.values()].map((g) => {
      const pending = g.lines.some((t) => t.status === 'PENDING')
      return {
        ...g,
        qty: g.lines.reduce((sum, t) => sum + (t.quantity || 0), 0),
        value: g.lines.reduce((sum, t) => sum + (t.totalValue || 0), 0),
        pending,
        canReceive: pending && g.lines.every((t) => t.status !== 'PENDING' || t.canReceive),
        confirmed: g.lines.some((t) => t.receivedById),
        missing: g.lines.reduce((sum, t) => sum + (t.missingQty || 0), 0),
        missingValue: g.lines.reduce((sum, t) => sum + (t.missingQty || 0) * (t.costPrice || 0), 0),
      }
    })
  }, [transfers])

  const waitingForMe = useMemo(() => groups.filter((g) => g.canReceive), [groups])

  const visibleGroups = useMemo(() => {
    if (statusFilter === 'pending') return groups.filter((g) => g.pending)
    if (statusFilter === 'received') return groups.filter((g) => !g.pending && g.missing === 0)
    if (statusFilter === 'missing') return groups.filter((g) => g.missing > 0)
    return groups
  }, [groups, statusFilter])

  function openReceive(g) {
    setReceiveError('')
    setReceiveForm({
      lines: g.lines.map((t) => ({ id: t.id, sent: t.quantity, arrived: false, qty: '0' })),
      note: '',
    })
    setReceiveGroup(g)
  }

  function setArrived(id, arrived) {
    setReceiveForm((prev) => ({
      ...prev,
      lines: prev.lines.map((l) => (l.id === id ? { ...l, arrived, qty: arrived ? String(l.sent) : '0' } : l)),
    }))
  }

  function setReceivedQty(id, qty) {
    setReceiveForm((prev) => ({
      ...prev,
      lines: prev.lines.map((l) => (l.id === id ? { ...l, qty, arrived: (parseInt(qty, 10) || 0) > 0 } : l)),
    }))
  }

  function setAllArrived(arrived) {
    setReceiveForm((prev) => ({
      ...prev,
      lines: prev.lines.map((l) => ({ ...l, arrived, qty: arrived ? String(l.sent) : '0' })),
    }))
  }

  const receiveSummary = useMemo(() => {
    let received = 0, missing = 0, missingValue = 0
    for (const l of receiveForm.lines) {
      const got = Math.min(Math.max(parseInt(l.qty, 10) || 0, 0), l.sent)
      received += got
      missing += l.sent - got
      missingValue += (l.sent - got) * (transfers.find((t) => t.id === l.id)?.costPrice || 0)
    }
    return { received, missing, missingValue }
  }, [receiveForm.lines, transfers])

  async function saveReceive() {
    const bad = receiveForm.lines.find((l) => {
      const n = Number(l.qty)
      return !Number.isInteger(n) || n < 0 || n > l.sent
    })
    if (bad) {
      setReceiveError(`Received quantities must be whole numbers between 0 and what was sent (line sent ${bad.sent}).`)
      return
    }
    if (receiveSummary.missing > 0 &&
        !confirm(`${receiveSummary.missing} unit(s) worth ${fmt(receiveSummary.missingValue)} will be recorded as missing and will not be added to your stock. Continue?`)) {
      return
    }
    await runReceive(async () => {
      await api.post('/transfers/receive', {
        lines: receiveForm.lines.map((l) => ({ id: l.id, receivedQuantity: parseInt(l.qty, 10) })),
        note: receiveForm.note,
      })
      setReceiveGroup(null)
      load(true)
    })
  }

  const { selectedIds, bulkDeleting, setBulkDeleting, toggle, toggleAll, allSelected, clear } =
    useTableSelection(visibleGroups, (g) => g.key)
  const colCount = canDelete ? 14 : 13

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
      // where it came from and went, editable like on a new transfer
      fromType: g.first.fromWarehouseId ? 'warehouse' : 'branch',
      fromBranchId: g.first.fromBranchId ? String(g.first.fromBranchId) : '',
      fromWarehouseId: g.first.fromWarehouseId ? String(g.first.fromWarehouseId) : '',
      toType: g.first.toWarehouseId ? 'warehouse' : 'branch',
      toBranchId: g.first.toBranchId ? String(g.first.toBranchId) : '',
      toWarehouseId: g.first.toWarehouseId ? String(g.first.toWarehouseId) : '',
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
    const e = editForm
    const fromId = e.fromType === 'branch' ? e.fromBranchId : e.fromWarehouseId
    const toId = e.toType === 'branch' ? e.toBranchId : e.toWarehouseId
    if (!fromId || !toId) { setEditError('Choose where the transfer came from and where it went'); return }
    if (e.fromType === e.toType && fromId === toId) { setEditError('Source and destination must be different'); return }

    await runEdit(async () => {
      await api.patch('/transfers/bulk-edit', {
        lines: editForm.lines.map((l) => ({ id: l.id, quantity: parseInt(l.quantity, 10) })),
        note: editForm.note,
        fromBranchId:    e.fromType === 'branch' ? parseInt(e.fromBranchId, 10) : null,
        fromWarehouseId: e.fromType === 'warehouse' ? parseInt(e.fromWarehouseId, 10) : null,
        toBranchId:      e.toType === 'branch' ? parseInt(e.toBranchId, 10) : null,
        toWarehouseId:   e.toType === 'warehouse' ? parseInt(e.toWarehouseId, 10) : null,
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

      {waitingForMe.length > 0 && (
        <div
          role="status"
          style={{
            display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap',
            marginBottom: 16, padding: '12px 14px', borderRadius: 8,
            border: '1px solid var(--warning, #d97706)', background: 'rgba(217, 119, 6, 0.08)',
          }}
        >
          <ClipboardCheck size={18} strokeWidth={2} style={{ color: 'var(--warning, #d97706)', flexShrink: 0 }} />
          <div style={{ flex: 1, minWidth: 200, fontSize: 13.5 }}>
            <strong>{waitingForMe.length} transfer{waitingForMe.length > 1 ? 's' : ''} waiting for you.</strong>{' '}
            Tick off what arrived. Nothing is added to your stock until you confirm.
          </div>
          {waitingForMe.length === 1 ? (
            <button className="btn btn-sm btn-primary" onClick={() => openReceive(waitingForMe[0])}>Check items</button>
          ) : (
            <button className="btn btn-sm btn-outline" onClick={() => setStatusFilter('pending')}>Show them</button>
          )}
        </div>
      )}

      <div className="date-filters" style={{ marginBottom: 16, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {myBranches.length > 1 && !selectedBranchId && (
          <select value={filterBranch} onChange={e => setFilterBranch(e.target.value)} style={{ minWidth: 160 }} aria-label="Filter by branch">
            <option value="">All Branches</option>
            {myBranches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        )}
        <select value={statusFilter} onChange={e => setStatusFilter(e.target.value)} style={{ minWidth: 180 }} aria-label="Filter by status">
          {STATUS_FILTERS.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
        </select>
      </div>

      {canDelete && (
        <TableBulkBar selectedCount={selectedIds.length} onDelete={deleteSelected} onClear={clear} deleting={bulkDeleting} />
      )}

      <div className="table-container">
        <table className="data-table">
          <thead>
            <tr>
              {canDelete && (
                <TableSelectHeader checked={allSelected} disabled={tableLoading || !visibleGroups.length} onChange={toggleAll} />
              )}
              <th style={{ width: 44, textAlign: 'center' }}>#</th>
              <th>Date</th><th>Product</th><th>Qty</th>
              <th>Cost Price</th><th>Unit Price</th><th>Total Value</th>
              <th>From</th><th>To</th><th>Status</th><th>By</th><th>Note</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {tableLoading && <LoadingRow cols={colCount} />}
            {!tableLoading && visibleGroups.length === 0 && (
              <tr><td colSpan={colCount} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '32px 0' }}>{statusFilter ? 'No transfers with this status' : filterBranch || selectedBranchId ? 'No transfers for this branch' : 'No transfers yet'}</td></tr>
            )}
            {!tableLoading && visibleGroups.map((g, idx) => {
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
                  <td><StatusBadge g={g} /></td>
                  <td style={{ color: 'var(--text-muted)', fontSize: 13 }}>{t.transferredBy?.fullName}</td>
                  <td style={{ color: 'var(--text-muted)', fontSize: 12 }}>{t.note || '—'}</td>
                  <td>
                    <div className="action-group">
                      {g.canReceive && (
                        <button className="icon-btn primary" title="Check items that arrived" onClick={() => openReceive(g)}>
                          <ClipboardCheck size={13} strokeWidth={2} />
                        </button>
                      )}
                      {(multi || g.confirmed) && (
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
          title={detailGroup.lines.length > 1 ? `Transfer #${detailGroup.batchId}, ${detailGroup.lines.length} products` : 'Transfer details'}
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
          {detailGroup.confirmed && (
            <p className="modal-subtitle" style={{ marginTop: -4 }}>
              Confirmed by {detailGroup.first.receivedBy?.fullName || 'a former user'}
              {detailGroup.first.receivedAt ? ` on ${fmtDateTime(detailGroup.first.receivedAt)}` : ''}
              {detailGroup.first.receiveNote ? ` · ${detailGroup.first.receiveNote}` : ''}
              {detailGroup.missing > 0 ? ` · ${detailGroup.missing} unit(s) missing, worth ${fmt(detailGroup.missingValue)}` : ''}
            </p>
          )}
          <div className="table-container">
            <table className="data-table">
              <thead>
                <tr>
                  <th style={{ width: 44, textAlign: 'center' }}>#</th>
                  <th>Product</th>
                  <th style={{ textAlign: 'right' }}>{detailGroup.confirmed ? 'Sent' : 'Qty'}</th>
                  {detailGroup.confirmed && <th style={{ textAlign: 'right' }}>Received</th>}
                  {detailGroup.confirmed && <th style={{ textAlign: 'right' }}>Missing</th>}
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
                    {detailGroup.confirmed && <td style={{ textAlign: 'right' }}>{l.receivedQty}</td>}
                    {detailGroup.confirmed && (
                      <td style={{ textAlign: 'right', fontWeight: l.missingQty ? 700 : 400, color: l.missingQty ? 'var(--danger, #dc2626)' : 'var(--text-muted)' }}>
                        {l.missingQty || '—'}
                      </td>
                    )}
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
                  {detailGroup.confirmed && <td style={{ textAlign: 'right' }}>{detailGroup.qty - detailGroup.missing}</td>}
                  {detailGroup.confirmed && <td style={{ textAlign: 'right' }}>{detailGroup.missing || '—'}</td>}
                  <td colSpan={2} />
                  <td style={{ textAlign: 'right' }}>{fmt(detailGroup.value)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </Modal>
      )}

      {receiveGroup && (
        <Modal
          title="Check items that arrived"
          size="lg"
          onClose={() => !receiving && setReceiveGroup(null)}
          footer={
            <>
              <button className="btn btn-outline" onClick={() => setReceiveGroup(null)} disabled={receiving}>Cancel</button>
              <SaveBtn loading={receiving} onClick={saveReceive}>
                {receiveSummary.missing > 0 ? `Confirm with ${receiveSummary.missing} missing` : 'Confirm all received'}
              </SaveBtn>
            </>
          }
        >
          <p className="modal-subtitle">
            {locationLabel(receiveGroup.first)} → {destLabel(receiveGroup.first)} · sent {fmtDateTime(receiveGroup.first.createdAt)}
            {receiveGroup.first.transferredBy?.fullName ? ` by ${receiveGroup.first.transferredBy.fullName}` : ''}
            {receiveGroup.first.note ? ` · ${receiveGroup.first.note}` : ''}
          </p>
          <p style={{ fontSize: 12.5, color: 'var(--text-muted)', margin: '0 0 10px', lineHeight: 1.5 }}>
            Count each product and tick it if it is here. If fewer arrived than were sent, enter the number you
            counted. Only what you confirm is added to your stock; the rest is recorded as missing.
          </p>

          <div style={{ display: 'flex', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-sm btn-outline" onClick={() => setAllArrived(true)}>Tick all</button>
            <button type="button" className="btn btn-sm btn-outline" onClick={() => setAllArrived(false)}>Untick all</button>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 360, overflowY: 'auto' }}>
            {receiveForm.lines.map((l) => {
              const t = transferById[l.id]
              const name = t?.product ? productDisplayName(t.product) : `Transfer #${l.id}`
              const got = parseInt(l.qty, 10) || 0
              const short = Math.max(0, l.sent - got)
              return (
                <div
                  key={l.id}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'auto 1fr 90px 100px',
                    gap: 10,
                    alignItems: 'center',
                    padding: '10px 12px',
                    borderRadius: 8,
                    background: 'var(--bg-secondary, #f5f6fa)',
                    border: `1px solid ${l.arrived && !short ? 'var(--success, #16a34a)' : 'transparent'}`,
                  }}
                >
                  <input
                    type="checkbox"
                    checked={l.arrived}
                    onChange={(e) => setArrived(l.id, e.target.checked)}
                    aria-label={`${name} arrived`}
                    style={{ width: 18, height: 18, cursor: 'pointer' }}
                  />
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>{name}</div>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>Sent: {l.sent}</div>
                  </div>
                  <input
                    type="number"
                    min="0"
                    max={l.sent}
                    value={l.qty}
                    onChange={(e) => setReceivedQty(l.id, e.target.value)}
                    aria-label={`Received quantity for ${name}`}
                  />
                  <div style={{ fontSize: 12, fontWeight: short ? 600 : 400, color: short ? 'var(--danger, #dc2626)' : 'var(--success, #16a34a)' }}>
                    {short ? `${short} missing` : 'All here'}
                  </div>
                </div>
              )
            })}
          </div>

          <div style={{ marginTop: 12, padding: '10px 14px', background: 'var(--bg-secondary, #f5f6fa)', borderRadius: 8, fontSize: 13, display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <span>Received: <strong>{receiveSummary.received}</strong> of {receiveGroup.qty}</span>
            {receiveSummary.missing > 0 && (
              <span style={{ color: 'var(--danger, #dc2626)' }}>
                Missing: <strong>{receiveSummary.missing}</strong> worth <strong>{fmt(receiveSummary.missingValue)}</strong>
              </span>
            )}
          </div>

          <div className="form-group" style={{ marginTop: 14 }}>
            <label>Note</label>
            <input
              value={receiveForm.note}
              onChange={(e) => setReceiveForm((p) => ({ ...p, note: e.target.value }))}
              placeholder="Optional, e.g. 2 cartons damaged in transit"
            />
          </div>

          {receiveError && <div className="error-message">{receiveError}</div>}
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
            {locationLabel(editGroup.first)} → {destLabel(editGroup.first)}.{' '}
            {editGroup.confirmed
              ? 'The receiving branch has confirmed these counts, so quantities are locked. Delete the transfer and send it again to change them.'
              : editGroup.pending
                ? 'This transfer is still waiting for the receiver. Changing a quantity takes more from, or returns the difference to, the source.'
                : 'Changing a quantity moves only the difference: more takes extra stock from the source, less sends it back from the destination.'}
          </p>

          {/* Locked with the counts once the receiver confirms: the stock has been signed for there. */}
          <fieldset disabled={editSaving || editGroup.confirmed} style={{ border: 0, padding: 0, margin: '0 0 16px' }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr auto 1fr', gap: 10, alignItems: 'flex-start' }}>
              <LocationSelector
                label="From"
                type={editForm.fromType}
                onTypeChange={(v) => setEditForm((p) => ({ ...p, fromType: v }))}
                branchValue={editForm.fromBranchId}
                onBranchChange={(v) => setEditForm((p) => ({ ...p, fromBranchId: v }))}
                warehouseValue={editForm.fromWarehouseId}
                onWarehouseChange={(v) => setEditForm((p) => ({ ...p, fromWarehouseId: v }))}
                branches={branches}
                warehouses={warehouses}
              />
              <ArrowRight size={18} color="var(--text-muted)" style={{ marginTop: 44 }} />
              <LocationSelector
                label="To"
                type={editForm.toType}
                onTypeChange={(v) => setEditForm((p) => ({ ...p, toType: v }))}
                branchValue={editForm.toBranchId}
                onBranchChange={(v) => setEditForm((p) => ({ ...p, toBranchId: v }))}
                warehouseValue={editForm.toWarehouseId}
                onWarehouseChange={(v) => setEditForm((p) => ({ ...p, toWarehouseId: v }))}
                branches={branches}
                warehouses={warehouses}
                excludeBranchId={editForm.fromType === 'branch' ? editForm.fromBranchId : ''}
              />
            </div>
          </fieldset>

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
                    disabled={editGroup.confirmed}
                    onChange={(e) => updateEditLine(l.id, e.target.value)}
                    aria-label={`Quantity for ${t?.product ? productDisplayName(t.product) : l.id}`}
                  />
                  <div style={{ fontSize: 12, color: diff ? 'var(--text)' : 'var(--text-muted)', fontWeight: diff ? 600 : 400 }}>
                    {editGroup.confirmed && t?.missingQty ? `${t.missingQty} missing` : diff > 0 ? `+${diff} from source` : diff < 0 ? `${-diff} back to source` : 'No change'}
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
