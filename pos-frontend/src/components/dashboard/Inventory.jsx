import { useEffect, useState } from 'react'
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
import { PackagePlus } from 'lucide-react'
import { productDisplayName } from '../../utils/productDisplay'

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
  const [saving,, runSave] = useAsync()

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
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 12 }}>
        <RefreshButton onRefresh={() => load(true)} />
      </div>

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
            {!tableLoading && inventory.length === 0 && (
              <tr><td colSpan={colCount} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '32px 0' }}>No inventory data found</td></tr>
            )}
            {!tableLoading && inventory.map(i => {
              const low = i.quantity <= i.lowStockAlert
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
  // The warehouse stock endpoints only take admins and managers
  const canEdit = can('inventory.adjust') && (user?.role === 'ADMIN' || user?.role === 'MANAGER')

  const [warehouses, setWarehouses]     = useState([])
  const [warehouseId, setWarehouseId]   = useState('')
  const [inventory, setInventory]       = useState([])
  const [modal, setModal]               = useState(false)
  const [selected, setSelected]         = useState(null)
  const [addQty, setAddQty]             = useState('')
  const [setQty, setSetQty]             = useState('')
  const [supplier, setSupplier]         = useState('')
  const [tableLoading, setTableLoading] = useState(true)
  const [saving,, runSave] = useAsync()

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
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 12, flexWrap: 'wrap' }}>
        <select value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)} style={{ minWidth: 220 }}>
          <option value="">All warehouses</option>
          {warehouses.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}{w.branch?.name ? ` · ${w.branch.name}` : ''}
            </option>
          ))}
        </select>
        <RefreshButton onRefresh={() => load(true)} />
      </div>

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
            {!tableLoading && inventory.length === 0 && (
              <tr><td colSpan={colCount} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '32px 0' }}>No warehouse stock found</td></tr>
            )}
            {!tableLoading && inventory.map(i => {
              const low = i.quantity <= i.lowStockAlert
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
