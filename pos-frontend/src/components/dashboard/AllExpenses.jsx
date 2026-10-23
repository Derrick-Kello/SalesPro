import { useEffect, useState } from 'react'
import { api } from '../../api/client'
import RefreshButton from '../RefreshButton'
import { useAuth } from '../../context/AuthContext'
import { useBranch } from '../../context/BranchContext'
import { useCurrency } from '../../context/CurrencyContext'
import Modal from '../Modal'
import { LoadingRow, SaveBtn } from '../LoadingRow'
import { useAsync } from '../../hooks/useAsync'
import { useTabRefresh } from '../../hooks/useTabRefresh'
import { Plus, Pencil, Trash2, Filter, FileDown, FileText } from 'lucide-react'
import { useTableSelection } from '../../hooks/useTableSelection'
import { TableBulkBar, TableNumberCell, TableSelectCell, TableSelectHeader } from '../table/TableColumns'
import { fmtDate } from '../../utils/dateFormat'
import { bulkDeleteLoop } from '../../utils/bulkDelete'
import { useAlert } from '../../context/AlertContext'
import { makeMoney, downloadReportCsv, downloadReportPdf } from '../../utils/reportExport'
import { expenseListSection } from '../../utils/reportModels'

const EMPTY = { title: '', amount: '', categoryId: '', note: '', date: '', branchId: '' }

export default function AllExpenses() {
  const { showError } = useAlert()
  const { user } = useAuth()
  const { selectedBranchId } = useBranch()
  const { fmt, currency } = useCurrency()
  const [expenses, setExpenses]         = useState([])
  const [categories, setCategories]     = useState([])
  const [branches, setBranches]         = useState([])
  const [modal, setModal]               = useState(false)
  const [form, setForm]                 = useState(EMPTY)
  const [editId, setEditId]             = useState(null)
  const [filterDate, setFilterDate]     = useState('')
  const [filterCat, setFilterCat]       = useState('')
  const [filterBranch, setFilterBranch] = useState('')
  const [overhead, setOverhead]         = useState(null)
  // The filters behind the rows on screen, so an export describes what it holds
  const [loadedFilters, setLoadedFilters] = useState({})
  const [tableLoading, setTableLoading] = useState(true)
  const [filtering, setFiltering]       = useState(false)
  const [saving, saveError, runSave, setSaveError] = useAsync()

  async function load(showFilter = false, silent = false) {
    if (!silent) {
      if (showFilter) setFiltering(true); else setTableLoading(true)
    }
    try {
      const params = new URLSearchParams()
      if (filterDate) {
        params.append('startDate', filterDate)
        params.append('endDate', filterDate)
      }
      if (filterCat) params.append('categoryId', filterCat)
      const branchId = filterBranch || selectedBranchId
      if (branchId) params.append('branchId', branchId)
      const overheadParams = new URLSearchParams()
      if (branchId) overheadParams.append('branchId', branchId)
      const [exp, cats, oh] = await Promise.all([
        api.get(`/expenses${params.toString() ? '?' + params : ''}`),
        api.get('/expenses/categories'),
        api.get(`/expenses/branch-overhead${overheadParams.toString() ? '?' + overheadParams : ''}`).catch(() => null),
      ])
      setExpenses(exp); setCategories(cats); setOverhead(oh)
      setLoadedFilters({ date: filterDate, categoryId: filterCat, branchId })
    } catch {} finally { if (!silent) { setTableLoading(false); setFiltering(false) } }
  }

  useEffect(() => { setFilterBranch('') }, [selectedBranchId])
  useEffect(() => { load() }, [selectedBranchId, filterBranch])
  useEffect(() => {
    // Admins get every branch; everyone else the branches they are assigned to
    api.get('/branches?assignedOnly=true')
      .then((br) => setBranches(Array.isArray(br) ? br.filter((b) => b.isActive !== false) : []))
      .catch(() => setBranches([]))
  }, [])
  useTabRefresh('expenses-all', () => load(false, true))

  function defaultBranchId() {
    const id = selectedBranchId ?? user?.branchId ?? (branches.length === 1 ? branches[0].id : null)
    return id != null ? String(id) : ''
  }
  function openAdd() { setForm({ ...EMPTY, date: new Date().toISOString().split('T')[0], branchId: defaultBranchId() }); setEditId(null); setSaveError(''); setModal(true) }
  function openEdit(e) {
    setForm({ title: e.title, amount: e.amount, categoryId: e.categoryId, note: e.note || '', date: e.date.split('T')[0], branchId: e.branchId != null ? String(e.branchId) : '' })
    setEditId(e.id); setSaveError(''); setModal(true)
  }

  async function save() {
    if (!form.title || !form.amount || !form.categoryId) { setSaveError('Title, amount and category are required'); return }
    await runSave(async () => {
      const payload = { ...form, branchId: form.branchId ? parseInt(form.branchId, 10) : undefined }
      if (editId) await api.put(`/expenses/${editId}`, payload)
      else await api.post('/expenses', payload)
      setModal(false); load(false, true)
    })
  }

  async function remove(id) {
    if (!confirm('Delete this expense?')) return
    await api.delete(`/expenses/${id}`); load(false, true)
  }

  const total = expenses.reduce((s, e) => s + e.amount, 0)
  const showBranchCol = branches.length > 1 && !filterBranch && !selectedBranchId
  // One branch picked: its own fund. Otherwise every branch in view, worst first.
  const overheadRows = overhead?.rows
    ? [...overhead.rows].sort((a, b) => a.balance - b.balance)
    : []
  const { selectedIds, bulkDeleting, setBulkDeleting, toggle, toggleAll, allSelected, clear } =
    useTableSelection(expenses.filter((e) => !e.salaryPayout))
  const colCount = showBranchCol ? 9 : 8

  function exportList(format) {
    const money = makeMoney(currency?.code)
    const f = loadedFilters
    const branchName = f.branchId
      ? (branches.find(b => String(b.id) === String(f.branchId))?.name ?? `Branch #${f.branchId}`)
      : 'All branches'
    const model = {
      title: 'Expenses',
      filename: 'expenses',
      meta: [
        `Date: ${f.date ? fmtDate(f.date) : 'All dates'}`,
        `Category: ${f.categoryId ? (categories.find(c => String(c.id) === String(f.categoryId))?.name ?? `Category #${f.categoryId}`) : 'All categories'}`,
        `Branch: ${branchName}`,
        `Amounts in ${currency?.code || ''}`.trim(),
        `Exported by: ${user?.fullName || user?.username || '—'}`,
      ],
      sections: [
        {
          kind: 'stats',
          title: 'Summary',
          items: [
            { label: 'Expenses', value: expenses.length },
            { label: 'Total', value: money(total) },
          ],
        },
        expenseListSection(expenses, money),
      ],
    }
    if (format === 'csv') downloadReportCsv(model)
    else downloadReportPdf(model)
  }

  async function deleteSelected() {
    if (!selectedIds.length) return
    if (!confirm(`Delete ${selectedIds.length} expense(s)?`)) return
    setBulkDeleting(true)
    try {
      await bulkDeleteLoop(api, '/expenses', selectedIds)
      clear()
      load(false, true)
    } catch (err) {
      showError(err.message || 'Bulk delete failed')
    } finally {
      setBulkDeleting(false)
    }
  }

  return (
    <div>
      <div className="section-header">
        <div className="section-title"><h2>All Expenses</h2><RefreshButton onRefresh={() => load(false, true)} /></div>
        <button className="btn btn-primary" onClick={openAdd}><Plus size={15} strokeWidth={2.5} /> Add Expense</button>
      </div>

      <div className="date-filters" style={{ marginBottom: 16, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <select value={filterCat} onChange={e => setFilterCat(e.target.value)} style={{ minWidth: 140 }}>
          <option value="">All Categories</option>
          {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        {branches.length > 1 && !selectedBranchId && (
          <select value={filterBranch} onChange={e => setFilterBranch(e.target.value)} style={{ minWidth: 140 }}>
            <option value="">All Branches</option>
            {branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        )}
        <input type="date" value={filterDate} onChange={e => setFilterDate(e.target.value)} />
        <button className="btn btn-outline" onClick={() => load(true)} disabled={filtering} style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          {filtering
            ? <span className="spin" style={{ display: 'inline-block', width: 13, height: 13, border: '2px solid var(--border2)', borderTopColor: 'var(--primary)', borderRadius: '50%' }} />
            : <Filter size={13} />
          }
          Filter
        </button>
        {expenses.length > 0 && <span style={{ marginLeft: 'auto', fontWeight: 700, alignSelf: 'center' }}>Total: {fmt(total)}</span>}
        <button
          type="button"
          className="btn btn-outline"
          style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
          disabled={tableLoading || !expenses.length}
          title={expenses.length ? 'Download the expenses shown as CSV' : 'Nothing to export'}
          onClick={() => exportList('csv')}
        >
          <FileDown size={15} strokeWidth={2} /> CSV
        </button>
        <button
          type="button"
          className="btn btn-outline"
          style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
          disabled={tableLoading || !expenses.length}
          title={expenses.length ? 'Download the expenses shown as PDF' : 'Nothing to export'}
          onClick={() => exportList('pdf')}
        >
          <FileText size={15} strokeWidth={2} /> PDF
        </button>
      </div>

      {overheadRows.length > 0 && (
        <>
        <p style={{ fontSize: 13, color: 'var(--text-muted)', margin: '0 0 8px' }}>
          Each branch pays its expenses from the overhead on what it sells (all time). A negative balance means the branch is not covering its own costs.
        </p>
        <div className="table-container" style={{ marginBottom: 16 }}>
          <table className="data-table">
            <thead>
              <tr>
                <th>Branch</th>
                <th style={{ textAlign: 'right' }} title="Overhead built into the products the branch has sold">Overhead from sales</th>
                <th style={{ textAlign: 'right' }}>Expenses</th>
                <th style={{ textAlign: 'right' }} title="Overhead from sales minus expenses. Negative means the branch is not covering its own costs.">Overhead balance</th>
              </tr>
            </thead>
            <tbody>
              {overheadRows.map(r => (
                <tr key={r.branchId ?? 'none'}>
                  <td style={{ fontWeight: 600 }}>{r.branchName}</td>
                  <td style={{ textAlign: 'right' }}>{fmt(r.overheadCollected)}</td>
                  <td style={{ textAlign: 'right' }}>{fmt(r.expenses)}</td>
                  <td style={{ textAlign: 'right', fontWeight: 700, color: r.balance < 0 ? 'var(--danger)' : 'var(--success)' }}>{fmt(r.balance)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </>
      )}

      <TableBulkBar selectedCount={selectedIds.length} onDelete={deleteSelected} onClear={clear} deleting={bulkDeleting} />

      <div className="table-container">
        <table className="data-table">
          <thead>
            <tr>
              <TableSelectHeader checked={allSelected} disabled={tableLoading || !expenses.length} onChange={toggleAll} />
              <th style={{ width: 44, textAlign: 'center' }}>#</th>
              <th>Date</th><th>Title</th><th>Category</th>{showBranchCol && <th>Branch</th>}<th>Amount</th><th>Note</th><th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {tableLoading && <LoadingRow cols={colCount} />}
            {!tableLoading && expenses.length === 0 && <tr><td colSpan={colCount} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '32px 0' }}>No expenses found</td></tr>}
            {!tableLoading && expenses.map((e, idx) => (
              <tr key={e.id}>
                {e.salaryPayout
                  ? <td />
                  : <TableSelectCell checked={selectedIds.includes(e.id)} onChange={(c) => toggle(e.id, c)} />}
                <TableNumberCell index={idx} />
                <td style={{ fontSize: 13, color: 'var(--text-muted)' }}>{fmtDate(e.date)}</td>
                <td style={{ fontWeight: 600 }}>{e.title}</td>
                <td><span className="badge badge-info">{e.category.name}</span></td>
                {showBranchCol && <td style={{ color: 'var(--text-muted)' }}>{e.branch?.name || '—'}</td>}
                <td style={{ fontWeight: 700, color: 'var(--danger)' }}>{fmt(e.amount)}</td>
                <td style={{ color: 'var(--text-muted)', fontSize: 12 }}>{e.note || '—'}</td>
                <td>
                  {e.salaryPayout ? (
                    <span style={{ fontSize: 12, color: 'var(--text-muted)' }} title="Posted by a salary payment. Change it under Salaries → Payouts.">Salary payout</span>
                  ) : (
                    <div className="action-group">
                      <button className="icon-btn primary" onClick={() => openEdit(e)}><Pencil size={13} strokeWidth={2} /></button>
                      <button className="icon-btn danger" onClick={() => remove(e.id)}><Trash2 size={13} strokeWidth={2} /></button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {modal && (
        <Modal title={editId ? 'Edit Expense' : 'Create Expense'} onClose={() => setModal(false)}
          footer={<><button className="btn btn-outline" onClick={() => setModal(false)} disabled={saving}>Cancel</button><SaveBtn loading={saving} onClick={save} /></>}>
          <div className="form-row">
            <div className="form-group"><label>Title *</label><input value={form.title} onChange={e => setForm(f => ({ ...f, title: e.target.value }))} placeholder="Expense title" autoFocus /></div>
            <div className="form-group"><label>Amount *</label><input type="number" step="0.01" min="0" value={form.amount} onChange={e => setForm(f => ({ ...f, amount: e.target.value }))} placeholder="0.00" /></div>
          </div>
          <div className="form-row">
            <div className="form-group"><label>Category *</label>
              <select value={form.categoryId} onChange={e => setForm(f => ({ ...f, categoryId: e.target.value }))}>
                <option value="">Select category</option>
                {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
            <div className="form-group"><label>Date</label><input type="date" value={form.date} onChange={e => setForm(f => ({ ...f, date: e.target.value }))} /></div>
          </div>
          {branches.length > 0 && (
            <div className="form-group"><label>Branch</label>
              <select value={form.branchId} onChange={e => setForm(f => ({ ...f, branchId: e.target.value }))}>
                {/* Older expenses may have no branch; leaving this blank keeps it that way */}
                <option value="">{editId ? 'No branch' : 'Default branch'}</option>
                {branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                {form.branchId && !branches.some(b => String(b.id) === form.branchId) && (
                  <option value={form.branchId}>{expenses.find(x => x.id === editId)?.branch?.name || `Branch #${form.branchId}`}</option>
                )}
              </select>
            </div>
          )}
          <div className="form-group"><label>Note</label><input value={form.note} onChange={e => setForm(f => ({ ...f, note: e.target.value }))} placeholder="Optional note" /></div>
          {saveError && <div className="error-message">{saveError}</div>}
        </Modal>
      )}
    </div>
  )
}
