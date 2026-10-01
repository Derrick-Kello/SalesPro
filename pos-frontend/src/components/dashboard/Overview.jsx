import { useEffect, useState, useCallback, useRef } from 'react'
import { api } from '../../api/client'
import { useBranch } from '../../context/BranchContext'
import { useCurrency } from '../../context/CurrencyContext'
import { usePermissions } from '../../context/PermissionContext'
import { OPEN_TAB_EVENT } from '../NotificationBell'
import {
  BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, Legend,
  PieChart, Pie, Cell,
} from 'recharts'
import { fmtDate } from '../../utils/dateFormat'
import { DollarSign, ShoppingBag, TrendingDown, AlertTriangle, RefreshCw, ChevronRight } from 'lucide-react'
import { statCardSizing } from './reportUi'

const PIE_COLORS = ['#0066CC','#28A745','#E07900','#D93025','#0891B2','#6366F1','#EC4899','#14B8A6']
const POLL_INTERVAL = 30_000 // 30 seconds
// Below this width the charts swap to list-style views that read at phone size.
const COMPACT_QUERY = '(max-width: 640px)'

// Each tile opens the page that holds its detail. The Dashboard listens for this
// event (the notification bell uses it too) and switches tabs.
const LINKS = {
  sales:    { tab: 'sales',           perm: 'sales.view' },
  expenses: { tab: 'expenses-all',    perm: 'expenses.view' },
  stock:    { tab: 'report-stock',    perm: 'reports.view' },
  report:   { tab: 'report-sales',    perm: 'reports.view' },
  payments: { tab: 'report-payments', perm: 'reports.view' },
}

const openTab = (tab) => window.dispatchEvent(new CustomEvent(OPEN_TAB_EVENT, { detail: tab }))

function useMediaQuery(query) {
  const [matches, setMatches] = useState(() => window.matchMedia?.(query).matches ?? false)
  useEffect(() => {
    const mql = window.matchMedia?.(query)
    if (!mql) return
    const onChange = (e) => setMatches(e.matches)
    setMatches(mql.matches)
    mql.addEventListener('change', onChange)
    return () => mql.removeEventListener('change', onChange)
  }, [query])
  return matches
}

/** Click and keyboard props for a tile that opens another tab, or nothing if the user can't go there. */
function linkProps(link, label) {
  if (!link) return {}
  const go = () => openTab(link.tab)
  return {
    role: 'link',
    tabIndex: 0,
    'aria-label': label,
    'data-link': '',
    onClick: go,
    onKeyDown: (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go() }
    },
  }
}

function StatCard({ icon: Icon, label, value, color, groupValues, link }) {
  return (
    <div
      className="stat-card"
      style={{ borderTop: `3px solid ${color}` }}
      {...statCardSizing(value, groupValues)}
      {...linkProps(link, `${label}: ${value}. Open details`)}
    >
      <div className="stat-icon" style={{ color }}><Icon size={20} strokeWidth={2} /></div>
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      {link && <ChevronRight size={16} className="overview-chevron" aria-hidden="true" />}
    </div>
  )
}

function Panel({ title, link, children, className = '' }) {
  return (
    <div className={`card overview-panel ${className}`} {...linkProps(link, `${title}. Open details`)}>
      <div className="overview-panel-head">
        <h3>{title}</h3>
        {link && <span className="overview-panel-more">View <ChevronRight size={14} aria-hidden="true" /></span>}
      </div>
      {children}
    </div>
  )
}

const Empty = ({ children }) => <p style={{ color: 'var(--text-muted)', fontSize: 13 }}>{children}</p>

/** Phone view of the weekly chart: one row per day, sales and expenses as paired bars. */
function WeeklyList({ data, fmt }) {
  const max = Math.max(1, ...data.flatMap(d => [d.sales, d.expenses]))
  const totals = data.reduce((t, d) => ({ sales: t.sales + d.sales, expenses: t.expenses + d.expenses }), { sales: 0, expenses: 0 })
  return (
    <>
      <div className="overview-week-totals">
        <div><span className="dot" style={{ background: 'var(--primary)' }} />Sales <strong>{fmt(totals.sales)}</strong></div>
        <div><span className="dot" style={{ background: 'var(--danger)' }} />Expenses <strong>{fmt(totals.expenses)}</strong></div>
      </div>
      {data.map(d => (
        <div key={d.raw} className="overview-week-row">
          <span className="overview-week-day">{d.day}</span>
          <div className="overview-week-bars">
            <div className="overview-bar" style={{ width: `${(d.sales / max) * 100}%`, background: 'var(--primary)' }} />
            <div className="overview-bar" style={{ width: `${(d.expenses / max) * 100}%`, background: 'var(--danger)' }} />
          </div>
          <span className="overview-week-value">{fmt(d.sales)}</span>
        </div>
      ))}
    </>
  )
}

/** Phone view of a pie: ranked rows with a share bar, so long names never get clipped. */
function ShareList({ items, valueKey, nameKey, format }) {
  const total = items.reduce((t, i) => t + (Number(i[valueKey]) || 0), 0) || 1
  return items.map((item, i) => {
    const share = ((Number(item[valueKey]) || 0) / total) * 100
    const color = PIE_COLORS[i % PIE_COLORS.length]
    return (
      <div key={item[nameKey] ?? i} className="overview-share-row">
        <div className="overview-share-top">
          <span className="list-item-name"><span className="dot" style={{ background: color }} />{item[nameKey]}</span>
          <span className="overview-share-value">{format(item)} <span>{share.toFixed(0)}%</span></span>
        </div>
        <div className="overview-share-track">
          <div className="overview-bar" style={{ width: `${share}%`, background: color }} />
        </div>
      </div>
    )
  })
}

export default function Overview() {
  const [stats, setStats]       = useState(null)
  const [loading, setLoading]   = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [lastUpdated, setLastUpdated] = useState(null)
  const timerRef = useRef(null)
  const { selectedBranchId } = useBranch()
  const { fmt } = useCurrency()
  const { can } = usePermissions()
  const compact = useMediaQuery(COMPACT_QUERY)
  const link = (key) => (can(LINKS[key].perm) ? LINKS[key] : null)

  const fetchStats = useCallback(async (silent = false) => {
    if (!silent) setLoading(s => s)
    else setRefreshing(true)
    try {
      const params = selectedBranchId ? `?branchId=${selectedBranchId}` : ''
      const data = await api.get(`/reports/overview-stats${params}`)
      setStats(data)
      setLastUpdated(new Date())
    } catch (err) {
      console.error(err)
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [selectedBranchId])

  useEffect(() => {
    fetchStats(false)
    timerRef.current = setInterval(() => fetchStats(true), POLL_INTERVAL)
    return () => clearInterval(timerRef.current)
  }, [fetchStats])

  const weeklyData = (stats?.weeklyChart || []).map(d => ({
    ...d,
    raw: d.date,
    day: new Date(d.date + 'T00:00:00').toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' }),
    date: fmtDate(d.date + 'T00:00:00'),
    sales: parseFloat((d.sales || 0).toFixed(2)),
    expenses: parseFloat((d.expenses || 0).toFixed(2)),
  }))

  if (loading && !stats) return (
    <div style={{ padding: 32, color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 10 }}>
      <RefreshCw size={16} className="spin" /> Loading dashboard…
    </div>
  )

  return (
    <div className="overview-page">
      <div className="overview-header">
        <h2 style={{ margin: 0 }}>Dashboard Overview</h2>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          {lastUpdated && (
            <span style={{ fontSize: 12, color: 'var(--text-light)' }}>
              Updated {lastUpdated.toLocaleTimeString()}
            </span>
          )}
          <button
            className="btn btn-outline btn-sm"
            onClick={() => fetchStats(true)}
            disabled={refreshing}
            style={{ display: 'flex', alignItems: 'center', gap: 5 }}
          >
            <RefreshCw size={13} strokeWidth={2} className={refreshing ? 'spin' : ''} />
            Refresh
          </button>
        </div>
      </div>

      {/* Stat cards: one type size across the row, widths per value (see statCardSizing) */}
      <div className="stats-grid overview-stats" style={{ marginBottom: 24 }}>
        {(() => {
          const cards = [
            { icon: DollarSign,    label: 'Sales Today',         value: fmt(stats?.salesToday ?? 0),    color: 'var(--primary)', link: link('sales') },
            { icon: ShoppingBag,   label: 'Transactions Today',  value: stats?.transactionsToday ?? 0,  color: 'var(--success)', link: link('sales') },
            { icon: TrendingDown,  label: 'Expenses This Month', value: fmt(stats?.totalExpenses ?? 0), color: 'var(--danger)',  link: link('expenses') },
            { icon: AlertTriangle, label: 'Low Stock Alerts',    value: stats?.lowStockCount ?? 0,      color: 'var(--warning)', link: link('stock') },
          ]
          const values = cards.map(c => c.value)
          return cards.map(c => <StatCard key={c.label} {...c} groupValues={values} />)
        })()}
      </div>

      {/* Charts row */}
      <div className="overview-charts">
        <Panel title="Weekly Sales & Expenses" link={link('report')}>
          {compact ? (
            weeklyData.length ? <WeeklyList data={weeklyData} fmt={fmt} /> : <Empty>No sales data yet.</Empty>
          ) : (
            <ResponsiveContainer width="100%" height={220}>
              <BarChart data={weeklyData} margin={{ top: 0, right: 8, left: -10, bottom: 0 }}>
                <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 11 }} />
                <Tooltip formatter={v => fmt(v)} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="sales"    name="Sales"    fill="var(--primary)" radius={[4,4,0,0]} />
                <Bar dataKey="expenses" name="Expenses" fill="var(--danger)"  radius={[4,4,0,0]} />
              </BarChart>
            </ResponsiveContainer>
          )}
        </Panel>

        <Panel title="Top Selling Products" link={link('report')}>
          {!stats?.topProducts?.length ? <Empty>No sales data yet.</Empty> : compact ? (
            <ShareList items={stats.topProducts.slice(0, 6)} valueKey="qty" nameKey="name" format={p => `${p.qty} sold`} />
          ) : (
            <ResponsiveContainer width="100%" height={220}>
              <PieChart>
                <Pie data={stats.topProducts} dataKey="qty" nameKey="name" cx="50%" cy="50%" outerRadius={80}
                  label={({ name, percent }) => `${name} ${(percent * 100).toFixed(0)}%`} labelLine={false}>
                  {stats.topProducts.map((_, i) => <Cell key={i} fill={PIE_COLORS[i % PIE_COLORS.length]} />)}
                </Pie>
                <Tooltip formatter={(v, n) => [`${v} units`, n]} />
              </PieChart>
            </ResponsiveContainer>
          )}
        </Panel>
      </div>

      {/* Bottom row */}
      <div className="overview-lists">
        {/* On phones the ranked list above already shows these, so this card is hidden there. */}
        {!compact && (
          <Panel title="Top Products This Month" link={link('report')}>
            {stats?.topProducts?.length
              ? stats.topProducts.slice(0, 6).map((p, i) => (
                  <div key={p.id} className="list-item">
                    <span style={{ fontSize: 12, color: 'var(--text-light)', marginRight: 8 }}>#{i+1}</span>
                    <span className="list-item-name">{p.name}</span>
                    <span className="list-item-value">{p.qty} sold</span>
                  </div>
                ))
              : <Empty>No sales yet.</Empty>
            }
          </Panel>
        )}

        <Panel title="Stock Alerts" link={link('stock')}>
          {stats?.lowStockItems?.length
            ? stats.lowStockItems.map((item, idx) => (
                <div key={idx} className="list-item">
                  <span className="list-item-name">{item.name}</span>
                  <span className="list-item-value" style={{ color: item.qty === 0 ? 'var(--danger)' : 'var(--warning)' }}>
                    {item.qty === 0 ? 'Out' : `${item.qty} left`}
                  </span>
                </div>
              ))
            : <Empty>All stock levels healthy.</Empty>
          }
        </Panel>

        <Panel title="Payment Methods" link={link('payments')}>
          {!stats?.paymentBreakdown?.length ? <Empty>No payment data yet.</Empty> : compact ? (
            <ShareList
              items={stats.paymentBreakdown.map(p => ({ ...p, label: p.method.replace('_', ' ') }))}
              valueKey="amount" nameKey="label" format={p => fmt(p.amount)}
            />
          ) : (
            <ResponsiveContainer width="100%" height={160}>
              <PieChart>
                <Pie data={stats.paymentBreakdown} dataKey="amount" nameKey="method" cx="50%" cy="50%" outerRadius={60}>
                  {stats.paymentBreakdown.map((_, i) => <Cell key={i} fill={PIE_COLORS[i % PIE_COLORS.length]} />)}
                </Pie>
                <Tooltip formatter={v => fmt(v)} />
                <Legend wrapperStyle={{ fontSize: 11 }} formatter={v => v.replace('_', ' ')} />
              </PieChart>
            </ResponsiveContainer>
          )}
        </Panel>
      </div>
    </div>
  )
}
