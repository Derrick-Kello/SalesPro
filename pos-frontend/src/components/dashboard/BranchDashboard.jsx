import { useEffect, useState } from 'react'
import { api } from '../../api/client'
import { useBranch } from '../../context/BranchContext'
import { useCurrency } from '../../context/CurrencyContext'
import { usePermissions } from '../../context/PermissionContext'
import { useAlert } from '../../context/AlertContext'
import { useTabRefresh } from '../../hooks/useTabRefresh'
import { useMediaQuery } from '../../hooks/useMediaQuery'
import Modal from '../Modal'
import { SaveBtn } from '../LoadingRow'
import { useAsync } from '../../hooks/useAsync'
import { ReportStats, TOTAL_ROW_STYLE } from './reportUi'
import {
  ComposedChart, Bar, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, Legend,
} from 'recharts'
import { ChevronLeft, ChevronRight, RefreshCw, Target, ArrowLeft, Award } from 'lucide-react'

const COMPACT_QUERY = '(max-width: 640px)'
const num = (n) => Number(n) || 0

const thisMonth = () => new Date().toISOString().slice(0, 7)
function shiftMonth(m, delta) {
  const [y, mo] = m.split('-').map(Number)
  return new Date(Date.UTC(y, mo - 1 + delta, 1)).toISOString().slice(0, 7)
}
function monthLabel(m) {
  const [y, mo] = m.split('-').map(Number)
  return new Date(Date.UTC(y, mo - 1, 1)).toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' })
}

const STATUS = {
  REACHED:   { label: 'Target reached', badge: 'badge-success' },
  ON_TRACK:  { label: 'On track',       badge: 'badge-info' },
  BEHIND:    { label: 'Behind',         badge: 'badge-warning' },
  MISSED:    { label: 'Missed',         badge: 'badge-danger' },
  NO_TARGET: { label: 'No target set',  badge: 'badge-purple' },
}

function StatusBadge({ status }) {
  const s = STATUS[status] || STATUS.NO_TARGET
  return <span className={`badge ${s.badge}`}>{s.label}</span>
}

/** A thin bar filled to `value` percent. Past 100 it stays full. */
function ProgressBar({ value, color = 'var(--primary)' }) {
  const width = Math.max(0, Math.min(100, num(value)))
  return (
    <div style={{ height: 8, borderRadius: 999, background: 'var(--border)', overflow: 'hidden' }}>
      <div style={{ width: `${width}%`, height: '100%', background: color, borderRadius: 999 }} />
    </div>
  )
}

const progressColor = (p) => (p == null ? 'var(--border2)' : p >= 100 ? 'var(--success)' : p >= 50 ? 'var(--primary)' : 'var(--warning)')

/** One target with how far the branch has come towards it. */
function TargetCard({ title, achieved, target, progress, remaining, fmt, footer }) {
  return (
    <div className="card" style={{ padding: 18 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, marginBottom: 6 }}>
        <h3 style={{ margin: 0, fontSize: 15 }}>{title}</h3>
        <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>
          {target > 0 ? `${num(progress).toFixed(1)}%` : 'No target'}
        </span>
      </div>
      <div style={{ fontSize: 24, fontWeight: 700, marginBottom: 4 }}>{fmt(achieved)}</div>
      <div style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 10 }}>
        {target > 0 ? <>of {fmt(target)} · {remaining > 0 ? `${fmt(remaining)} to go` : 'reached'}</> : 'Set a budget to track this'}
      </div>
      <ProgressBar value={progress} color={progressColor(target > 0 ? progress : null)} />
      {footer && <div style={{ fontSize: 12.5, color: 'var(--text-muted)', marginTop: 10, lineHeight: 1.45 }}>{footer}</div>}
    </div>
  )
}

function BudgetEditor({ month, onClose, onSaved }) {
  const { fmt } = useCurrency()
  const { showError, showSuccess } = useAlert()
  const [rows, setRows] = useState(null)
  const [saving, saveError, runSave] = useAsync()

  async function load(m) {
    const data = await api.get(`/branch-dashboard/budgets?month=${m}`)
    return data.budgets.map((b) => ({
      ...b,
      overheadTarget: b.overheadTarget ? String(b.overheadTarget) : '',
      salesTarget: b.salesTarget ? String(b.salesTarget) : '',
      note: b.note || '',
    }))
  }

  useEffect(() => {
    load(month).then(setRows).catch((err) => { showError(err.message); onClose() })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month])

  async function copyLastMonth() {
    try {
      const last = await load(shiftMonth(month, -1))
      if (!last.some((b) => b.set)) { showError(`No budgets were set for ${monthLabel(shiftMonth(month, -1))}`); return }
      const byId = Object.fromEntries(last.map((b) => [b.branchId, b]))
      setRows((rs) => rs.map((r) => (byId[r.branchId]?.set
        ? { ...r, overheadTarget: byId[r.branchId].overheadTarget, salesTarget: byId[r.branchId].salesTarget }
        : r)))
    } catch (err) { showError(err.message) }
  }

  const set = (branchId, patch) => setRows((rs) => rs.map((r) => (r.branchId === branchId ? { ...r, ...patch } : r)))

  async function save() {
    await runSave(async () => {
      await api.put(`/branch-dashboard/budgets/${month}`, {
        budgets: rows.map((r) => ({
          branchId: r.branchId,
          overheadTarget: Number(r.overheadTarget) || 0,
          salesTarget: Number(r.salesTarget) || 0,
          note: r.note,
        })),
      })
      showSuccess(`Budgets for ${monthLabel(month)} saved`)
      onSaved()
    })
  }

  const totalOverhead = (rows || []).reduce((s, r) => s + num(r.overheadTarget), 0)
  const totalSales = (rows || []).reduce((s, r) => s + num(r.salesTarget), 0)

  return (
    <Modal
      title={`Branch budgets · ${monthLabel(month)}`}
      size="lg"
      onClose={onClose}
      footer={<>
        <button className="btn btn-outline" onClick={copyLastMonth} disabled={saving || !rows} style={{ marginRight: 'auto' }}>Copy last month</button>
        <button className="btn btn-outline" onClick={onClose} disabled={saving}>Cancel</button>
        <SaveBtn loading={saving} onClick={save} />
      </>}
    >
      <p style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 0 }}>
        <strong>Overhead target</strong> is what the branch must bring in this month to pay its own running costs (rent, salaries, utilities).{' '}
        <strong>Sales target</strong> is what it should sell. Leave both empty to clear a branch&apos;s budget.
      </p>
      {!rows ? (
        <div style={{ padding: 24, color: 'var(--text-muted)' }}>Loading…</div>
      ) : (
        <div className="table-container">
          <table className="data-table">
            <thead>
              <tr>
                <th>Branch</th>
                <th style={{ textAlign: 'right' }}>Overhead target</th>
                <th style={{ textAlign: 'right' }}>Sales target</th>
                <th>Note</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.branchId}>
                  <td style={{ fontWeight: 600 }}>{r.branchName}</td>
                  <td style={{ textAlign: 'right' }}>
                    <input type="number" min="0" step="0.01" value={r.overheadTarget} placeholder="0.00"
                      onChange={(e) => set(r.branchId, { overheadTarget: e.target.value })} style={{ maxWidth: 140, textAlign: 'right' }} />
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    <input type="number" min="0" step="0.01" value={r.salesTarget} placeholder="0.00"
                      onChange={(e) => set(r.branchId, { salesTarget: e.target.value })} style={{ maxWidth: 140, textAlign: 'right' }} />
                  </td>
                  <td>
                    <input value={r.note || ''} placeholder="Optional"
                      onChange={(e) => set(r.branchId, { note: e.target.value })} />
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr style={TOTAL_ROW_STYLE}>
                <td>Total</td>
                <td style={{ textAlign: 'right' }}>{fmt(totalOverhead)}</td>
                <td style={{ textAlign: 'right' }}>{fmt(totalSales)}</td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      {saveError && <div className="error-message">{saveError}</div>}
    </Modal>
  )
}

function BranchTable({ rows, totals, fmt, onOpen }) {
  return (
    <div className="table-container">
      <table className="data-table">
        <thead>
          <tr>
            <th>Branch</th>
            <th style={{ textAlign: 'right' }}>Sales</th>
            <th style={{ minWidth: 150 }}>Sales target</th>
            <th style={{ textAlign: 'right' }}>Overhead in</th>
            <th style={{ minWidth: 150 }}>Overhead target</th>
            <th style={{ textAlign: 'right' }}>Expenses</th>
            <th style={{ textAlign: 'right' }}>Overhead balance</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.branchId} onClick={() => onOpen(r.branchId)} style={{ cursor: 'pointer' }} title="Open this branch">
              <td style={{ fontWeight: 600 }}>{r.branchName}</td>
              <td style={{ textAlign: 'right', fontWeight: 600 }}>{fmt(r.sales)}</td>
              <td>
                {r.salesTarget > 0 ? (
                  <>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 4 }}>{num(r.salesProgress).toFixed(0)}% of {fmt(r.salesTarget)}</div>
                    <ProgressBar value={r.salesProgress} color={progressColor(r.salesProgress)} />
                  </>
                ) : <span style={{ color: 'var(--text-light)' }}>Not set</span>}
              </td>
              <td style={{ textAlign: 'right' }}>{fmt(r.overheadCollected)}</td>
              <td>
                {r.overheadTarget > 0 ? (
                  <>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 4 }}>{num(r.overheadProgress).toFixed(0)}% of {fmt(r.overheadTarget)}</div>
                    <ProgressBar value={r.overheadProgress} color={progressColor(r.overheadProgress)} />
                  </>
                ) : <span style={{ color: 'var(--text-light)' }}>Not set</span>}
              </td>
              <td style={{ textAlign: 'right' }}>{fmt(r.expenses)}</td>
              <td style={{ textAlign: 'right', fontWeight: 700, color: r.overheadBalance < 0 ? 'var(--danger)' : 'var(--success)' }}>{fmt(r.overheadBalance)}</td>
              <td><StatusBadge status={r.status} /></td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr style={TOTAL_ROW_STYLE}>
            <td>Total</td>
            <td style={{ textAlign: 'right' }}>{fmt(totals.sales)}</td>
            <td>{totals.salesTarget > 0 ? `${num(totals.salesProgress).toFixed(0)}% of ${fmt(totals.salesTarget)}` : ''}</td>
            <td style={{ textAlign: 'right' }}>{fmt(totals.overheadCollected)}</td>
            <td>{totals.overheadTarget > 0 ? `${num(totals.overheadProgress).toFixed(0)}% of ${fmt(totals.overheadTarget)}` : ''}</td>
            <td style={{ textAlign: 'right' }}>{fmt(totals.expenses)}</td>
            <td style={{ textAlign: 'right' }}>{fmt(totals.overheadBalance)}</td>
            <td />
          </tr>
        </tfoot>
      </table>
    </div>
  )
}

function BranchDetail({ row, detail, calendar, fmt, compact }) {
  const pctText = (p) => (p == null ? '—' : `${p > 0 ? '+' : ''}${num(p).toFixed(1)}%`)
  const daily = (detail?.daily || []).map((d) => ({ ...d, label: String(Number(d.day.slice(8))) }))

  return (
    <>
      <div className="overview-charts" style={{ marginBottom: 20 }}>
        <TargetCard
          title="Sales target"
          achieved={row.sales}
          target={row.salesTarget}
          progress={row.salesProgress}
          remaining={row.salesRemaining}
          fmt={fmt}
          footer={row.salesTarget > 0 && calendar.daysLeft > 0 && row.salesRemaining > 0
            ? <>Sell <strong>{fmt(row.dailySalesNeeded)}</strong> a day for the next {calendar.daysLeft} day{calendar.daysLeft === 1 ? '' : 's'} to reach it. <StatusBadge status={row.status} /></>
            : <StatusBadge status={row.status} />}
        />
        <TargetCard
          title="Overhead target"
          achieved={row.overheadCollected}
          target={row.overheadTarget}
          progress={row.overheadProgress}
          remaining={row.overheadRemaining}
          fmt={fmt}
          footer={row.salesNeededForOverhead != null
            ? <>Each sale brings in about {num(row.overheadRate).toFixed(1)}% as overhead, so the branch needs <strong>{fmt(row.salesNeededForOverhead)}</strong> in sales this month to cover its overhead target.</>
            : row.overheadTarget > 0 ? 'No sales yet this month, so there is no overhead rate to work from.' : null}
        />
      </div>

      <ReportStats
        items={[
          {
            label: 'Overhead balance (in − expenses)',
            value: fmt(row.overheadBalance),
            color: row.overheadBalance < 0 ? 'var(--danger)' : 'var(--success)',
            sub: row.overheadBalance < 0 ? 'Not covering its own costs' : 'Covering its own costs',
          },
          {
            label: 'Expenses this month',
            value: fmt(row.expenses),
            sub: row.expensesOfBudget != null ? `${num(row.expensesOfBudget).toFixed(0)}% of overhead target` : null,
          },
          { label: 'Projected month end', value: fmt(row.projectedSales), sub: calendar.isPast ? 'Month closed' : `At ${fmt(row.avgDailySales)} a day` },
          { label: 'Days left', value: calendar.daysLeft, sub: `of ${calendar.daysInMonth}` },
          { label: 'Transactions', value: row.transactions, sub: `${row.itemsSold} items · ${fmt(row.avgSale)} average` },
          { label: 'vs last month', value: pctText(row.salesChange), sub: `${fmt(row.lastMonthSales)} last month`, color: row.salesChange == null ? undefined : row.salesChange >= 0 ? 'var(--success)' : 'var(--danger)' },
        ]}
      />

      <div className="card overview-panel" style={{ marginBottom: 20 }}>
        <div className="overview-panel-head"><h3>Sales this month against the target pace</h3></div>
        <ResponsiveContainer width="100%" height={compact ? 200 : 260}>
          <ComposedChart data={daily} margin={{ top: 4, right: 8, left: -6, bottom: 0 }}>
            <XAxis dataKey="label" tick={{ fontSize: 11 }} interval={compact ? 4 : 1} />
            <YAxis tickFormatter={(v) => Number(v).toLocaleString('en-US')} tick={{ fontSize: 11 }} />
            <Tooltip formatter={(v) => (v == null ? '—' : fmt(v))} labelFormatter={(l) => `Day ${l}`} />
            <Legend wrapperStyle={{ fontSize: 12 }} />
            <Bar dataKey="sales" name="Daily sales" fill="var(--primary)" radius={[3, 3, 0, 0]} />
            <Line dataKey="cumulative" name="Sold so far" stroke="var(--success)" strokeWidth={2} dot={false} connectNulls={false} />
            {row.salesTarget > 0 && (
              <Line dataKey="targetPace" name="Target pace" stroke="var(--warning)" strokeDasharray="5 4" strokeWidth={2} dot={false} />
            )}
          </ComposedChart>
        </ResponsiveContainer>
      </div>

      <div className="overview-charts">
        <div className="card overview-panel">
          <div className="overview-panel-head"><h3>Expenses by category</h3></div>
          {detail?.expensesByCategory?.length ? detail.expensesByCategory.map((c) => (
            <div key={c.categoryId} className="list-item">
              <span className="list-item-name">{c.categoryName} <span style={{ color: 'var(--text-light)', fontSize: 12 }}>({c.count})</span></span>
              <span className="list-item-value">{fmt(c.amount)}</span>
            </div>
          )) : <p style={{ color: 'var(--text-muted)', fontSize: 13 }}>No expenses this month.</p>}
        </div>
        <div className="card overview-panel">
          <div className="overview-panel-head"><h3>Top products this month</h3></div>
          {detail?.topProducts?.length ? detail.topProducts.map((p, i) => (
            <div key={p.id} className="list-item">
              <span style={{ fontSize: 12, color: 'var(--text-light)', marginRight: 8 }}>#{i + 1}</span>
              <span className="list-item-name">{p.name}</span>
              <span className="list-item-value">{fmt(p.revenue)} <span style={{ color: 'var(--text-light)', fontSize: 12 }}>· {p.qty} sold</span></span>
            </div>
          )) : <p style={{ color: 'var(--text-muted)', fontSize: 13 }}>No sales this month.</p>}
        </div>
      </div>
    </>
  )
}

/** The signed-in person's own commission: how much they have sold and how close they are. */
function MyCommission({ me, fmt, month }) {
  const color = me.qualified ? 'var(--success)' : me.progress >= 50 ? 'var(--primary)' : 'var(--warning)'
  return (
    <div className="card" style={{ padding: 18, marginBottom: 20, borderTop: `3px solid ${color}` }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, flexWrap: 'wrap', marginBottom: 8 }}>
        <h3 style={{ margin: 0, fontSize: 15, display: 'flex', alignItems: 'center', gap: 6 }}>
          <Award size={16} strokeWidth={2} /> My commission · {monthLabel(month)}
        </h3>
        <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>{me.rate}% once you sell {fmt(me.target)}</span>
      </div>
      <div style={{ display: 'flex', gap: 28, flexWrap: 'wrap', marginBottom: 10 }}>
        <div>
          <div className="stat-label">Commission earned</div>
          <div style={{ fontSize: 24, fontWeight: 700, color: me.qualified ? 'var(--success)' : undefined }}>{fmt(me.earned)}</div>
        </div>
        <div>
          <div className="stat-label">My sales this month</div>
          <div style={{ fontSize: 24, fontWeight: 700 }}>{fmt(me.sales)}</div>
        </div>
      </div>
      <ProgressBar value={me.progress} color={color} />
      <div style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 8 }}>
        {me.qualified
          ? <>Target reached. You earn {me.rate}% of every sale you make this month.</>
          : <>Sell <strong>{fmt(me.remaining)}</strong> more to unlock at least <strong>{fmt(me.atTarget)}</strong> in commission ({num(me.progress).toFixed(0)}% of the way).</>}
      </div>
    </div>
  )
}

/** Everyone's commission for the month, for the people who pay it out. */
function TeamCommission({ team, totalEarned, fmt }) {
  if (!team.length) return null
  return (
    <div className="card overview-panel" style={{ marginTop: 20 }}>
      <div className="overview-panel-head">
        <h3>Staff commission</h3>
        <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>Total to pay {fmt(totalEarned)}</span>
      </div>
      <div className="table-container">
        <table className="data-table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Role</th>
              <th style={{ textAlign: 'right' }}>Sales</th>
              <th style={{ minWidth: 160 }}>Target</th>
              <th style={{ textAlign: 'right' }}>Commission</th>
            </tr>
          </thead>
          <tbody>
            {team.map((t) => (
              <tr key={t.userId}>
                <td style={{ fontWeight: 600 }}>
                  {t.name}
                  {t.branchName && <div style={{ fontSize: 12, color: 'var(--text-light)', fontWeight: 400 }}>{t.branchName}</div>}
                </td>
                <td style={{ color: 'var(--text-muted)' }}>{t.role.replace(/_/g, ' ').toLowerCase()}</td>
                <td style={{ textAlign: 'right' }}>{fmt(t.sales)}</td>
                <td>
                  {t.hasRule ? (
                    <>
                      <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 4 }}>{num(t.progress).toFixed(0)}% of {fmt(t.target)} · {t.rate}%</div>
                      <ProgressBar value={t.progress} color={t.qualified ? 'var(--success)' : progressColor(t.progress)} />
                    </>
                  ) : <span style={{ color: 'var(--text-light)' }}>No rule for this role</span>}
                </td>
                <td style={{ textAlign: 'right', fontWeight: 700, color: t.qualified ? 'var(--success)' : 'var(--text-muted)' }}>{fmt(t.earned)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function CommissionRulesEditor({ onClose, onSaved }) {
  const { showError, showSuccess } = useAlert()
  const [rows, setRows] = useState(null)
  const [saving, saveError, runSave] = useAsync()

  useEffect(() => {
    api.get('/branch-dashboard/commission/rules')
      .then((d) => setRows(d.rules.map((r) => ({ ...r, target: r.set ? String(r.target) : '', rate: r.set ? String(r.rate) : '' }))))
      .catch((err) => { showError(err.message); onClose() })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const set = (role, patch) => setRows((rs) => rs.map((r) => (r.role === role ? { ...r, ...patch } : r)))

  async function save() {
    await runSave(async () => {
      await api.put('/branch-dashboard/commission/rules', {
        rules: rows.map((r) => ({ role: r.role, target: Number(r.target) || 0, rate: Number(r.rate) || 0 })),
      })
      showSuccess('Commission rules saved')
      onSaved()
    })
  }

  return (
    <Modal
      title="Commission rules"
      size="lg"
      onClose={onClose}
      footer={<>
        <button className="btn btn-outline" onClick={onClose} disabled={saving}>Cancel</button>
        <SaveBtn loading={saving} onClick={save} />
      </>}
    >
      <p style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 0 }}>
        Each month, anyone whose own sales reach their role&apos;s target earns the commission on <strong>all</strong> their sales that month.
        For example, a 20,000 target at 2%: selling 25,000 earns 500, selling 19,000 earns nothing. Leave the commission empty for roles that earn none.
      </p>
      {!rows ? (
        <div style={{ padding: 24, color: 'var(--text-muted)' }}>Loading…</div>
      ) : (
        <div className="table-container">
          <table className="data-table">
            <thead>
              <tr>
                <th>Role</th>
                <th style={{ textAlign: 'right' }}>Monthly sales target</th>
                <th style={{ textAlign: 'right' }}>Commission %</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.role}>
                  <td style={{ fontWeight: 600 }}>{r.label}</td>
                  <td style={{ textAlign: 'right' }}>
                    <input type="number" min="0" step="0.01" value={r.target} placeholder="0.00"
                      onChange={(e) => set(r.role, { target: e.target.value })} style={{ maxWidth: 160, textAlign: 'right' }} />
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    <input type="number" min="0" max="100" step="0.1" value={r.rate} placeholder="0"
                      onChange={(e) => set(r.role, { rate: e.target.value })} style={{ maxWidth: 100, textAlign: 'right' }} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {saveError && <div className="error-message">{saveError}</div>}
    </Modal>
  )
}

/**
 * Branch dashboard: each branch's month against the overhead and sales
 * targets set for it. With several branches in view it lists them all;
 * picking one opens its targets, pace and running costs.
 */
export default function BranchDashboard() {
  const { selectedBranchId } = useBranch()
  const { fmt } = useCurrency()
  const { can } = usePermissions()
  const { showError } = useAlert()
  const compact = useMediaQuery(COMPACT_QUERY)
  const canManage = can('branch_budgets.manage')
  const canCommission = can('commissions.manage')

  const [month, setMonth] = useState(thisMonth())
  const [branchId, setBranchId] = useState(selectedBranchId ? String(selectedBranchId) : '')
  const [branches, setBranches] = useState([])
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [editing, setEditing] = useState(false)
  const [editingRules, setEditingRules] = useState(false)
  const [commission, setCommission] = useState(null)

  useEffect(() => { setBranchId(selectedBranchId ? String(selectedBranchId) : '') }, [selectedBranchId])
  useEffect(() => {
    api.get('/branches?assignedOnly=true')
      .then((br) => setBranches(Array.isArray(br) ? br.filter((b) => b.isActive !== false) : []))
      .catch(() => setBranches([]))
  }, [])

  async function load(silent = false) {
    if (!silent) setLoading(true)
    try {
      const params = new URLSearchParams({ month })
      if (branchId) params.append('branchId', branchId)
      const [dash, comm] = await Promise.all([
        api.get(`/branch-dashboard?${params}`),
        api.get(`/branch-dashboard/commission?month=${month}`).catch(() => null),
      ])
      setData(dash)
      setCommission(comm)
    } catch (err) {
      showError(err.message)
    } finally {
      if (!silent) setLoading(false)
    }
  }

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load() }, [month, branchId])
  useTabRefresh('branch-dashboard', () => load(true))

  const withTarget = (key) => (data?.branches || []).filter((b) => b[key] > 0).length
  // With only some branches budgeted, the total target covers those branches alone.
  const targetSub = (key, progressKey) => {
    const n = withTarget(key)
    if (!n) return 'No targets set'
    const of = `${num(totals[progressKey]).toFixed(0)}% of ${fmt(totals[key])}`
    return n < data.branches.length ? `${of} · targets for ${n} of ${data.branches.length} branches` : of
  }
  const focus = data?.focusBranchId != null ? data.branches.find((b) => b.branchId === data.focusBranchId) : null
  const totals = data?.totals

  return (
    <div className="overview-page">
      <div className="overview-header" style={{ flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h2 style={{ margin: 0 }}>Branch Dashboard</h2>
          <div style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 4 }}>
            {focus ? focus.branchName : 'All branches'} · {monthLabel(month)}
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {branches.length > 1 && !selectedBranchId && (
            <select value={branchId} onChange={(e) => setBranchId(e.target.value)} style={{ minWidth: 150 }}>
              <option value="">All branches</option>
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          )}
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <button className="icon-btn" onClick={() => setMonth(shiftMonth(month, -1))} aria-label="Previous month"><ChevronLeft size={16} /></button>
            <input type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} style={{ width: 150 }} />
            <button className="icon-btn" onClick={() => setMonth(shiftMonth(month, 1))} aria-label="Next month"><ChevronRight size={16} /></button>
          </div>
          <button className="btn btn-outline btn-sm" onClick={() => load(true)} style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <RefreshCw size={13} strokeWidth={2} /> Refresh
          </button>
          {canCommission && (
            <button className="btn btn-outline btn-sm" onClick={() => setEditingRules(true)} style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <Award size={14} strokeWidth={2} /> Commission rules
            </button>
          )}
          {canManage && (
            <button className="btn btn-primary btn-sm" onClick={() => setEditing(true)} style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <Target size={14} strokeWidth={2} /> Set budgets
            </button>
          )}
        </div>
      </div>

      {loading && !data ? (
        <div style={{ padding: 32, color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 10 }}>
          <RefreshCw size={16} className="spin" /> Loading branch dashboard…
        </div>
      ) : !data?.branches?.length ? (
        <p style={{ color: 'var(--text-muted)' }}>No branches to show.</p>
      ) : (
        <>
          {commission?.me && <MyCommission me={commission.me} fmt={fmt} month={month} />}

          {focus && !focus.budgetSet && (
            <div role="note" style={{ border: '1px solid var(--warning)', background: 'var(--warning-light)', padding: '12px 14px', borderRadius: 10, marginBottom: 18, fontSize: 13.5 }}>
              No budget is set for {focus.branchName} in {monthLabel(month)}.{' '}
              {canManage ? 'Use Set budgets to give it an overhead and sales target.' : 'Ask an admin to set its overhead and sales targets.'}
            </div>
          )}

          {focus ? (
            <>
              {data.branches.length === 1 && branchId && branches.length > 1 && !selectedBranchId && (
                <button className="btn btn-outline btn-sm" onClick={() => setBranchId('')} style={{ display: 'flex', alignItems: 'center', gap: 5, marginBottom: 14 }}>
                  <ArrowLeft size={13} /> All branches
                </button>
              )}
              <BranchDetail row={focus} detail={data.detail} calendar={data.calendar} fmt={fmt} compact={compact} />
            </>
          ) : (
            <>
              <ReportStats
                items={[
                  { label: 'Sales', value: fmt(totals.sales), sub: targetSub('salesTarget', 'salesProgress') },
                  { label: 'Overhead brought in', value: fmt(totals.overheadCollected), sub: targetSub('overheadTarget', 'overheadProgress') },
                  { label: 'Expenses', value: fmt(totals.expenses) },
                  { label: 'Overhead balance', value: fmt(totals.overheadBalance), color: totals.overheadBalance < 0 ? 'var(--danger)' : 'var(--success)' },
                  {
                    label: 'Branches behind',
                    value: data.branches.filter((b) => b.status === 'BEHIND' || b.status === 'MISSED').length,
                    sub: `${data.branches.filter((b) => b.overheadBalance < 0).length} not covering their costs`,
                  },
                ]}
              />
              <p style={{ fontSize: 13, color: 'var(--text-muted)', margin: '0 0 10px' }}>
                Click a branch to see its targets, daily pace and running costs.
              </p>
              <BranchTable rows={data.branches} totals={totals} fmt={fmt} onOpen={(id) => setBranchId(String(id))} />
            </>
          )}
          {commission?.team && <TeamCommission team={commission.team} totalEarned={commission.totalEarned} fmt={fmt} />}
        </>
      )}

      {editingRules && (
        <CommissionRulesEditor onClose={() => setEditingRules(false)} onSaved={() => { setEditingRules(false); load(true) }} />
      )}

      {editing && (
        <BudgetEditor month={month} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); load(true) }} />
      )}
    </div>
  )
}
