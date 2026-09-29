import { useEffect, useState } from 'react'
import { api } from '../../api/client'
import RefreshButton from '../RefreshButton'
import Modal from '../Modal'
import { LoadingRow, SaveBtn } from '../LoadingRow'
import { useAsync } from '../../hooks/useAsync'
import { useTabRefresh } from '../../hooks/useTabRefresh'
import { Plus, Pencil, Trash2 } from 'lucide-react'
import { useAlert } from '../../context/AlertContext'
import { useTableSelection } from '../../hooks/useTableSelection'
import { TableBulkBar, TableNumberCell, TableSelectCell, TableSelectHeader } from '../table/TableColumns'
import { fmtDate } from '../../utils/dateFormat'
import { bulkDeleteLoop } from '../../utils/bulkDelete'

export default function ExpenseCategories() {
  const { showError } = useAlert()
  const [categories, setCategories]     = useState([])
  const [modal, setModal]               = useState(false)
  const [name, setName]                 = useState('')
  const [editId, setEditId]             = useState(null)
  const [tableLoading, setTableLoading] = useState(true)
  const [saving, saveError, runSave, setSaveError] = useAsync()

  async function load(silent) {
    if (!silent) setTableLoading(true)
    try { setCategories(await api.get('/expenses/categories')) } catch {} finally { if (!silent) setTableLoading(false) }
  }

  useEffect(() => { load() }, [])
  useTabRefresh('expenses-categories', () => load(true))

  function openEdit(c) { setEditId(c.id); setName(c.name); setSaveError(''); setModal(true) }

  async function save() {
    if (!name.trim()) { setSaveError('Name is required'); return }
    await runSave(async () => {
      if (editId) await api.put(`/expenses/categories/${editId}`, { name: name.trim() })
      else await api.post('/expenses/categories', { name: name.trim() })
      setModal(false); setName(''); setEditId(null); load(true)
    })
  }

  async function remove(id) {
    if (!confirm('Delete this category? Expenses using it will be affected.')) return
    try { await api.delete(`/expenses/categories/${id}`); load(true) } catch (err) { showError(err.message) }
  }

  const { selectedIds, bulkDeleting, setBulkDeleting, toggle, toggleAll, allSelected, clear } =
    useTableSelection(categories.filter((c) => !c.isDefault))

  async function deleteSelected() {
    if (!selectedIds.length) return
    if (!confirm(`Delete ${selectedIds.length} categor(ies)?`)) return
    setBulkDeleting(true)
    try {
      for (const id of selectedIds) {
        // eslint-disable-next-line no-await-in-loop
        await api.delete(`/expenses/categories/${id}`)
      }
      clear()
      load(true)
    } catch (err) {
      showError(err.message || 'Bulk delete failed')
    } finally {
      setBulkDeleting(false)
    }
  }

  return (
    <div>
      <div className="section-header">
        <div className="section-title"><h2>Expense Categories</h2><RefreshButton onRefresh={() => load(true)} /></div>
        <button className="btn btn-primary" onClick={() => { setName(''); setEditId(null); setSaveError(''); setModal(true) }}><Plus size={15} strokeWidth={2.5} /> Add Category</button>
      </div>

      <TableBulkBar selectedCount={selectedIds.length} onDelete={deleteSelected} onClear={clear} deleting={bulkDeleting} entityLabel="category" />

      <div className="table-container">
        <table className="data-table">
          <thead>
            <tr>
              <TableSelectHeader checked={allSelected} disabled={tableLoading || !categories.length} onChange={toggleAll} />
              <th style={{ width: 44, textAlign: 'center' }}>#</th>
              <th>Category Name</th><th>Created</th><th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {tableLoading && <LoadingRow cols={5} />}
            {!tableLoading && categories.length === 0 && <tr><td colSpan={5} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '32px 0' }}>No categories yet</td></tr>}
            {!tableLoading && categories.map((c, idx) => (
              <tr key={c.id}>
                {c.isDefault
                  ? <td />
                  : <TableSelectCell checked={selectedIds.includes(c.id)} onChange={(v) => toggle(c.id, v)} />}
                <TableNumberCell index={idx} />
                <td style={{ fontWeight: 600 }}>
                  {c.name}
                  {c.isDefault && <span className="badge badge-info" style={{ marginLeft: 8, fontSize: 10.5 }} title="Built-in category; cannot be renamed or deleted">Default</span>}
                </td>
                <td style={{ color: 'var(--text-muted)', fontSize: 13 }}>{fmtDate(c.createdAt)}</td>
                <td>
                  {c.isDefault ? (
                    <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Built in</span>
                  ) : (
                    <div className="action-group">
                      <button className="icon-btn primary" title="Edit" onClick={() => openEdit(c)}><Pencil size={13} strokeWidth={2} /></button>
                      <button className="icon-btn danger" title="Delete" onClick={() => remove(c.id)}><Trash2 size={13} strokeWidth={2} /></button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {modal && (
        <Modal title={editId ? 'Edit Expense Category' : 'Add Expense Category'} onClose={() => setModal(false)}
          footer={<><button className="btn btn-outline" onClick={() => setModal(false)} disabled={saving}>Cancel</button><SaveBtn loading={saving} onClick={save} /></>}>
          <div className="form-group">
            <label>Category Name *</label>
            <input value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Utilities, Rent, Salaries" autoFocus />
          </div>
          {saveError && <div className="error-message">{saveError}</div>}
        </Modal>
      )}
    </div>
  )
}
