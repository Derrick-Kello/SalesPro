import { Fragment, useEffect, useState } from 'react'
import { api } from '../../api/client'
import RefreshButton from '../RefreshButton'
import { useCurrency } from '../../context/CurrencyContext'
import Modal from '../Modal'
import { LoadingRow, SaveBtn } from '../LoadingRow'
import { usePermissions } from '../../context/PermissionContext'
import { useAlert } from '../../context/AlertContext'
import { useAsync } from '../../hooks/useAsync'
import { useTabRefresh } from '../../hooks/useTabRefresh'
import { Plus, Pencil, History, Search, Trash2 } from 'lucide-react'
import { fmtDate } from '../../utils/dateFormat'
import { useTableSelection } from '../../hooks/useTableSelection'
import { TableBulkBar, TableNumberCell, TableSelectCell, TableSelectHeader } from '../table/TableColumns'
import { bulkDeleteLoop } from '../../utils/bulkDelete'
import { matchesSearch } from '../../utils/search'
import { useBranch } from '../../context/BranchContext'
import { useAuth } from '../../context/AuthContext'
import CustomerFields, { EMPTY_CUSTOMER, customerFormError, customerPayload, useCustomerBranches } from '../CustomerFields'

export default function Customers() {
  const { fmt } = useCurrency()
  const { can } = usePermissions()
  const { showError, showSuccess } = useAlert()
  const [customers, setCustomers]       = useState([])
  const [search, setSearch]             = useState('')
  const [modal, setModal]               = useState(false)
  const [historyModal, setHistoryModal] = useState(false)
  const [form, setForm]                 = useState(EMPTY_CUSTOMER)
  const [editId, setEditId]             = useState(null)
  const [history, setHistory]           = useState(null)
  const [tableLoading, setTableLoading] = useState(true)
  const [saving, saveError, runSave, setSaveError] = useAsync()
  const [histLoading,, runHist] = useAsync()
  const branchCtx = useBranch()
  const selectedBranchId = branchCtx?.selectedBranchId ?? null
  const { user } = useAuth()
  // Admins looking at every branch see the list split into one section per branch.
  const groupByBranch = user?.role === 'ADMIN' && !selectedBranchId
  const { branches, defaultId: defaultBranchId } = useCustomerBranches(branchCtx?.selectedBranchId)
  const canView = can('customers.view')
  const canCreate = can('customers.create')
  const canEdit = can('customers.edit')

  async function load(silent) {
    if (!canView) return
    if (!silent) setTableLoading(true)
    const params = selectedBranchId ? `?branchId=${selectedBranchId}` : ''
    try { setCustomers(await api.get(`/customers${params}`)) } catch {} finally { if (!silent) setTableLoading(false) }
  }

  useEffect(() => { load() }, [canView, selectedBranchId])
  useTabRefresh('customers', () => load(true))

  function openAdd() { setForm({ ...EMPTY_CUSTOMER, branchId: defaultBranchId }); setEditId(null); setSaveError(''); setModal(true) }
  function openEdit(c) {
    setForm({ name: c.name, phone: c.phone || '', branchId: c.branchId ? String(c.branchId) : defaultBranchId, address: c.address || '' })
    setEditId(c.id); setSaveError(''); setModal(true)
  }

  async function deleteCustomer(id) {
    if (!confirm('Delete this customer? This cannot be undone.')) return
    try { await api.delete(`/customers/${id}`); load(true) } catch (err) { showError(err.message) }
  }

  async function viewHistory(id) {
    const data = await runHist(() => api.get(`/customers/${id}`))
    setHistory(data); setHistoryModal(true)
  }

  async function save() {
    const missing = customerFormError(form)
    if (missing) { setSaveError(missing); return }
    await runSave(async () => {
      const payload = customerPayload(form)
      if (editId) await api.put(`/customers/${editId}`, payload)
      else await api.post('/customers', payload)
      setModal(false)
      if (!editId && !canView) showSuccess(`${payload.name || 'Customer'} added`)
      load(true)
    })
  }

  const matching = customers.filter(c => matchesSearch(search, c.name, c.phone, c.email, c.branch?.name))

  // One group per branch, alphabetical, with customers that have no branch last.
  const groups = []
  if (groupByBranch) {
    const byKey = new Map()
    for (const c of matching) {
      const key = c.branchId ?? 'none'
      if (!byKey.has(key)) byKey.set(key, { key, name: c.branch?.name?.trim() || 'No branch', rows: [] })
      byKey.get(key).rows.push(c)
    }
    groups.push(...[...byKey.values()].sort((a, b) =>
      (a.key === 'none') - (b.key === 'none') || a.name.localeCompare(b.name)))
  } else {
    groups.push({ key: 'all', name: null, rows: matching })
  }
  const filtered = groups.flatMap(g => g.rows)

  const {
    selectedIds,
    bulkDeleting,
    setBulkDeleting,
    toggle,
    toggleAll,
    allSelected,
    clear,
  } = useTableSelection(filtered)

  async function deleteSelectedCustomers() {
    if (!selectedIds.length) return
    if (!confirm(`Delete ${selectedIds.length} customer(s)? This cannot be undone.`)) return
    setBulkDeleting(true)
    try {
      await bulkDeleteLoop(api, '/customers', selectedIds)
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
        <div className="section-title"><h2>Customers</h2><RefreshButton onRefresh={() => load(true)} /></div>
        {canCreate && (
          <button className="btn btn-primary" onClick={openAdd}><Plus size={15} strokeWidth={2.5} /> Add Customer</button>
        )}
      </div>

      {!canView && (
        <p style={{ color: 'var(--text-muted)', fontSize: 14, maxWidth: 560, lineHeight: 1.5 }}>
          You can add new customers here and from the register. Seeing the customer list needs the
          View Customers permission.
        </p>
      )}

      {canView && (<>

      <div className="search-bar">
        <div style={{ position: 'relative', flex: 1 }}>
          <Search size={15} style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-light)', pointerEvents: 'none' }} />
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search by name, phone or branch…" style={{ paddingLeft: 36 }} />
        </div>
      </div>

      {can('customers.delete') && (
        <TableBulkBar
          selectedCount={selectedIds.length}
          onDelete={deleteSelectedCustomers}
          onClear={clear}
          deleting={bulkDeleting}
        />
      )}

      <div className="table-container">
        <table className="data-table">
          <thead>
            <tr>
              {can('customers.delete') && (
                <TableSelectHeader
                  checked={allSelected}
                  disabled={tableLoading || filtered.length === 0}
                  onChange={toggleAll}
                />
              )}
              <th style={{ width: 44, textAlign: 'center' }}>#</th>
              <th>Name</th><th>Phone</th><th>Branch</th><th>Loyalty Points</th><th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {tableLoading && <LoadingRow cols={can('customers.delete') ? 7 : 6} />}
            {!tableLoading && filtered.length === 0 && <tr><td colSpan={can('customers.delete') ? 7 : 6} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '32px 0' }}>No customers found</td></tr>}
            {!tableLoading && groups.map(g => (
              <Fragment key={g.key}>
              {g.name && (
                <tr>
                  <td colSpan={can('customers.delete') ? 7 : 6} style={{ background: 'var(--surface2)', fontWeight: 700, fontSize: 13 }}>
                    {g.name} <span style={{ color: 'var(--text-muted)', fontWeight: 500 }}>· {g.rows.length.toLocaleString()} customer{g.rows.length === 1 ? '' : 's'}</span>
                  </td>
                </tr>
              )}
              {g.rows.map((c, idx) => (
              <tr key={c.id}>
                {can('customers.delete') && (
                  <TableSelectCell
                    checked={selectedIds.includes(c.id)}
                    onChange={(checked) => toggle(c.id, checked)}
                  />
                )}
                <TableNumberCell index={idx} />
                <td style={{ fontWeight: 600 }}>{c.name}</td>
                <td style={{ color: 'var(--text-muted)' }}>{c.phone || '—'}</td>
                <td style={{ color: 'var(--text-muted)' }}>{c.branch?.name || '—'}</td>
                <td><span className="badge badge-info">{c.loyaltyPoints} pts</span></td>
                <td>
                  <div className="action-group">
                    {canEdit && (
                      <button className="icon-btn primary" title="Edit" onClick={() => openEdit(c)}><Pencil size={13} strokeWidth={2} /></button>
                    )}
                    <button className="icon-btn" title="Purchase history" disabled={histLoading} onClick={() => viewHistory(c.id)}><History size={13} strokeWidth={2} /></button>
                    {can('customers.delete') && (
                      <button className="icon-btn danger" title="Delete customer" onClick={() => deleteCustomer(c.id)}><Trash2 size={13} strokeWidth={2} /></button>
                    )}
                  </div>
                </td>
              </tr>
              ))}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      </>)}

      {modal && (
        <Modal title={editId ? 'Edit Customer' : 'Add Customer'} onClose={() => setModal(false)}
          footer={<><button className="btn btn-outline" onClick={() => setModal(false)} disabled={saving}>Cancel</button><SaveBtn loading={saving} onClick={save}>Save Customer</SaveBtn></>}>
          <CustomerFields form={form} setForm={setForm} branches={branches} />
          {saveError && <div className="error-message">{saveError}</div>}
        </Modal>
      )}

      {historyModal && history && (
        <Modal title={`${history.name} — Purchase History`} onClose={() => setHistoryModal(false)}
          footer={<button className="btn btn-outline" onClick={() => setHistoryModal(false)}>Close</button>}>
          <div style={{ display: 'flex', gap: 20, marginBottom: 16 }}>
            <div style={{ background: 'var(--primary-light)', border: '1px solid var(--blue-mid)', borderRadius: 10, padding: '12px 20px', textAlign: 'center' }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--primary)', textTransform: 'uppercase', letterSpacing: '0.6px' }}>Loyalty Points</div>
              <div style={{ fontSize: 26, fontWeight: 800, color: 'var(--text)', marginTop: 4 }}>{history.loyaltyPoints}</div>
            </div>
            <div style={{ background: 'var(--success-light)', border: '1px solid #A7F3D0', borderRadius: 10, padding: '12px 20px', textAlign: 'center' }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--success)', textTransform: 'uppercase', letterSpacing: '0.6px' }}>Total Purchases</div>
              <div style={{ fontSize: 26, fontWeight: 800, color: 'var(--text)', marginTop: 4 }}>{history.sales?.length || 0}</div>
            </div>
          </div>
          <table className="report-table">
            <thead><tr><th style={{ width: 44, textAlign: 'center' }}>#</th><th>Sale #</th><th>Date</th><th>Total</th><th>Payment</th></tr></thead>
            <tbody>
              {history.sales?.length
                ? history.sales.map((s, idx) => (
                    <tr key={s.id}>
                      <TableNumberCell index={idx} />
                      <td style={{ fontFamily: 'monospace' }}>#{s.id}</td>
                      <td>{fmtDate(s.createdAt)}</td>
                      <td style={{ fontWeight: 700 }}>{fmt(s.grandTotal)}</td>
                      <td>{s.payment?.method?.replace('_', ' ') || '—'}</td>
                    </tr>
                  ))
                : <tr><td colSpan={5} style={{ textAlign: 'center', color: 'var(--text-muted)' }}>No purchases yet</td></tr>}
            </tbody>
          </table>
        </Modal>
      )}
    </div>
  )
}
