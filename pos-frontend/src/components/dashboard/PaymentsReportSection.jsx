import { useState } from 'react'
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer } from 'recharts'
import { fmtDate } from '../../utils/dateFormat'
import {
  ReportEmpty,
  ReportStats,
  ReportTabs,
  TOTAL_ROW_STYLE,
} from './reportUi'

const num = (n) => Number(n) || 0

/**
 * Payments report body — the rolling 7-day window from /reports/weekly.
 * Same shape as the sales report: tabs, headline figures, then the body.
 */
export default function PaymentsReportSection({ data, fmt }) {
  const days = data.dailyBreakdown || []
  const [view, setView] = useState('chart')

  const totalRevenue = num(data.totalRevenue)
  const totalTransactions = num(data.totalTransactions)
  const daysWithSales = days.filter((d) => num(d.revenue) > 0).length
  const bestDay = days.reduce((best, d) => (!best || num(d.revenue) > num(best.revenue) ? d : best), null)
  const avgPerDay = daysWithSales ? totalRevenue / daysWithSales : 0

  const chartData = days.map((d) => ({
    ...d,
    label: fmtDate(d.date),
    revenue: Number(num(d.revenue).toFixed(2)),
  }))

  return (
    <>
      <ReportTabs
        value={view}
        onChange={setView}
        tabs={[
          { id: 'chart', label: 'Daily chart' },
          { id: 'lines', label: 'Daily lines', count: days.length },
        ]}
      />

      <ReportStats
        items={[
          { label: 'Weekly revenue', value: fmt(totalRevenue) },
          { label: 'Transactions', value: totalTransactions, tone: 'success' },
          { label: 'Avg per trading day', value: fmt(avgPerDay) },
          {
            label: 'Best day',
            value: bestDay ? fmt(bestDay.revenue) : fmt(0),
            sub: bestDay ? fmtDate(bestDay.date) : 'No sales this week',
          },
        ]}
      />

      {days.length === 0 && <ReportEmpty>No payments recorded in the last 7 days.</ReportEmpty>}

      {view === 'chart' && days.length > 0 && (
        <div className="card" style={{ padding: 20 }}>
          <h3 style={{ marginBottom: 16 }}>Daily Revenue</h3>
          <ResponsiveContainer width="100%" height={260}>
            <BarChart data={chartData}>
              <XAxis dataKey="label" tick={{ fontSize: 11 }} />
              <YAxis tickFormatter={(v) => Number(v).toLocaleString('en-US')} tick={{ fontSize: 11 }} />
              <Tooltip formatter={(v) => fmt(v)} />
              <Bar dataKey="revenue" name="Revenue" fill="var(--primary)" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}

      {view === 'lines' && days.length > 0 && (
        <div className="table-container">
          <table className="data-table">
            <thead>
              <tr>
                <th style={{ width: 44, textAlign: 'center' }}>#</th>
                <th>Date</th>
                <th style={{ textAlign: 'right' }}>Transactions</th>
                <th style={{ textAlign: 'right' }}>Revenue</th>
                <th style={{ textAlign: 'right' }}>Avg sale</th>
              </tr>
            </thead>
            <tbody>
              {days.map((d, idx) => (
                <tr key={d.date}>
                  <td style={{ textAlign: 'center', color: 'var(--text-muted)', fontSize: 12.5 }}>{idx + 1}</td>
                  <td style={{ fontWeight: 600 }}>{fmtDate(d.date)}</td>
                  <td style={{ textAlign: 'right' }}>{num(d.transactions)}</td>
                  <td style={{ textAlign: 'right', fontWeight: 700 }}>{fmt(d.revenue)}</td>
                  <td style={{ textAlign: 'right', color: 'var(--text-muted)' }}>
                    {num(d.transactions) ? fmt(num(d.revenue) / num(d.transactions)) : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr style={TOTAL_ROW_STYLE}>
                <td colSpan={2}>Total</td>
                <td style={{ textAlign: 'right' }}>{days.reduce((a, d) => a + num(d.transactions), 0)}</td>
                <td style={{ textAlign: 'right' }}>{fmt(days.reduce((a, d) => a + num(d.revenue), 0))}</td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </>
  )
}
