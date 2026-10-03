import { useState } from 'react'
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer } from 'recharts'
import {
  ReportEmpty,
  ReportSearch,
  ReportStats,
  ReportTabs,
  TOTAL_ROW_STYLE,
  filterRows,
} from './reportUi'

const num = (n) => Number(n) || 0

/**
 * User (cashier) report body — one row per user who closed a sale in the
 * period, plus a revenue leaderboard chart. Rows arrive already sorted by
 * revenue from /reports/cashiers, so the row number doubles as the rank.
 */
export default function UserReportSection({ data, fmt }) {
  const rows = Array.isArray(data) ? data : []
  const [search, setSearch] = useState('')
  const [view, setView] = useState('table')

  const filtered = filterRows(rows, search, [(r) => r.fullName, (r) => r.username])

  const totalSales = filtered.reduce((a, r) => a + num(r.totalSales), 0)
  const totalRevenue = filtered.reduce((a, r) => a + num(r.totalRevenue), 0)
  const avgSale = totalSales ? totalRevenue / totalSales : 0
  const top = filtered[0] ?? null

  const chartData = filtered.slice(0, 12).map((r) => ({
    name: r.fullName || r.username,
    revenue: Number(num(r.totalRevenue).toFixed(2)),
  }))

  if (!rows.length) return <ReportEmpty>No sales recorded in this period.</ReportEmpty>

  return (
    <>
      <ReportTabs
        value={view}
        onChange={setView}
        tabs={[
          { id: 'table', label: 'Users', count: filtered.length },
          { id: 'chart', label: 'Revenue chart' },
        ]}
      />

      <ReportStats
        items={[
          { label: 'Users selling', value: filtered.length },
          { label: 'Sales closed', value: totalSales },
          { label: 'Revenue', value: fmt(totalRevenue), tone: 'success' },
          {
            label: 'Average sale',
            value: fmt(avgSale),
            sub: top ? `Top: ${top.fullName || top.username}` : null,
          },
        ]}
      />

      <ReportSearch
        value={search}
        onChange={setSearch}
        placeholder="Search name or username…"
      />

      {filtered.length === 0 && <ReportEmpty compact>No users match this search.</ReportEmpty>}

      {view === 'table' && filtered.length > 0 && (
        <div className="table-container">
          <table className="data-table">
            <thead>
              <tr>
                <th style={{ width: 44, textAlign: 'center' }}>#</th>
                <th>Name</th>
                <th>Username</th>
                <th style={{ textAlign: 'right' }}>Sales</th>
                <th style={{ textAlign: 'right' }}>Revenue</th>
                <th style={{ textAlign: 'right' }}>Share</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((c, idx) => (
                <tr key={c.userId}>
                  <td style={{ textAlign: 'center', color: 'var(--text-muted)', fontSize: 12.5 }}>{idx + 1}</td>
                  <td style={{ fontWeight: 600 }}>{c.fullName}</td>
                  <td style={{ fontFamily: 'monospace', color: 'var(--text-muted)' }}>{c.username}</td>
                  <td style={{ textAlign: 'right' }}>{num(c.totalSales)}</td>
                  <td style={{ textAlign: 'right', fontWeight: 700 }}>{fmt(c.totalRevenue)}</td>
                  <td style={{ textAlign: 'right', color: 'var(--text-muted)' }}>
                    {totalRevenue ? `${((num(c.totalRevenue) / totalRevenue) * 100).toFixed(1)}%` : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr style={TOTAL_ROW_STYLE}>
                <td colSpan={3}>Total</td>
                <td style={{ textAlign: 'right' }}>{totalSales}</td>
                <td style={{ textAlign: 'right' }}>{fmt(totalRevenue)}</td>
                <td style={{ textAlign: 'right' }}>{totalRevenue ? '100%' : '—'}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}

      {view === 'chart' && filtered.length > 0 && (
        <div className="card" style={{ padding: 20 }}>
          <h3 style={{ marginBottom: 16 }}>Revenue by user{filtered.length > 12 ? ' (top 12)' : ''}</h3>
          <ResponsiveContainer width="100%" height={Math.max(240, chartData.length * 34)}>
            <BarChart data={chartData} layout="vertical" margin={{ left: 24, right: 16 }}>
              <XAxis type="number" tickFormatter={(v) => Number(v).toLocaleString('en-US')} tick={{ fontSize: 11 }} />
              <YAxis type="category" dataKey="name" width={130} tick={{ fontSize: 11 }} />
              <Tooltip formatter={(v) => fmt(v)} />
              <Bar dataKey="revenue" name="Revenue" fill="var(--primary)" radius={[0, 4, 4, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </>
  )
}
