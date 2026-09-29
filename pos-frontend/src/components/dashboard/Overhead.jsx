import { useEffect, useMemo, useState } from 'react'
import { api } from '../../api/client'
import RefreshButton from '../RefreshButton'
import { useAuth } from '../../context/AuthContext'
import { useCurrency } from '../../context/CurrencyContext'
import { usePermissions } from '../../context/PermissionContext'
import { useAlert } from '../../context/AlertContext'
import Modal from '../Modal'
import { SaveBtn } from '../LoadingRow'
import { useAsync } from '../../hooks/useAsync'
import { useTabRefresh } from '../../hooks/useTabRefresh'
import { fmtDate } from '../../utils/dateFormat'
import { ReportStats } from './reportUi'
import { AlertTriangle, ArrowRightLeft, ChevronLeft, ChevronRight, HandCoins, Landmark, Undo2, Trash2 } from 'lucide-react'

/** Where in-house money usually comes from. Free text is allowed too. */
const IN_HOUSE_SOURCES = ['Sales revenue', "Owner's capital", 'Savings', 'Petty cash']

const thisMonth = () => new Date().toISOString().slice(0, 7)
function shiftMonth(m, delta) {
  const [y, mo] = m.split('-').map(Number)
  const d = new Date(Date.UTC(y, mo - 1 + delta, 1))
  return d.toISOString().slice(0, 7)
}
function monthLabel(m) {
  const [y, mo] = m.split('-').map(Number)
  return new Date(Date.UTC(y, mo - 1, 1)).toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' })
}

/**
 * Overhead is the mother account every expense draws from. Each month gets a
 * base amount, categories get a percentage or fixed share, budget can move
 * between categories, and a short month can be topped up with a loan or with
 * money from an in-house account.
 */
export default function Overhead() {
  const { user } = useAuth()
  const { fmt } = useCurrency()
  const { can } = usePermissions()
  const { showError, showSuccess } = useAlert()
  const canManage = can('overhead.manage')
  const isAdmin = user?.role === 'ADMIN'

  const [month, setMonth] = useState(thisMonth())
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [loansOwed, setLoansOwed] = useState(0)

  const [baseAmount, setBaseAmount] = useState('')
  const [baseNote, setBaseNote] = useState('')
  const [copyLast, setCopyLast] = useState(true)
  const [draft, setDraft] = useState({}) // categoryId -> { mode, value }
  const [dirty, setDirty] = useState(false)

  const [dialog, setDialog] = useState(null) // 'transfer' | 'LOAN' | 'INTERNAL' | { repay: funding }
  const [form, setForm] = useState({})
  const [saving, saveError, runSave, setSaveError] = useAsync()

  function adopt(payload) {
    setData(payload)
    setBaseAmount(payload.configured ? String(payload.amount) : '')
    setBaseNote(payload.note || '')
    const next = {}
    for (const r of payload.rows) {
      next[r.categoryId] = { mode: r.mode || 'NONE', value: r.value == null ? '' : String(r.value) }
    }
    setDraft(next)
    setDirty(false)
  }

  async function load(m = month, silent = false) {
    if (!silent) setLoading(true)
    try {
      const [payload, loans] = await Promise.all([
        api.get(`/overhead/${m}`),
        api.get('/overhead/loans/outstanding').catch(() => ({ total: 0 })),
      ])
      adopt(payload)
      setLoansOwed(loans.total || 0)
    } catch (err) {
      showError(err.message)
    } finally {
      if (!silent) setLoading(false)
    }
  }

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load(month) }, [month])
  useTabRefresh('expenses-overhead', () => { if (!dirty) load(month, true) })

  async function saveBase() {
    const amount = Number(baseAmount)
    if (!(amount >= 0) || baseAmount === '') { showError('Enter the overhead for the month'); return }
    try {
      const payload = await api.put(`/overhead/${month}`, {
        amount,
        note: baseNote,
        ...(copyLast && !data?.configured ? { copyFromMonth: shiftMonth(month, -1) } : {}),
      })
      adopt(payload)
      showSuccess(`Overhead for ${monthLabel(month)} saved`)
    } catch (err) { showError(err.message) }
  }

  function setAlloc(categoryId, patch) {
    setDraft((d) => ({ ...d, [categoryId]: { ...d[categoryId], ...patch } }))
    setDirty(true)
  }

  async function saveAllocations() {
    const allocations = Object.entries(draft)
      .filter(([, a]) => a.mode !== 'NONE' && Number(a.value) > 0)
      .map(([categoryId, a]) => ({ categoryId: Number(categoryId), mode: a.mode, value: Number(a.value) }))
    try {
      adopt(await api.put(`/overhead/${month}/allocations`, { allocations }))
      showSuccess('Allocations saved')
    } catch (err) { showError(err.message) }
  }

  /** Live preview of what each draft allocation comes to. */
  const previewAllocated = useMemo(() => {
    const base = Number(baseAmount) || 0
    const out = {}
    for (const [id, a] of Object.entries(draft)) {
      const v = Number(a.value) || 0
      out[id] = a.mode === 'PERCENT' ? (base * v) / 100 : a.mode === 'FIXED' ? v : 0
    }
    return out
  }, [draft, baseAmount])
  const percentTotal = Object.values(draft).filter((a) => a.mode === 'PERCENT').reduce((s, a) => s + (Number(a.value) || 0), 0)
  const previewTotal = Object.values(previewAllocated).reduce((s, v) => s + v, 0)

  function openDialog(kind, preset = {}) {
    setSaveError('')
    if (kind === 'transfer') setForm({ fromCategoryId: '', toCategoryId: '', amount: '', note: '', ...preset })
    else if (kind === 'LOAN' || kind === 'INTERNAL') setForm({ source: kind === 'INTERNAL' ? IN_HOUSE_SOURCES[0] : '', amount: data?.shortfall > 0 ? String(data.shortfall) : '', categoryId: '', note: '', ...preset })
    else setForm({ amount: '' })
    setDialog(kind)
  }

  async function submitDialog() {
    await runSave(async () => {
      let payload
      if (dialog === 'transfer') {
        payload = await api.post(`/overhead/${month}/transfers`, form)
      } else if (dialog === 'LOAN' || dialog === 'INTERNAL') {
        payload = await api.post(`/overhead/${month}/fundings`, { ...form, kind: dialog })
      } else if (dialog?.repay) {
        payload = await api.post(`/overhead/fundings/${dialog.repay.id}/repay`, form)
      }
      adopt(payload)
      setDialog(null)
      api.get('/overhead/loans/outstanding').then((l) => setLoansOwed(l.total || 0)).catch(() => {})
    }).catch(() => {})
  }

  async function undoTransfer(t) {
    if (!confirm(`Undo moving ${fmt(t.amount)} from ${t.fromCategoryName} to ${t.toCategoryName}?`)) return
    try { adopt(await api.delete(`/overhead/transfers/${t.id}`)) } catch (err) { showError(err.message) }
  }

  async function deleteFunding(f) {
    if (!confirm(`Delete this ${f.kind === 'LOAN' ? 'loan' : 'funding'} of ${fmt(f.amount)} from ${f.source}?`)) return
    try {
      adopt(await api.delete(`/overhead/fundings/${f.id}`))
      api.get('/overhead/loans/outstanding').then((l) => setLoansOwed(l.total || 0)).catch(() => {})
    } catch (err) { showError(err.message) }
  }

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }))
  const rows = data?.rows || []
  const overspent = rows.filter((r) => r.overspent)

  return (
    <div>
      <div className="section-header">
        <div className="section-title"><h2>Overhead</h2><RefreshButton onRefresh={() => load(month, true)} /></div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button className="btn btn-outline btn-sm" onClick={() => setMonth((m) => shiftMonth(m, -1))} aria-label="Previous month"><ChevronLeft size={15} /></button>
          <input className="cell-input" type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} style={{ width: 170 }} />
          <button className="btn btn-outline btn-sm" onClick={() => setMonth((m) => shiftMonth(m, 1))} aria-label="Next month"><ChevronRight size={15} /></button>
        </div>
      </div>

      <p style={{ color: 'var(--text-muted)', fontSize: 13, marginBottom: 16, maxWidth: 760, lineHeight: 1.5 }}>
        Overhead is the money set aside to cover every expense this month. Give each category a percentage or a fixed share, move unspent funds between categories, and top up with a loan or in-house funds when expenses run past it.
      </p>

      {loading && <p style={{ color: 'var(--text-muted)' }}>Loading…</p>}

      {!loading && data && (
        <>
          {data.shortfall > 0 && (
            <div className="finance-alert danger" role="alert">
              <AlertTriangle size={18} />
              <div style={{ flex: 1 }}>
                <strong>Overhead does not cover this month's expenses.</strong>{' '}
                Expenses are {fmt(data.totalSpent)} against {fmt(data.totalAvailable)} available, short by <strong>{fmt(data.shortfall)}</strong>.
              </div>
              {canManage && (
                <div className="finance-alert-actions">
                  <button className="btn btn-sm btn-danger" onClick={() => openDialog('LOAN')}><Landmark size={14} /> Take a loan</button>
                  <button className="btn btn-sm btn-outline" onClick={() => openDialog('INTERNAL')}><HandCoins size={14} /> Use in-house funds</button>
                </div>
              )}
            </div>
          )}
          {data.overAllocated && (
            <div className="finance-alert warning" role="alert">
              <AlertTriangle size={18} />
              <div>Allocations add up to {fmt(data.totalAllocated)}, more than the base overhead of {fmt(data.amount)}.</div>
            </div>
          )}
          {overspent.length > 0 && (
            <div className="finance-alert warning" role="alert">
              <AlertTriangle size={18} />
              <div style={{ flex: 1 }}>
                Over budget: {overspent.map((r) => `${r.categoryName} (${fmt(r.spent - r.available)} over)`).join(', ')}.
              </div>
              {canManage && (
                <div className="finance-alert-actions">
                  <button className="btn btn-sm btn-outline" onClick={() => openDialog('transfer', { toCategoryId: String(overspent[0].categoryId), amount: String(Math.round((overspent[0].spent - overspent[0].available) * 100) / 100) })}>
                    <ArrowRightLeft size={14} /> Move funds
                  </button>
                </div>
              )}
            </div>
          )}

          <div className="card" style={{ padding: 16, marginBottom: 18 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-end' }}>
              <div className="form-group" style={{ marginBottom: 0, minWidth: 180 }}>
                <label>Overhead for {monthLabel(month)}</label>
                <input type="number" inputMode="decimal" min="0" step="0.01" value={baseAmount} onChange={(e) => setBaseAmount(e.target.value)} disabled={!canManage} placeholder="0.00" />
              </div>
              <div className="form-group" style={{ marginBottom: 0, flex: 1, minWidth: 180 }}>
                <label>Note</label>
                <input value={baseNote} onChange={(e) => setBaseNote(e.target.value)} disabled={!canManage} placeholder="Optional" />
              </div>
              {canManage && <button className="btn btn-primary" onClick={saveBase}>{data.configured ? 'Update' : 'Set overhead'}</button>}
            </div>
            {canManage && !data.configured && (
              <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 10, fontSize: 13, color: 'var(--text-muted)' }}>
                <input type="checkbox" checked={copyLast} onChange={(e) => setCopyLast(e.target.checked)} style={{ width: 'auto' }} />
                Start with {monthLabel(shiftMonth(month, -1))}'s allocations
              </label>
            )}
            {!data.configured && (
              <p style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 10 }}>
                No overhead is set for this month yet, so no budget alerts are raised for it.
              </p>
            )}
          </div>

          <ReportStats
            items={[
              { label: 'Base overhead', value: fmt(data.amount) },
              { label: 'Loans', value: fmt(data.loanFunding), sub: loansOwed > 0 ? `${fmt(loansOwed)} still owed (all months)` : null },
              { label: 'In-house funds', value: fmt(data.inHouseFunding) },
              { label: 'Total available', value: fmt(data.totalAvailable) },
              { label: 'Spent', value: fmt(data.totalSpent), tone: 'warning' },
              {
                label: data.shortfall > 0 ? 'Short by' : 'Left',
                value: fmt(data.shortfall > 0 ? data.shortfall : data.remaining),
                color: data.shortfall > 0 ? 'var(--danger)' : 'var(--success)',
              },
            ]}
          />

          <div className="section-header" style={{ marginTop: 8 }}>
            <h3 style={{ margin: 0 }}>Categories</h3>
            {canManage && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button className="btn btn-outline btn-sm" onClick={() => openDialog('transfer')}><ArrowRightLeft size={14} /> Move funds</button>
                <button className="btn btn-outline btn-sm" onClick={() => openDialog('LOAN')}><Landmark size={14} /> Take a loan</button>
                <button className="btn btn-outline btn-sm" onClick={() => openDialog('INTERNAL')}><HandCoins size={14} /> In-house funds</button>
                <button className="btn btn-primary btn-sm" onClick={saveAllocations} disabled={!dirty}>Save allocations</button>
              </div>
            )}
          </div>
          {dirty && (
            <p style={{ fontSize: 12.5, color: percentTotal > 100 ? 'var(--danger)' : 'var(--text-muted)', marginBottom: 8 }}>
              Unsaved changes. Allocations come to {fmt(previewTotal)} of {fmt(Number(baseAmount) || 0)}
              {percentTotal > 0 ? ` (${percentTotal}% in percentages)` : ''}.
            </p>
          )}

          <div className="table-container">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Category</th>
                  <th>Share</th>
                  <th style={{ textAlign: 'right' }}>Allocated</th>
                  <th style={{ textAlign: 'right' }}>Moved</th>
                  <th style={{ textAlign: 'right' }}>Funded</th>
                  <th style={{ textAlign: 'right' }}>Available</th>
                  <th style={{ textAlign: 'right' }}>Spent</th>
                  <th style={{ minWidth: 150 }}>Used</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const a = draft[r.categoryId] || { mode: 'NONE', value: '' }
                  const pct = r.available > 0 ? Math.min(100, (r.spent / r.available) * 100) : (r.spent > 0 ? 100 : 0)
                  const moved = r.transfersIn - r.transfersOut
                  return (
                    <tr key={r.categoryId}>
                      <td style={{ fontWeight: 600 }}>
                        {r.categoryName}
                        {r.isDefault && <span className="badge badge-info" style={{ marginLeft: 6, fontSize: 10 }}>Default</span>}
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                          <select className="cell-input" value={a.mode} onChange={(e) => setAlloc(r.categoryId, { mode: e.target.value })} disabled={!canManage} style={{ width: 88 }}>
                            <option value="NONE">None</option>
                            <option value="PERCENT">%</option>
                            <option value="FIXED">Fixed</option>
                          </select>
                          {a.mode !== 'NONE' && (
                            <input
                              className="cell-input"
                              type="number" inputMode="decimal" min="0" step="0.01"
                              value={a.value}
                              onChange={(e) => setAlloc(r.categoryId, { value: e.target.value })}
                              disabled={!canManage}
                              style={{ width: 96 }}
                              aria-label={`${r.categoryName} ${a.mode === 'PERCENT' ? 'percentage' : 'amount'}`}
                            />
                          )}
                        </div>
                      </td>
                      <td style={{ textAlign: 'right' }}>{fmt(dirty ? previewAllocated[r.categoryId] || 0 : r.allocated)}</td>
                      <td style={{ textAlign: 'right', color: moved === 0 ? 'var(--text-muted)' : moved > 0 ? 'var(--success)' : 'var(--danger)' }}>
                        {moved === 0 ? '—' : `${moved > 0 ? '+' : '-'}${fmt(Math.abs(moved))}`}
                      </td>
                      <td style={{ textAlign: 'right', color: r.funded ? 'var(--text)' : 'var(--text-muted)' }}>{r.funded ? fmt(r.funded) : '—'}</td>
                      <td style={{ textAlign: 'right', fontWeight: 700 }}>{r.budgeted ? fmt(r.available) : '—'}</td>
                      <td style={{ textAlign: 'right', fontWeight: 700, color: r.overspent ? 'var(--danger)' : undefined }}>{fmt(r.spent)}</td>
                      <td>
                        {r.budgeted ? (
                          <div className="budget-bar" title={`${fmt(r.remaining)} left`}>
                            <div className={`budget-bar-fill${r.overspent ? ' over' : pct > 85 ? ' near' : ''}`} style={{ width: `${pct}%` }} />
                          </div>
                        ) : (
                          <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>From unallocated pool</span>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
              <tfoot>
                <tr style={{ fontWeight: 700 }}>
                  <td colSpan={2}>Unallocated pool</td>
                  <td style={{ textAlign: 'right' }}>{fmt(data.unallocated)}</td>
                  <td colSpan={2} />
                  <td style={{ textAlign: 'right' }}>{fmt(data.unallocated)}</td>
                  <td style={{ textAlign: 'right', color: data.unbudgetedSpent > data.unallocated + 0.009 ? 'var(--danger)' : undefined }}>{fmt(data.unbudgetedSpent)}</td>
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>

          <div className="overhead-lists">
            <div>
              <h3 style={{ margin: '20px 0 10px' }}>Loans and in-house funds</h3>
              {data.fundings.length === 0 ? (
                <p style={{ fontSize: 13, color: 'var(--text-muted)' }}>None this month.</p>
              ) : (
                <div className="table-container">
                  <table className="data-table">
                    <thead><tr><th>Date</th><th>Type</th><th>From</th><th>For</th><th style={{ textAlign: 'right' }}>Amount</th><th style={{ textAlign: 'right' }}>Owed</th>{canManage && <th />}</tr></thead>
                    <tbody>
                      {data.fundings.map((f) => (
                        <tr key={f.id}>
                          <td style={{ fontSize: 13, color: 'var(--text-muted)' }}>{fmtDate(f.date)}</td>
                          <td><span className={`badge ${f.kind === 'LOAN' ? 'badge-warning' : 'badge-info'}`}>{f.kind === 'LOAN' ? 'Loan' : 'In-house'}</span></td>
                          <td style={{ fontWeight: 600 }}>{f.source}{f.note && <div style={{ fontSize: 12, fontWeight: 400, color: 'var(--text-muted)' }}>{f.note}</div>}</td>
                          <td style={{ color: 'var(--text-muted)' }}>{f.categoryName || 'Whole month'}</td>
                          <td style={{ textAlign: 'right', fontWeight: 700 }}>{fmt(f.amount)}</td>
                          <td style={{ textAlign: 'right', color: f.outstanding > 0 ? 'var(--danger)' : 'var(--text-muted)' }}>
                            {f.kind === 'LOAN' ? (f.outstanding > 0 ? fmt(f.outstanding) : 'Repaid') : '—'}
                          </td>
                          {canManage && (
                            <td>
                              <div className="action-group">
                                {f.kind === 'LOAN' && f.outstanding > 0 && (
                                  <button className="btn btn-sm btn-outline" onClick={() => { setSaveError(''); setForm({ amount: String(f.outstanding) }); setDialog({ repay: f }) }}>Repay</button>
                                )}
                                {isAdmin && <button className="icon-btn danger" title="Delete" onClick={() => deleteFunding(f)}><Trash2 size={13} /></button>}
                              </div>
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
            <div>
              <h3 style={{ margin: '20px 0 10px' }}>Funds moved between categories</h3>
              {data.transfers.length === 0 ? (
                <p style={{ fontSize: 13, color: 'var(--text-muted)' }}>None this month.</p>
              ) : (
                <div className="table-container">
                  <table className="data-table">
                    <thead><tr><th>Date</th><th>From</th><th>To</th><th style={{ textAlign: 'right' }}>Amount</th><th>By</th>{canManage && <th />}</tr></thead>
                    <tbody>
                      {data.transfers.map((t) => (
                        <tr key={t.id}>
                          <td style={{ fontSize: 13, color: 'var(--text-muted)' }}>{fmtDate(t.date)}</td>
                          <td>{t.fromCategoryName}</td>
                          <td>{t.toCategoryName}</td>
                          <td style={{ textAlign: 'right', fontWeight: 700 }}>{fmt(t.amount)}</td>
                          <td style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>{t.createdByName || '—'}</td>
                          {canManage && (
                            <td><button className="icon-btn primary" title="Undo" onClick={() => undoTransfer(t)}><Undo2 size={13} /></button></td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {dialog && (
        <Modal
          title={
            dialog === 'transfer' ? 'Move funds between categories'
              : dialog === 'LOAN' ? 'Take a loan'
                : dialog === 'INTERNAL' ? 'Add in-house funds'
                  : `Repay loan from ${dialog.repay.source}`
          }
          onClose={() => setDialog(null)}
          footer={<><button className="btn btn-outline" onClick={() => setDialog(null)} disabled={saving}>Cancel</button><SaveBtn loading={saving} onClick={submitDialog}>{dialog?.repay ? 'Record repayment' : 'Save'}</SaveBtn></>}
        >
          {dialog === 'transfer' && (
            <>
              <div className="form-row">
                <div className="form-group">
                  <label>From *</label>
                  <select value={form.fromCategoryId} onChange={set('fromCategoryId')}>
                    <option value="">Choose category</option>
                    {rows.filter((r) => r.budgeted && r.remaining > 0).map((r) => (
                      <option key={r.categoryId} value={r.categoryId}>{r.categoryName} ({fmt(r.remaining)} unspent)</option>
                    ))}
                  </select>
                </div>
                <div className="form-group">
                  <label>To *</label>
                  <select value={form.toCategoryId} onChange={set('toCategoryId')}>
                    <option value="">Choose category</option>
                    {rows.map((r) => <option key={r.categoryId} value={r.categoryId}>{r.categoryName}</option>)}
                  </select>
                </div>
              </div>
              <div className="form-row">
                <div className="form-group"><label>Amount *</label><input type="number" inputMode="decimal" min="0" step="0.01" value={form.amount} onChange={set('amount')} placeholder="0.00" /></div>
                <div className="form-group"><label>Note</label><input value={form.note} onChange={set('note')} placeholder="Optional" /></div>
              </div>
            </>
          )}
          {(dialog === 'LOAN' || dialog === 'INTERNAL') && (
            <>
              <p style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 12, lineHeight: 1.5 }}>
                {dialog === 'LOAN'
                  ? 'Record money borrowed from outside the business to cover this month. You can record repayments later.'
                  : 'Record money moved in from one of the business\'s own accounts to cover this month.'}
              </p>
              <div className="form-row">
                <div className="form-group">
                  <label>{dialog === 'LOAN' ? 'Lender *' : 'From account *'}</label>
                  <input value={form.source} onChange={set('source')} list={dialog === 'INTERNAL' ? 'inhouse-sources' : undefined} placeholder={dialog === 'LOAN' ? 'Bank, person or company' : 'Account name'} autoFocus />
                  {dialog === 'INTERNAL' && (
                    <datalist id="inhouse-sources">{IN_HOUSE_SOURCES.map((s) => <option key={s} value={s} />)}</datalist>
                  )}
                </div>
                <div className="form-group"><label>Amount *</label><input type="number" inputMode="decimal" min="0" step="0.01" value={form.amount} onChange={set('amount')} placeholder="0.00" /></div>
              </div>
              <div className="form-row">
                <div className="form-group">
                  <label>For</label>
                  <select value={form.categoryId} onChange={set('categoryId')}>
                    <option value="">Whole month (unallocated pool)</option>
                    {rows.map((r) => <option key={r.categoryId} value={r.categoryId}>{r.categoryName}</option>)}
                  </select>
                </div>
                <div className="form-group"><label>Note</label><input value={form.note} onChange={set('note')} placeholder="Optional" /></div>
              </div>
            </>
          )}
          {dialog?.repay && (
            <>
              <p style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 12 }}>
                {fmt(dialog.repay.outstanding)} of {fmt(dialog.repay.amount)} is still owed.
              </p>
              <div className="form-group"><label>Amount repaid *</label><input type="number" inputMode="decimal" min="0" step="0.01" value={form.amount} onChange={set('amount')} autoFocus /></div>
            </>
          )}
          {saveError && <div className="error-message">{saveError}</div>}
        </Modal>
      )}
    </div>
  )
}
