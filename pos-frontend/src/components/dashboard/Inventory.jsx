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

export default function Inventory() {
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
      <div className="section-header"><div className="section-title"><h2>Inventory</h2><RefreshButton onRefresh={() => load(true)} /></div></div>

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
