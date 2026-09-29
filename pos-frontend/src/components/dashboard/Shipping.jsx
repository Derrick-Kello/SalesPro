import { useEffect, useState } from 'react'
import { api } from '../../api/client'
import RefreshButton from '../RefreshButton'
import { useAuth } from '../../context/AuthContext'
import { useBranch } from '../../context/BranchContext'
import { useCurrency } from '../../context/CurrencyContext'
import { usePermissions } from '../../context/PermissionContext'
import { useAlert } from '../../context/AlertContext'
import Modal from '../Modal'
import { LoadingRow, SaveBtn } from '../LoadingRow'
import DateRangeFilter from '../DateRangeFilter'
import { useAsync } from '../../hooks/useAsync'
import { useTabRefresh } from '../../hooks/useTabRefresh'
import { fmtDate } from '../../utils/dateFormat'
import { ReportStats } from './reportUi'
import { Plus, Pencil, Trash2, Truck } from 'lucide-react'

export const SHIPMENT_STATUSES = [
  { id: 'PENDING', label: 'Pending', badge: 'badge-warning' },
  { id: 'IN_TRANSIT', label: 'In transit', badge: 'badge-info' },
  { id: 'DELIVERED', label: 'Delivered', badge: 'badge-success' },
  { id: 'CANCELLED', label: 'Cancelled', badge: 'badge-danger' },
]
const statusOf = (id) => SHIPMENT_STATUSES.find((s) => s.id === id) || SHIPMENT_STATUSES[2]

const today = () => new Date().toISOString().split('T')[0]
const EMPTY_SHIPMENT = { senderName: '', recipientName: '', recipientPhone: '', destination: '', description: '', price: '', status: 'DELIVERED', date: '' }
const EMPTY_EXPENSE = { title: '', amount: '', date: '', note: '', shippingRecordId: '' }

/**
 * The shipping account. `view` picks the history or the expenses list; both
 * show the account totals. Nothing on this page reaches revenue or profit.
 */
export default function Shipping({ view = 'history' }) {
  const { user } = useAuth()
  const { selectedBranchId } = useBranch()
  const { fmt } = useCurrency()
  const { can } = usePermissions()
  const { showError } = useAlert()
  const canManage = can('shipping.manage')
  const showBranchCol = user?.role === 'ADMIN' && !selectedBranchId
  const tabKey = view === 'history' ? 'shipping-history' : 'shipping-expenses'

  const [startDate, setStartDate] = useState('')
  const [endDate, setEndDate] = useState('')
  const [summary, setSummary] = useState(null)
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)

  const [editing, setEditing] = useState(null) // { kind: 'shipment'|'expense', row?: object }
  const [form, setForm] = useState(EMPTY_SHIPMENT)
  const [saving, saveError, runSave, setSaveError] = useAsync()

  async function load(s = startDate, e = endDate, silent = false) {
    if (!silent) setLoading(true)
    try {
      const params = new URLSearchParams()
      if (s) params.append('startDate', s)
      if (e) params.append('endDate', e)
      if (selectedBranchId) params.append('branchId', selectedBranchId)
      const qs = params.toString() ? `?${params}` : ''
      const [sum, list] = await Promise.all([
        api.get(`/shipping/summary${qs}`),
        api.get(view === 'history' ? `/shipping/records${qs}` : `/shipping/expenses${qs}`),
      ])
      setSummary(sum)
      setRows(list)
    } catch (err) {
      showError(err.message)
    } finally {
      if (!silent) setLoading(false)
    }
  }

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load() }, [selectedBranchId, view])
  useTabRefresh(tabKey, () => load(startDate, endDate, true))

  function openShipment(row) {
    setSaveError('')
    if (row) {
      setForm({
        senderName: row.senderName || '',
        recipientName: row.recipientName || '',
        recipientPhone: row.recipientPhone || '',
        destination: row.destination || '',
        description: row.description || '',
        price: String(row.price ?? ''),
        status: row.status || 'DELIVERED',
        date: String(row.date || '').split('T')[0],
      })
    } else {
      setForm({ ...EMPTY_SHIPMENT, senderName: user?.fullName || '', date: today() })
    }
    setEditing({ kind: 'shipment', row })
  }

  function openExpense(row) {
    setSaveError('')
    setForm(row
      ? { title: row.title, amount: String(row.amount), date: row.date.split('T')[0], note: row.note || '', shippingRecordId: row.shippingRecordId || '' }
      : { ...EMPTY_EXPENSE, date: today() })
    setEditing({ kind: 'expense', row })
  }

  async function save() {
    const row = editing?.row
    await runSave(async () => {
      if (editing.kind === 'shipment') {
        if (!form.senderName.trim() || !form.recipientName.trim()) throw new Error('Who sent it and who it went to are required')
        if (row?.source === 'SALE') {
          await api.put(`/shipping/sales/${row.saleId}`, form)
        } else {
          if (form.price === '') throw new Error('Price is required')
          if (row?.recordId) await api.put(`/shipping/records/${row.recordId}`, form)
          else await api.post('/shipping/records', { ...form, ...(selectedBranchId ? { branchId: selectedBranchId } : {}) })
        }
      } else {
        if (!form.title.trim() || !(Number(form.amount) > 0)) throw new Error('Title and an amount above zero are required')
        if (row) await api.put(`/shipping/expenses/${row.id}`, form)
        else await api.post('/shipping/expenses', { ...form, ...(selectedBranchId ? { branchId: selectedBranchId } : {}) })
      }
      setEditing(null)
      load(startDate, endDate, true)
    }).catch(() => {})
  }

  async function removeShipment(row) {
    const msg = row.source === 'SALE'
      ? 'Remove the delivery details from this sale? The sale and its shipping charge stay.'
      : 'Delete this shipment?'
    if (!confirm(msg)) return
    try { await api.delete(`/shipping/records/${row.recordId}`); load(startDate, endDate, true) } catch (err) { showError(err.message) }
  }

  async function removeExpense(row) {
    if (!confirm('Delete this shipping expense?')) return
    try { await api.delete(`/shipping/expenses/${row.id}`); load(startDate, endDate, true) } catch (err) { showError(err.message) }
  }

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }))
  const saleRow = editing?.row?.source === 'SALE'
  const historyCols = 8 + (showBranchCol ? 1 : 0) + (canManage ? 1 : 0)
  const expenseCols = 5 + (showBranchCol ? 1 : 0) + (canManage ? 1 : 0)

  return (
    <div>
      <div className="section-header">
        <div className="section-title"><h2>{view === 'history' ? 'Shipping history' : 'Shipping expenses'}</h2><RefreshButton onRefresh={() => load(startDate, endDate, true)} /></div>
        {canManage && (
          <button className="btn btn-primary" onClick={() => (view === 'history' ? openShipment(null) : openExpense(null))}>
            <Plus size={15} strokeWidth={2.5} /> {view === 'history' ? 'Record shipment' : 'Add shipping expense'}
          </button>
        )}
      </div>

      <p style={{ color: 'var(--text-muted)', fontSize: 13, marginBottom: 14, maxWidth: 720, lineHeight: 1.5 }}>
        Shipping is its own account. Shipping charged on sales and money spent on shipping stay here and are never counted in revenue, expenses or profit.
      </p>

      <div style={{ marginBottom: 16 }}>
        <DateRangeFilter
          startDate={startDate}
          endDate={endDate}
          onStartChange={setStartDate}
          onEndChange={setEndDate}
          onChange={(s, e) => load(s, e)}
          loading={loading}
        />
      </div>

      {summary && (
        <ReportStats
          items={[
            { label: 'Shipping charged', value: fmt(summary.charged), sub: `${summary.saleShipmentCount} POS · ${summary.manualShipmentCount} recorded` },
            { label: 'Shipping expenses', value: fmt(summary.expenses), tone: 'warning' },
            {
              label: 'Shipping balance',
              value: fmt(summary.balance),
              color: summary.balance >= 0 ? 'var(--success)' : 'var(--danger)',
            },
          ]}
        />
      )}

      {view === 'history' && (
        <div className="table-container">
          <table className="data-table">
            <thead>
              <tr>
                <th>Date</th><th>Sent by</th><th>Sent to</th><th>Destination</th><th>Status</th><th>Source</th>
                {showBranchCol && <th>Branch</th>}
                <th style={{ textAlign: 'right' }}>Price</th><th>Details</th>
                {canManage && <th>Actions</th>}
              </tr>
            </thead>
            <tbody>
              {loading && <LoadingRow cols={historyCols} />}
              {!loading && rows.length === 0 && (
                <tr><td colSpan={historyCols} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '32px 0' }}>
                  <Truck size={22} style={{ display: 'block', margin: '0 auto 8px' }} />
                  No shipments in this period
                </td></tr>
              )}
              {!loading && rows.map((r) => {
                const st = statusOf(r.status)
                return (
                  <tr key={r.key} style={r.counted ? undefined : { opacity: 0.6 }}>
                    <td style={{ fontSize: 13, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{fmtDate(r.date)}</td>
                    <td style={{ fontWeight: 600 }}>{r.senderName}</td>
                    <td>
                      <div style={{ fontWeight: 600 }}>{r.recipientName}</div>
                      {r.recipientPhone && <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{r.recipientPhone}</div>}
                    </td>
                    <td style={{ color: 'var(--text-muted)' }}>{r.destination || '—'}</td>
                    <td><span className={`badge ${st.badge}`}>{st.label}</span></td>
                    <td style={{ fontSize: 12.5 }}>
                      {r.source === 'SALE'
                        ? <span className="badge badge-purple">POS sale #{r.saleId}</span>
                        : <span className="badge badge-info">Recorded</span>}
                    </td>
                    {showBranchCol && <td style={{ color: 'var(--text-muted)' }}>{r.branchName || '—'}</td>}
                    <td style={{ textAlign: 'right', fontWeight: 700, textDecoration: r.counted ? 'none' : 'line-through' }}>{fmt(r.price)}</td>
                    <td style={{ color: 'var(--text-muted)', fontSize: 12, maxWidth: 220 }}>
                      {r.description || '—'}
                      {r.saleStatus === 'REFUNDED' && <div>Sale refunded, not counted</div>}
                      {r.saleStatus === 'CANCELLED' && <div>Sale cancelled, not counted</div>}
                    </td>
                    {canManage && (
                      <td>
                        <div className="action-group">
                          <button className="icon-btn primary" title={r.source === 'SALE' ? 'Add or edit delivery details' : 'Edit'} onClick={() => openShipment(r)}>
                            <Pencil size={13} strokeWidth={2} />
                          </button>
                          {r.recordId && (
                            <button className="icon-btn danger" title={r.source === 'SALE' ? 'Remove delivery details' : 'Delete'} onClick={() => removeShipment(r)}>
                              <Trash2 size={13} strokeWidth={2} />
                            </button>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {view === 'expenses' && (
        <div className="table-container">
          <table className="data-table">
            <thead>
              <tr>
                <th>Date</th><th>Title</th>{showBranchCol && <th>Branch</th>}<th style={{ textAlign: 'right' }}>Amount</th><th>Note</th><th>Recorded by</th>
                {canManage && <th>Actions</th>}
              </tr>
            </thead>
            <tbody>
              {loading && <LoadingRow cols={expenseCols} />}
              {!loading && rows.length === 0 && (
                <tr><td colSpan={expenseCols} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '32px 0' }}>No shipping expenses in this period</td></tr>
              )}
              {!loading && rows.map((e) => (
                <tr key={e.id}>
                  <td style={{ fontSize: 13, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{fmtDate(e.date)}</td>
                  <td style={{ fontWeight: 600 }}>
                    {e.title}
                    {e.shippingRecord && <div style={{ fontSize: 12, color: 'var(--text-muted)', fontWeight: 400 }}>For shipment to {e.shippingRecord.recipientName}</div>}
                  </td>
                  {showBranchCol && <td style={{ color: 'var(--text-muted)' }}>{e.branch?.name || '—'}</td>}
                  <td style={{ textAlign: 'right', fontWeight: 700, color: 'var(--danger)' }}>{fmt(e.amount)}</td>
                  <td style={{ color: 'var(--text-muted)', fontSize: 12 }}>{e.note || '—'}</td>
                  <td style={{ color: 'var(--text-muted)', fontSize: 12.5 }}>{e.createdBy?.fullName || '—'}</td>
                  {canManage && (
                    <td>
                      <div className="action-group">
                        <button className="icon-btn primary" onClick={() => openExpense(e)}><Pencil size={13} strokeWidth={2} /></button>
                        <button className="icon-btn danger" onClick={() => removeExpense(e)}><Trash2 size={13} strokeWidth={2} /></button>
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {editing?.kind === 'shipment' && (
        <Modal
          title={saleRow ? `Delivery details for sale #${editing.row.saleId}` : editing.row ? 'Edit shipment' : 'Record shipment'}
          onClose={() => setEditing(null)}
          footer={<><button className="btn btn-outline" onClick={() => setEditing(null)} disabled={saving}>Cancel</button><SaveBtn loading={saving} onClick={save} /></>}
        >
          {saleRow && (
            <p style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 12, lineHeight: 1.5 }}>
              The price and date come from the sale and cannot be changed here.
            </p>
          )}
          <div className="form-row">
            <div className="form-group"><label>Sent by *</label><input value={form.senderName} onChange={set('senderName')} placeholder="Staff member or courier" autoFocus /></div>
            <div className="form-group"><label>Sent to *</label><input value={form.recipientName} onChange={set('recipientName')} placeholder="Customer or recipient" /></div>
          </div>
          <div className="form-row">
            <div className="form-group"><label>Recipient phone</label><input value={form.recipientPhone} onChange={set('recipientPhone')} placeholder="Optional" /></div>
            <div className="form-group"><label>Destination</label><input value={form.destination} onChange={set('destination')} placeholder="Town or address" /></div>
          </div>
          <div className="form-row">
            <div className="form-group">
              <label>Price {saleRow ? '' : '*'}</label>
              <input type="number" inputMode="decimal" step="0.01" min="0" value={form.price} onChange={set('price')} disabled={saleRow} placeholder="0.00" />
            </div>
            <div className="form-group"><label>Date</label><input type="date" value={form.date} onChange={set('date')} disabled={saleRow} /></div>
          </div>
          <div className="form-row">
            <div className="form-group">
              <label>Status</label>
              <select value={form.status} onChange={set('status')}>
                {SHIPMENT_STATUSES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
              </select>
            </div>
            <div className="form-group"><label>What was shipped</label><input value={form.description} onChange={set('description')} placeholder="Optional" /></div>
          </div>
          {saveError && <div className="error-message">{saveError}</div>}
        </Modal>
      )}

      {editing?.kind === 'expense' && (
        <Modal
          title={editing.row ? 'Edit shipping expense' : 'Add shipping expense'}
          onClose={() => setEditing(null)}
          footer={<><button className="btn btn-outline" onClick={() => setEditing(null)} disabled={saving}>Cancel</button><SaveBtn loading={saving} onClick={save} /></>}
        >
          <p style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 12, lineHeight: 1.5 }}>
            Paid from the shipping account only. It will not show under All Expenses or affect profit.
          </p>
          <div className="form-row">
            <div className="form-group"><label>Title *</label><input value={form.title} onChange={set('title')} placeholder="Fuel, courier fee, packaging…" autoFocus /></div>
            <div className="form-group"><label>Amount *</label><input type="number" inputMode="decimal" step="0.01" min="0" value={form.amount} onChange={set('amount')} placeholder="0.00" /></div>
          </div>
          <div className="form-row">
            <div className="form-group"><label>Date</label><input type="date" value={form.date} onChange={set('date')} /></div>
            <div className="form-group"><label>Note</label><input value={form.note} onChange={set('note')} placeholder="Optional" /></div>
          </div>
          {saveError && <div className="error-message">{saveError}</div>}
        </Modal>
      )}
    </div>
  )
}
