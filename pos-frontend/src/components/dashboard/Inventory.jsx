import { useEffect, useMemo, useState } from 'react'
import { api } from '../../api/client'
import RefreshButton from '../RefreshButton'
import { useAuth } from '../../context/AuthContext'
import { useBranch } from '../../context/BranchContext'
import { usePermissions } from '../../context/PermissionContext'
import { useAlert } from '../../context/AlertContext'
import Modal from '../Modal'
import { LoadingRow, SaveBtn } from '../LoadingRow'
import { useAsync } from '../../hooks/useAsync'
import { useTabRefresh } from '../../hooks/useTabRefresh'
import { PackagePlus, Search, FileDown, FileText } from 'lucide-react'
import { productDisplayName } from '../../utils/productDisplay'
import { matchesSearch } from '../../utils/search'
import { downloadReportCsv, downloadReportPdf } from '../../utils/reportExport'

const isLow = (i) => i.quantity <= i.lowStockAlert

// Same list as the backend's authorize() middleware
const BUILT_IN_ROLES = ['ADMIN', 'BRANCH_MANAGER', 'MANAGER', 'CASHIER']

function filterInventory(rows, search, locationOf) {
  const q = search.trim()
  if (!q) return rows
  return rows.filter((i) =>
    matchesSearch(
      q,
      productDisplayName(i.product),
      i.product?.name,
      i.product?.category,
      i.product?.barcode,
      i.supplier,
      locationOf(i),
      isLow(i) ? 'low stock' : 'in stock',
    ),
  )
}

/**
 * Turn the rows currently on screen (after search) into the shared report
 * model, so the file matches the table the user is looking at.
 */
function inventoryModel({ title, filename, rows, locationLabel, locationOf, meta }) {
  const columns = ['#', 'Product', 'Category', ...(locationLabel ? [locationLabel] : []), 'Stock', 'Alert level', 'Supplier', 'Status']
  const align = ['center', null, null, ...(locationLabel ? [null] : []), 'right', 'right', null, null]
  const totalPieces = rows.reduce((sum, i) => sum + (Number(i.quantity) || 0), 0)
  const lowCount = rows.filter(isLow).length

  return {
    title,
    filename,
    meta,
    sections: [
      {
        kind: 'stats',
        title: 'Summary',
        items: [
          { label: 'Stock lines', value: rows.length },
          { label: 'Pieces on hand', value: totalPieces },
          { label: 'Low stock lines', value: lowCount },
        ],
      },
      {
        kind: 'table',
        title: 'Stock lines',
        columns,
        align,
        rows: rows.map((i, idx) => [
          idx + 1,
          productDisplayName(i.product),
          i.product?.category || '',
          ...(locationLabel ? [locationOf(i) || ''] : []),
          Number(i.quantity) || 0,
          Number(i.lowStockAlert) || 0,
          i.supplier || '',
          isLow(i) ? 'Low Stock' : 'In Stock',
        ]),
        footer: rows.length
          ? ['', 'Total', '', ...(locationLabel ? [''] : []), totalPieces, '', '', `${lowCount} low`]
          : undefined,
      },
    ],
  }
}

function InventoryToolbar({ search, onSearch, placeholder, canExport, onExport, children }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
      {children}
      <div className="search-bar" style={{ flex: '1 1 260px', marginBottom: 0 }}>
        <div style={{ position: 'relative', flex: 1 }}>
          <Search size={15} style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-light)', pointerEvents: 'none' }} />
          <input
            value={search}
            onChange={(e) => onSearch(e.target.value)}
            placeholder={placeholder}
            style={{ paddingLeft: 36, width: '100%' }}
          />
        </div>
      </div>
      <div style={{ display: 'flex', gap: 8, marginLeft: 'auto' }}>
        <button
          type="button"
          className="btn btn-outline"
          style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
          disabled={!canExport}
          title={canExport ? 'Download this list as CSV' : 'Nothing to export'}
          onClick={() => onExport('csv')}
        >
          <FileDown size={16} strokeWidth={2} /> CSV
        </button>
        <button
          type="button"
          className="btn btn-outline"
          style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
          disabled={!canExport}
          title={canExport ? 'Download this list as PDF' : 'Nothing to export'}
          onClick={() => onExport('pdf')}
        >
          <FileText size={16} strokeWidth={2} /> PDF
        </button>
      </div>
    </div>
  )
}

function exportMeta({ scope, search, user }) {
  const meta = [scope, `Stock as of: ${new Date().toLocaleString()}`]
  if (search.trim()) meta.push(`Search: "${search.trim()}"`)
  meta.push(`Exported by: ${user?.fullName || user?.username || '—'}`)
  return meta
}

function download(format, model) {
  if (format === 'csv') downloadReportCsv(model)
  else downloadReportPdf(model)
}

function BranchInventory() {
  const { user } = useAuth()
  const { selectedBranchId } = useBranch()
  const { can } = usePermissions()
  const { showError } = useAlert()
  const canEdit = can('inventory.adjust')
  const showBranchCol = user?.role === 'ADMIN' && !selectedBranchId

  const [inventory, setInventory]       = useState([])
  const [modal, setModal]               = useState(false)
  const [selected, setSelected]         = useState(null)
  const [addQty, setAddQty]             = useState('')
  const [setQty, setSetQty]             = useState('')
  const [supplier, setSupplier]         = useState('')
  const [tableLoading, setTableLoading] = useState(true)
  const [search, setSearch]             = useState('')
  const [branches, setBranches]         = useState([])
  const [saving,, runSave] = useAsync()

  const branchName = (i) => i.branch?.name
  const rows = useMemo(() => filterInventory(inventory, search, branchName), [inventory, search])

  useEffect(() => {
    if (user?.role !== 'ADMIN') return
    api.get('/branches').then(setBranches).catch(() => {})
  }, [user?.role])

  function handleExport(format) {
    const scope = selectedBranchId
      ? `Branch: ${branches.find((b) => b.id === selectedBranchId)?.name ?? inventory[0]?.branch?.name ?? `Branch #${selectedBranchId}`}`
      : user?.role === 'ADMIN' ? 'Branch: All branches' : `Branch: ${user?.branch?.name ?? inventory[0]?.branch?.name ?? 'My branch'}`
    download(format, inventoryModel({
      title: 'Branch Inventory',
      filename: 'branch-inventory',
      rows,
      locationLabel: showBranchCol ? 'Branch' : null,
      locationOf: branchName,
      meta: exportMeta({ scope, search, user }),
    }))
  }

  async function load(silent) {
    if (!silent) setTableLoading(true)
    try {
      const params = selectedBranchId ? `?branchId=${selectedBranchId}` : ''
      setInventory(await api.get(`/inventory${params}`))
    } catch {} finally { if (!silent) setTableLoading(false) }
  }

  useEffect(() => { load() }, [selectedBranchId])
  useTabRefresh('inventory', () => load(true))

  function openModal(item) { setSelected(item); setAddQty(''); setSetQty(''); setSupplier(''); setModal(true) }

  async function handleAdd() {
    if (!addQty || addQty <= 0) { showError('Enter a valid quantity'); return }
    const params = selectedBranchId ? `?branchId=${selectedBranchId}` : ''
    await runSave(() => api.put(`/inventory/${selected.productId}/restock${params}`, { addQuantity: parseInt(addQty), supplier }))
    setModal(false); load(true)
  }

  async function handleSet() {
    if (setQty === '') { showError('Enter a quantity'); return }
    const params = selectedBranchId ? `?branchId=${selectedBranchId}` : ''
    await runSave(() => api.put(`/inventory/${selected.productId}/adjust${params}`, { quantity: parseInt(setQty), supplier }))
    setModal(false); load(true)
  }

  const colCount = (showBranchCol ? 8 : 7) - (canEdit ? 0 : 1)

  return (
    <div>
      <InventoryToolbar
        search={search}
        onSearch={setSearch}
        placeholder={showBranchCol ? 'Search product, category, supplier, branch…' : 'Search product, category, supplier…'}
        canExport={!tableLoading && rows.length > 0}
        onExport={handleExport}
      >
        <RefreshButton onRefresh={() => load(true)} />
      </InventoryToolbar>

      <div className="table-container">
        <table className="data-table">
          <thead>
            <tr>
              <th>Product</th>
              <th>Category</th>
              {showBranchCol && <th>Branch</th>}
              <th>Stock</th>
              <th>Alert Level</th>
              <th>Supplier</th>
              <th>Status</th>
              {canEdit && <th>Actions</th>}
            </tr>
          </thead>
          <tbody>
            {tableLoading && <LoadingRow cols={colCount} />}
            {!tableLoading && rows.length === 0 && (
              <tr><td colSpan={colCount} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '32px 0' }}>{inventory.length ? 'No stock lines match this search' : 'No inventory data found'}</td></tr>
            )}
            {!tableLoading && rows.map(i => {
              const low = isLow(i)
              return (
                <tr key={`${i.branchId}-${i.productId}`}>
                  <td style={{ fontWeight: 600 }}>{productDisplayName(i.product)}</td>
                  <td><span className="badge badge-info">{i.product.category}</span></td>
                  {showBranchCol && <td style={{ color: 'var(--text-muted)' }}>{i.branch?.name || '—'}</td>}
                  <td><span style={{ fontWeight: 700, fontSize: 15 }}>{i.quantity}</span></td>
                  <td style={{ color: 'var(--text-muted)' }}>{i.lowStockAlert}</td>
                  <td style={{ color: 'var(--text-muted)' }}>{i.supplier || '—'}</td>
                  <td><span className={`badge ${low ? 'badge-warning' : 'badge-success'}`}>{low ? 'Low Stock' : 'In Stock'}</span></td>
                  {canEdit && (
                    <td>
                      <button className="btn btn-sm btn-outline" onClick={() => openModal(i)} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                        <PackagePlus size={13} strokeWidth={2} /> Adjust
                      </button>
                    </td>
                  )}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {modal && selected && (
        <Modal title="Adjust Stock" onClose={() => setModal(false)}
          footer={
            <>
              <button className="btn btn-outline" onClick={() => setModal(false)} disabled={saving}>Cancel</button>
              <SaveBtn loading={saving} onClick={handleSet} style={{ background: 'var(--warning)' }}>Set Stock</SaveBtn>
              <SaveBtn loading={saving} onClick={handleAdd}>Add Stock</SaveBtn>
            </>
          }>
          <p className="modal-subtitle">Product: <strong>{productDisplayName(selected.product)}</strong> — Current stock: <strong>{selected.quantity}</strong></p>
          <div className="form-row">
            <div className="form-group"><label>Add Stock (restock)</label><input type="number" min="1" value={addQty} onChange={e => setAddQty(e.target.value)} placeholder="Qty to add" /></div>
            <div className="form-group"><label>Set Stock (override)</label><input type="number" min="0" value={setQty} onChange={e => setSetQty(e.target.value)} placeholder="Exact qty" /></div>
          </div>
          <div className="form-group"><label>Supplier</label><input value={supplier} onChange={e => setSupplier(e.target.value)} placeholder="Supplier name" /></div>
        </Modal>
      )}
    </div>
  )
}

function WarehouseInventory() {
  const { user } = useAuth()
  const { can } = usePermissions()
  const { showError } = useAlert()
  // Mirrors the warehouse stock endpoints: of the built-in roles only admins and
  // managers get in, while custom roles (General Manager, …) go by permission alone
  const roleAllowed = !BUILT_IN_ROLES.includes(user?.role) || user?.role === 'ADMIN' || user?.role === 'MANAGER'
  const canEdit = can('inventory.adjust') && roleAllowed

  const [warehouses, setWarehouses]     = useState([])
  const [warehouseId, setWarehouseId]   = useState('')
  const [inventory, setInventory]       = useState([])
  const [modal, setModal]               = useState(false)
  const [selected, setSelected]         = useState(null)
  const [addQty, setAddQty]             = useState('')
  const [setQty, setSetQty]             = useState('')
  const [supplier, setSupplier]         = useState('')
  const [tableLoading, setTableLoading] = useState(true)
  const [search, setSearch]             = useState('')
  const [saving,, runSave] = useAsync()

  const warehouseName = (i) => i.warehouse?.name
  const rows = useMemo(() => filterInventory(inventory, search, warehouseName), [inventory, search])

  function handleExport(format) {
    const wh = warehouses.find((w) => String(w.id) === String(warehouseId))
    const scope = warehouseId
      ? `Warehouse: ${wh?.name ?? `Warehouse #${warehouseId}`}${wh?.branch?.name ? ` (${wh.branch.name})` : ''}`
      : 'Warehouse: All warehouses'
    download(format, inventoryModel({
      title: 'Warehouse Inventory',
      filename: 'warehouse-inventory',
      rows,
      locationLabel: showWarehouseCol ? 'Warehouse' : null,
      locationOf: warehouseName,
      meta: exportMeta({ scope, search, user }),
    }))
  }

  async function load(silent) {
    if (!silent) setTableLoading(true)
    try {
      const params = warehouseId ? `?warehouseId=${warehouseId}` : ''
      setInventory(await api.get(`/warehouses/inventory${params}`))
    } catch (err) {
      setInventory([])
      showError(err.message || 'Could not load warehouse inventory')
    } finally { if (!silent) setTableLoading(false) }
  }

  useEffect(() => {
    api.get('/warehouses')
      .then((wh) => setWarehouses(Array.isArray(wh) ? wh.filter((w) => w.isActive !== false) : []))
      .catch(() => setWarehouses([]))
  }, [])
  useEffect(() => { load() }, [warehouseId])
  useTabRefresh('inventory', () => load(true))

  function openModal(item) { setSelected(item); setAddQty(''); setSetQty(''); setSupplier(''); setModal(true) }

  async function handleAdd() {
    if (!addQty || addQty <= 0) { showError('Enter a valid quantity'); return }
    await runSave(() => api.put(`/warehouses/${selected.warehouseId}/inventory/restock`, {
      productId: selected.productId, addQuantity: parseInt(addQty), supplier,
    }))
    setModal(false); load(true)
  }

  async function handleSet() {
    if (setQty === '') { showError('Enter a quantity'); return }
    await runSave(() => api.put(`/warehouses/${selected.warehouseId}/inventory/set`, {
      productId: selected.productId, quantity: parseInt(setQty), supplier,
    }))
    setModal(false); load(true)
  }

  const showWarehouseCol = !warehouseId
  const colCount = (showWarehouseCol ? 8 : 7) - (canEdit ? 0 : 1)

  return (
    <div>
      <InventoryToolbar
        search={search}
        onSearch={setSearch}
        placeholder={showWarehouseCol ? 'Search product, category, supplier, warehouse…' : 'Search product, category, supplier…'}
        canExport={!tableLoading && rows.length > 0}
        onExport={handleExport}
      >
        <select value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)} style={{ minWidth: 220 }}>
          <option value="">All warehouses</option>
          {warehouses.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}{w.branch?.name ? ` · ${w.branch.name}` : ''}
            </option>
          ))}
        </select>
        <RefreshButton onRefresh={() => load(true)} />
      </InventoryToolbar>

      <div className="table-container">
        <table className="data-table">
          <thead>
            <tr>
              <th>Product</th>
              <th>Category</th>
              {showWarehouseCol && <th>Warehouse</th>}
              <th>Stock</th>
              <th>Alert Level</th>
              <th>Supplier</th>
              <th>Status</th>
              {canEdit && <th>Actions</th>}
            </tr>
          </thead>
          <tbody>
            {tableLoading && <LoadingRow cols={colCount} />}
            {!tableLoading && rows.length === 0 && (
              <tr><td colSpan={colCount} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '32px 0' }}>{inventory.length ? 'No stock lines match this search' : 'No warehouse stock found'}</td></tr>
            )}
            {!tableLoading && rows.map(i => {
              const low = isLow(i)
              return (
                <tr key={`${i.warehouseId}-${i.productId}`}>
                  <td style={{ fontWeight: 600 }}>{productDisplayName(i.product)}</td>
                  <td><span className="badge badge-info">{i.product.category}</span></td>
                  {showWarehouseCol && <td style={{ color: 'var(--text-muted)' }}>{i.warehouse?.name || '—'}</td>}
                  <td><span style={{ fontWeight: 700, fontSize: 15 }}>{i.quantity}</span></td>
                  <td style={{ color: 'var(--text-muted)' }}>{i.lowStockAlert}</td>
                  <td style={{ color: 'var(--text-muted)' }}>{i.supplier || '—'}</td>
                  <td><span className={`badge ${low ? 'badge-warning' : 'badge-success'}`}>{low ? 'Low Stock' : 'In Stock'}</span></td>
                  {canEdit && (
                    <td>
                      <button className="btn btn-sm btn-outline" onClick={() => openModal(i)} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                        <PackagePlus size={13} strokeWidth={2} /> Adjust
                      </button>
                    </td>
                  )}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {modal && selected && (
        <Modal title="Adjust Warehouse Stock" onClose={() => setModal(false)}
          footer={
            <>
              <button className="btn btn-outline" onClick={() => setModal(false)} disabled={saving}>Cancel</button>
              <SaveBtn loading={saving} onClick={handleSet} style={{ background: 'var(--warning)' }}>Set Stock</SaveBtn>
              <SaveBtn loading={saving} onClick={handleAdd}>Add Stock</SaveBtn>
            </>
          }>
          <p className="modal-subtitle">
            Product: <strong>{productDisplayName(selected.product)}</strong> in <strong>{selected.warehouse?.name}</strong> — Current stock: <strong>{selected.quantity}</strong>
          </p>
          <div className="form-row">
            <div className="form-group"><label>Add Stock (restock)</label><input type="number" min="1" value={addQty} onChange={e => setAddQty(e.target.value)} placeholder="Qty to add" /></div>
            <div className="form-group"><label>Set Stock (override)</label><input type="number" min="0" value={setQty} onChange={e => setSetQty(e.target.value)} placeholder="Exact qty" /></div>
          </div>
          <div className="form-group"><label>Supplier</label><input value={supplier} onChange={e => setSupplier(e.target.value)} placeholder="Supplier name" /></div>
        </Modal>
      )}
    </div>
  )
}

export default function Inventory() {
  const { can } = usePermissions()
  const canSeeWarehouses = can('warehouses.view')
  const [tab, setTab] = useState('branch')
  const activeTab = canSeeWarehouses ? tab : 'branch'

  return (
    <div>
      <div className="section-header"><div className="section-title"><h2>Inventory</h2></div></div>

      {canSeeWarehouses && (
        <div className="report-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={activeTab === 'branch'}
            className={`tab-btn${activeTab === 'branch' ? ' active' : ''}`} onClick={() => setTab('branch')}>
            Branch inventory
          </button>
          <button type="button" role="tab" aria-selected={activeTab === 'warehouse'}
            className={`tab-btn${activeTab === 'warehouse' ? ' active' : ''}`} onClick={() => setTab('warehouse')}>
            Warehouse inventory
          </button>
        </div>
      )}

      {activeTab === 'warehouse' ? <WarehouseInventory /> : <BranchInventory />}
    </div>
  )
}
