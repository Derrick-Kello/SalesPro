import { useEffect, useState } from 'react'
import { api } from '../../api/client'
import RefreshButton from '../RefreshButton'
import { useAuth } from '../../context/AuthContext'
import { useCurrency } from '../../context/CurrencyContext'
import { usePermissions } from '../../context/PermissionContext'
import { useAlert } from '../../context/AlertContext'
import Modal from '../Modal'
import { LoadingRow, SaveBtn } from '../LoadingRow'
import { useAsync } from '../../hooks/useAsync'
import { useTabRefresh } from '../../hooks/useTabRefresh'
import { fmtDate, fmtDateTime } from '../../utils/dateFormat'
import { ReportStats } from './reportUi'
import { ChevronLeft, ChevronRight, Pencil, Plus, Trash2, UserPlus, Undo2, CheckCircle2 } from 'lucide-react'

const PAY_METHODS = [
  { id: 'CASH', label: 'Cash' },
  { id: 'MOBILE_MONEY', label: 'Mobile money' },
  { id: 'BANK_TRANSFER', label: 'Bank transfer' },
  { id: 'CHEQUE', label: 'Cheque' },
  { id: 'OTHER', label: 'Other' },
]
const methodLabel = (id) => PAY_METHODS.find((m) => m.id === id)?.label || id || '—'

const STATE_BADGE = {
  paid: { label: 'Paid', cls: 'badge-success' },
  due: { label: 'Due today', cls: 'badge-warning' },
  overdue: { label: 'Overdue', cls: 'badge-danger' },
  upcoming: { label: 'Upcoming', cls: 'badge-info' },
}

function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd']
  const v = n % 100
  return n + (s[(v - 20) % 10] || s[v] || s[0])
}

const thisMonth = () => new Date().toISOString().slice(0, 7)
function shiftMonth(m, delta) {
  const [y, mo] = m.split('-').map(Number)
  return new Date(Date.UTC(y, mo - 1 + delta, 1)).toISOString().slice(0, 7)
}

const EMPTY_WORKER = { fullName: '', position: '', phone: '', branchId: '', salary: '', payday: '28', note: '', isActive: true }

/** Salary management. `view` is 'sheet' (workers) or 'payouts' (a month's pay). */
export default function Salaries({ view = 'sheet' }) {
  return view === 'payouts' ? <Payouts /> : <SalarySheet />
}

function useCanManage() {
  const { user } = useAuth()
  const { can } = usePermissions()
  // Changing pay is admin-only on the server; the UI follows.
  return user?.role === 'ADMIN' && can('salaries.manage')
}

function SalarySheet() {
  const { fmt } = useCurrency()
  const { showError, showSuccess } = useAlert()
  const canManage = useCanManage()

  const [workers, setWorkers] = useState([])
  const [branches, setBranches] = useState([])
  const [loading, setLoading] = useState(true)
  const [editing, setEditing] = useState(null) // null | 'new' | worker
  const [form, setForm] = useState(EMPTY_WORKER)
  const [importOpen, setImportOpen] = useState(false)
  const [candidates, setCandidates] = useState([])
  const [picks, setPicks] = useState({}) // userId -> { on, salary, payday }
  const [saving, saveError, runSave, setSaveError] = useAsync()

  async function load(silent = false) {
    if (!silent) setLoading(true)
    try { setWorkers(await api.get('/salaries/employees')) } catch (err) { showError(err.message) } finally { if (!silent) setLoading(false) }
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load() }, [])
  useEffect(() => { if (canManage) api.get('/branches').then(setBranches).catch(() => {}) }, [canManage])
  useTabRefresh('salaries-sheet', () => load(true))

  function openWorker(w) {
    setSaveError('')
    setForm(w
      ? { fullName: w.fullName, position: w.position || '', phone: w.phone || '', branchId: w.branchId ?? '', salary: String(w.salary), payday: String(w.payday), note: w.note || '', isActive: w.isActive }
      : EMPTY_WORKER)
    setEditing(w || 'new')
  }

  async function saveWorker() {
    await runSave(async () => {
      if (!form.fullName.trim()) throw new Error('Name is required')
      if (editing === 'new') await api.post('/salaries/employees', form)
      else await api.put(`/salaries/employees/${editing.id}`, form)
      setEditing(null)
      load(true)
    }).catch(() => {})
  }

  async function removeWorker(w) {
    if (!confirm(`Remove ${w.fullName} from the salary sheet? Anyone with paid salaries is deactivated instead, so their history stays.`)) return
    try {
      const r = await api.delete(`/salaries/employees/${w.id}`)
      showSuccess(r.message)
      load(true)
    } catch (err) { showError(err.message) }
  }

  async function openImport() {
    setSaveError('')
    try {
      const list = await api.get('/salaries/candidates')
      setCandidates(list)
      setPicks(Object.fromEntries(list.map((u) => [u.id, { on: false, salary: '', payday: '28' }])))
      setImportOpen(true)
    } catch (err) { showError(err.message) }
  }

  async function runImport() {
    const workersToAdd = Object.entries(picks)
      .filter(([, p]) => p.on)
      .map(([userId, p]) => ({ userId: Number(userId), salary: Number(p.salary) || 0, payday: Number(p.payday) || 28 }))
    await runSave(async () => {
      if (!workersToAdd.length) throw new Error('Tick at least one person to import')
      const r = await api.post('/salaries/employees/import', { workers: workersToAdd })
      showSuccess(`${r.imported} worker(s) added to the salary sheet`)
      setImportOpen(false)
      load(true)
    }).catch(() => {})
  }

  const active = workers.filter((w) => w.isActive)
  const payroll = active.reduce((s, w) => s + (Number(w.salary) || 0), 0)
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }))
  const cols = canManage ? 7 : 6

  return (
    <div>
      <div className="section-header">
        <div className="section-title"><h2>Salary sheet</h2><RefreshButton onRefresh={() => load(true)} /></div>
        {canManage && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button className="btn btn-outline" onClick={openImport}><UserPlus size={15} /> Import staff</button>
            <button className="btn btn-primary" onClick={() => openWorker(null)}><Plus size={15} strokeWidth={2.5} /> Add worker</button>
          </div>
        )}
      </div>

      <ReportStats
        items={[
          { label: 'Active workers', value: String(active.length) },
          { label: 'Monthly payroll', value: fmt(payroll) },
        ]}
      />

      <div className="table-container">
        <table className="data-table">
          <thead>
            <tr><th>Name</th><th>Position</th><th>Branch</th><th style={{ textAlign: 'right' }}>Salary</th><th>Payday</th><th>Status</th>{canManage && <th>Actions</th>}</tr>
          </thead>
          <tbody>
            {loading && <LoadingRow cols={cols} />}
            {!loading && workers.length === 0 && (
              <tr><td colSpan={cols} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '32px 0' }}>
                Nobody is on the salary sheet yet. Import your staff or add a worker.
              </td></tr>
            )}
            {!loading && workers.map((w) => (
              <tr key={w.id} style={w.isActive ? undefined : { opacity: 0.55 }}>
                <td>
                  <div style={{ fontWeight: 600 }}>{w.fullName}</div>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{w.user ? `@${w.user.username}` : 'No login'}{w.phone ? ` · ${w.phone}` : ''}</div>
                </td>
                <td style={{ textTransform: 'capitalize' }}>{w.position || '—'}</td>
                <td style={{ color: 'var(--text-muted)' }}>{w.branch?.name || '—'}</td>
                <td style={{ textAlign: 'right', fontWeight: 700 }}>{fmt(w.salary)}</td>
                <td>{ordinal(w.payday)} of the month</td>
                <td><span className={`badge ${w.isActive ? 'badge-success' : 'badge-danger'}`}>{w.isActive ? 'Active' : 'Inactive'}</span></td>
                {canManage && (
                  <td>
                    <div className="action-group">
                      <button className="icon-btn primary" onClick={() => openWorker(w)}><Pencil size={13} strokeWidth={2} /></button>
                      {w.isActive && <button className="icon-btn danger" onClick={() => removeWorker(w)}><Trash2 size={13} strokeWidth={2} /></button>}
                    </div>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {editing && (
        <Modal
          title={editing === 'new' ? 'Add worker' : `Edit ${editing.fullName}`}
          onClose={() => setEditing(null)}
          footer={<><button className="btn btn-outline" onClick={() => setEditing(null)} disabled={saving}>Cancel</button><SaveBtn loading={saving} onClick={saveWorker} /></>}
        >
          <div className="form-row">
            <div className="form-group"><label>Full name *</label><input value={form.fullName} onChange={set('fullName')} autoFocus /></div>
            <div className="form-group"><label>Position</label><input value={form.position} onChange={set('position')} placeholder="Cashier, security, driver…" /></div>
          </div>
          <div className="form-row">
            <div className="form-group"><label>Salary (monthly) *</label><input type="number" inputMode="decimal" min="0" step="0.01" value={form.salary} onChange={set('salary')} placeholder="0.00" /></div>
            <div className="form-group">
              <label>Payday (day of month) *</label>
              <input type="number" inputMode="numeric" min="1" max="31" value={form.payday} onChange={set('payday')} />
              <small style={{ color: 'var(--text-muted)', fontSize: 11.5 }}>In shorter months a late payday moves to the last day.</small>
            </div>
          </div>
          <div className="form-row">
            <div className="form-group"><label>Phone</label><input value={form.phone} onChange={set('phone')} placeholder="Optional" /></div>
            <div className="form-group">
              <label>Branch</label>
              <select value={form.branchId} onChange={set('branchId')}>
                <option value="">No branch</option>
                {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </div>
          </div>
          <div className="form-group"><label>Note</label><input value={form.note} onChange={set('note')} placeholder="Optional" /></div>
          {editing !== 'new' && (
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13.5 }}>
              <input type="checkbox" checked={form.isActive} onChange={(e) => setForm((f) => ({ ...f, isActive: e.target.checked }))} style={{ width: 'auto' }} />
              Active (gets a payout each month)
            </label>
          )}
          {saveError && <div className="error-message">{saveError}</div>}
        </Modal>
      )}

      {importOpen && (
        <Modal
          title="Import staff to the salary sheet"
          size="lg"
          onClose={() => setImportOpen(false)}
          footer={<><button className="btn btn-outline" onClick={() => setImportOpen(false)} disabled={saving}>Cancel</button><SaveBtn loading={saving} onClick={runImport}>Import</SaveBtn></>}
        >
          {candidates.length === 0 ? (
            <p style={{ color: 'var(--text-muted)' }}>Every user is already on the salary sheet.</p>
          ) : (
            <div className="table-container">
              <table className="data-table">
                <thead><tr><th style={{ width: 36 }} /><th>Name</th><th>Role</th><th>Salary</th><th>Payday</th></tr></thead>
                <tbody>
                  {candidates.map((u) => {
                    const p = picks[u.id] || {}
                    const upd = (patch) => setPicks((all) => ({ ...all, [u.id]: { ...all[u.id], ...patch } }))
                    return (
                      <tr key={u.id} style={u.isActive ? undefined : { opacity: 0.55 }}>
                        <td><input type="checkbox" checked={!!p.on} onChange={(e) => upd({ on: e.target.checked })} style={{ width: 'auto' }} aria-label={`Import ${u.fullName}`} /></td>
                        <td><div style={{ fontWeight: 600 }}>{u.fullName}</div><div style={{ fontSize: 12, color: 'var(--text-muted)' }}>@{u.username}{u.branch ? ` · ${u.branch.name}` : ''}</div></td>
                        <td style={{ fontSize: 12.5, textTransform: 'capitalize' }}>{u.role.replace(/_/g, ' ').toLowerCase()}</td>
                        <td><input className="cell-input" type="number" inputMode="decimal" min="0" step="0.01" value={p.salary} onChange={(e) => upd({ salary: e.target.value, on: true })} placeholder="0.00" style={{ width: 110 }} /></td>
                        <td><input className="cell-input" type="number" inputMode="numeric" min="1" max="31" value={p.payday} onChange={(e) => upd({ payday: e.target.value })} style={{ width: 70 }} /></td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
          {saveError && <div className="error-message">{saveError}</div>}
        </Modal>
      )}
    </div>
  )
}

function Payouts() {
  const { fmt } = useCurrency()
  const { showError, showSuccess } = useAlert()
  const canManage = useCanManage()

  const [period, setPeriod] = useState(thisMonth())
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [paying, setPaying] = useState(null)
  const [form, setForm] = useState({})
  const [saving, saveError, runSave, setSaveError] = useAsync()

  async function load(p = period, silent = false) {
    if (!silent) setLoading(true)
    try { setData(await api.get(`/salaries/payouts?period=${p}`)) } catch (err) { showError(err.message) } finally { if (!silent) setLoading(false) }
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load(period) }, [period])
  useTabRefresh('salaries-payouts', () => load(period, true))

  async function generate() {
    try {
      const r = await api.post('/salaries/payouts/generate', { period })
      showSuccess(r.created ? `${r.created} payout(s) created for ${period}` : 'Payouts for this month already exist')
      load(period, true)
    } catch (err) { showError(err.message) }
  }

  function openPay(row) {
    setSaveError('')
    setForm({ amount: String(row.amount), method: 'CASH', reference: '', note: '', confirmed: false })
    setPaying(row)
  }

  async function confirmPay() {
    await runSave(async () => {
      if (!form.confirmed) throw new Error('Tick the box to confirm the money was paid')
      await api.post('/salaries/payouts/pay', {
        ...(paying.id ? { payoutId: paying.id } : { employeeId: paying.employeeId, period }),
        amount: form.amount,
        method: form.method,
        reference: form.reference,
        note: form.note,
        confirmed: true,
        payEarly: paying.state === 'upcoming',
      })
      showSuccess(`${paying.employee.fullName} marked as paid`)
      setPaying(null)
      load(period, true)
    }).catch(() => {})
  }

  async function revert(row) {
    if (!confirm(`Undo the payment for ${row.employee.fullName}? The salary expense it posted is removed too.`)) return
    try { await api.post(`/salaries/payouts/${row.id}/revert`); load(period, true) } catch (err) { showError(err.message) }
  }

  const rows = data?.rows || []
  const ungenerated = rows.some((r) => !r.generated)
  const cols = canManage ? 7 : 6

  return (
    <div>
      <div className="section-header">
        <div className="section-title"><h2>Salary payouts</h2><RefreshButton onRefresh={() => load(period, true)} /></div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <button className="btn btn-outline btn-sm" onClick={() => setPeriod((p) => shiftMonth(p, -1))} aria-label="Previous month"><ChevronLeft size={15} /></button>
          <input className="cell-input" type="month" value={period} onChange={(e) => e.target.value && setPeriod(e.target.value)} style={{ width: 170 }} />
          <button className="btn btn-outline btn-sm" onClick={() => setPeriod((p) => shiftMonth(p, 1))} aria-label="Next month"><ChevronRight size={15} /></button>
          {canManage && ungenerated && <button className="btn btn-primary" onClick={generate}>Generate payouts</button>}
        </div>
      </div>

      <p style={{ color: 'var(--text-muted)', fontSize: 13, marginBottom: 14, maxWidth: 720, lineHeight: 1.5 }}>
        Pay each worker by hand on their payday, then tick them off here. Ticking records who confirmed it and when, and posts the amount under the Salaries expense category.
      </p>

      {data && (
        <ReportStats
          items={[
            { label: 'Payroll this month', value: fmt(data.total) },
            { label: 'Paid', value: fmt(data.paid), tone: 'success' },
            { label: 'Still to pay', value: fmt(data.outstanding), color: data.outstanding > 0 ? 'var(--danger)' : 'var(--success)' },
          ]}
        />
      )}

      <div className="table-container">
        <table className="data-table">
          <thead>
            <tr><th>Worker</th><th>Payday</th><th style={{ textAlign: 'right' }}>Amount</th><th>Status</th><th>Paid</th><th>Reference</th>{canManage && <th>Actions</th>}</tr>
          </thead>
          <tbody>
            {loading && <LoadingRow cols={cols} />}
            {!loading && rows.length === 0 && (
              <tr><td colSpan={cols} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '32px 0' }}>No active workers on the salary sheet</td></tr>
            )}
            {!loading && rows.map((r) => {
              const badge = STATE_BADGE[r.state] || STATE_BADGE.upcoming
              return (
                <tr key={`${r.employeeId}-${r.period}`}>
                  <td>
                    <div style={{ fontWeight: 600 }}>{r.employee.fullName}</div>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)', textTransform: 'capitalize' }}>{r.employee.position || ''}{r.employee.branch ? ` · ${r.employee.branch.name}` : ''}</div>
                  </td>
                  <td style={{ whiteSpace: 'nowrap' }}>{fmtDate(r.dueDate)}</td>
                  <td style={{ textAlign: 'right', fontWeight: 700 }}>{fmt(r.amount)}</td>
                  <td><span className={`badge ${badge.cls}`}>{badge.label}</span></td>
                  <td style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
                    {r.status === 'PAID' ? <>{fmtDateTime(r.paidAt)}<div>by {r.paidBy?.fullName || '—'} · {methodLabel(r.method)}</div></> : '—'}
                  </td>
                  <td style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>{r.reference || '—'}</td>
                  {canManage && (
                    <td>
                      {r.status === 'PAID' ? (
                        <button className="btn btn-sm btn-ghost" onClick={() => revert(r)} title="Undo this payment"><Undo2 size={13} /> Undo</button>
                      ) : (
                        <button
                          className={`btn btn-sm ${r.state === 'upcoming' ? 'btn-outline' : 'btn-success'}`}
                          onClick={() => openPay(r)}
                        >
                          <CheckCircle2 size={13} /> {r.state === 'upcoming' ? 'Pay early' : 'Mark paid'}
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {paying && (
        <Modal
          title={`Pay ${paying.employee.fullName}`}
          onClose={() => setPaying(null)}
          footer={<><button className="btn btn-outline" onClick={() => setPaying(null)} disabled={saving}>Cancel</button><SaveBtn loading={saving} onClick={confirmPay}>Mark as paid</SaveBtn></>}
        >
          {paying.state === 'upcoming' && (
            <div className="finance-alert warning" style={{ marginBottom: 14 }}>
              Payday is {fmtDate(paying.dueDate)}. You are paying early.
            </div>
          )}
          <div className="form-row">
            <div className="form-group"><label>Amount paid *</label><input type="number" inputMode="decimal" min="0" step="0.01" value={form.amount} onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))} /></div>
            <div className="form-group">
              <label>Paid by *</label>
              <select value={form.method} onChange={(e) => setForm((f) => ({ ...f, method: e.target.value }))}>
                {PAY_METHODS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
              </select>
            </div>
          </div>
          <div className="form-row">
            <div className="form-group"><label>Reference</label><input value={form.reference} onChange={(e) => setForm((f) => ({ ...f, reference: e.target.value }))} placeholder="MoMo or bank reference" /></div>
            <div className="form-group"><label>Note</label><input value={form.note} onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))} placeholder="Optional" /></div>
          </div>
          <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 13.5, lineHeight: 1.45 }}>
            <input type="checkbox" checked={form.confirmed} onChange={(e) => setForm((f) => ({ ...f, confirmed: e.target.checked }))} style={{ width: 'auto', marginTop: 3 }} />
            I confirm {paying.employee.fullName} has been paid {fmt(Number(form.amount) || 0)}.
          </label>
          {saveError && <div className="error-message">{saveError}</div>}
        </Modal>
      )}
    </div>
  )
}
