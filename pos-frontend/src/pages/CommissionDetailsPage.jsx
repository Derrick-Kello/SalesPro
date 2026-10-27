// One person's commission for a month, branch by branch. A person earns on
// their primary branches: every sale there counts, whoever made it, and each
// branch is on its own tier, so the page lays those branches out side by side.
import { useEffect, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import {
  BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, Legend,
} from 'recharts'
import { ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react'
import Navbar from '../components/Navbar'
import { api } from '../api/client'
import { useCurrency } from '../context/CurrencyContext'
import { useAlert } from '../context/AlertContext'
import { useMediaQuery } from '../hooks/useMediaQuery'
import { ReportStats } from '../components/dashboard/reportUi'
import {
  thisMonth, shiftMonth, monthLabel, useShortMoney, roleLabel, tierRanges, BranchCommissionBlocks,
} from '../components/dashboard/commissionUi'

const SERIES = ['var(--primary)', 'var(--success)', 'var(--warning)', 'var(--info)', '#8E44AD', 'var(--danger)']
const seriesKey = (branchId) => String(branchId ?? 'none')

function Chips({ list }) {
  if (!list.length) return <span style={{ color: 'var(--text-light)' }}>—</span>
  return list.map((b) => <span key={seriesKey(b.branchId)} className="cm-tag cm-tag--branch">{b.branchName || 'No branch'}</span>)
}

/** Each tier band with the branches whose sales sit in it this month. */
function TierLadder({ tiers, branches, short }) {
  const ranges = tierRanges(tiers)
  const below = branches.filter((b) => !b.qualified)
  return (
    <div className="table-container">
      <table className="data-table">
        <thead>
          <tr>
            <th>Branch sales</th>
            <th style={{ textAlign: 'right' }}>Rate</th>
            <th>Branches here</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Below {short(tiers[0].from)}</td>
            <td style={{ textAlign: 'right', color: 'var(--text-muted)' }}>None</td>
            <td><Chips list={below} /></td>
          </tr>
          {ranges.map((t, i) => (
            <tr key={t.from}>
              <td>{t.range}</td>
              <td style={{ textAlign: 'right', fontWeight: 600 }}>{t.rate}%</td>
              <td><Chips list={branches.filter((b) => b.tierIndex === i)} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** Their own sales in branches that are not theirs; that commission goes to the branch's primary person. */
function Elsewhere({ rows, fmt }) {
  return (
    <div className="table-container">
      <table className="data-table">
        <thead>
          <tr>
            <th>Branch</th>
            <th style={{ textAlign: 'right' }}>They sold</th>
            <th>Commission goes to</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={seriesKey(r.branchId)}>
              <td style={{ fontWeight: 600 }}>{r.branchName || 'No branch'}</td>
              <td style={{ textAlign: 'right' }}>
                {fmt(r.sales)}
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{r.transactions} {r.transactions === 1 ? 'sale' : 'sales'}</div>
              </td>
              <td>{r.goesTo || <span style={{ color: 'var(--text-light)' }}>No one: no primary person on commission</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function History({ history, fmt, short }) {
  return (
    <div className="table-container">
      <table className="data-table">
        <thead>
          <tr>
            <th>Month</th>
            <th style={{ textAlign: 'right' }}>Sales</th>
            <th style={{ textAlign: 'right' }}>Commission</th>
          </tr>
        </thead>
        <tbody>
          {[...history].reverse().map((h) => (
            <tr key={h.month}>
              <td>
                <div style={{ fontWeight: 600 }}>{monthLabel(h.month, 'short')}</div>
                {h.branches.length > 1 && (
                  <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
                    {h.branches.map((b) => `${b.branchName || 'No branch'} ${short(b.earned)}${b.rate ? ` at ${b.rate}%` : ''}`).join(' · ')}
                  </div>
                )}
              </td>
              <td style={{ textAlign: 'right' }}>{fmt(h.sales)}</td>
              <td style={{ textAlign: 'right', fontWeight: 600, color: h.earned > 0 ? 'var(--success)' : 'var(--text-muted)' }}>{fmt(h.earned)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export default function CommissionDetailsPage() {
  const { userId } = useParams()
  const [params, setParams] = useSearchParams()
  const month = params.get('month') || thisMonth()
  const setMonth = (m) => setParams({ month: m }, { replace: true })
  const { fmt } = useCurrency()
  const { showError } = useAlert()
  const short = useShortMoney()
  const compact = useMediaQuery('(max-width: 640px)')
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let live = true
    setLoading(true)
    api.get(`/branch-dashboard/commission/people/${userId}?month=${month}`)
      .then((d) => { if (live) setData(d) })
      .catch((err) => { if (live) { showError(err.message); setData(null) } })
      .finally(() => { if (live) setLoading(false) })
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, month])

  const branches = data?.branches || []
  const soldIn = branches.filter((b) => b.sales > 0)
  const elsewhere = data?.elsewhere || []
  // Branches with their own targets get their own ladder; the rest share the role's.
  const ladders = []
  for (const b of branches) {
    if (!b.tiers?.length) continue
    const key = `${b.ownTargets ? 'own' : 'role'}:${JSON.stringify(b.tiers)}`
    const found = ladders.find((l) => l.key === key)
    if (found) found.branches.push(b)
    else ladders.push({ key, tiers: b.tiers, own: b.ownTargets, branches: [b] })
  }
  const daily = (data?.daily || []).map((d) => ({ ...d, label: String(Number(d.day.slice(8))) }))

  return (
    <div style={{ minHeight: '100vh', background: 'var(--bg)' }}>
      <Navbar />
      <main className="dashboard-main" style={{ maxWidth: 1280, margin: '0 auto' }}>
        <div className="overview-header bd-header">
          <div>
            <h2 style={{ margin: 0 }}>{data?.person?.name || 'Commission'}</h2>
            <div style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 4 }}>
              {data?.person ? `${roleLabel(data.person.role)} · ` : ''}Commission for {monthLabel(month)}
            </div>
          </div>
          <div className="bd-controls">
            <div className="bd-controls-row">
              <div className="bd-month">
                <button className="icon-btn" onClick={() => setMonth(shiftMonth(month, -1))} aria-label="Previous month"><ChevronLeft size={16} /></button>
                <input type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
                <button className="icon-btn" onClick={() => setMonth(shiftMonth(month, 1))} aria-label="Next month"><ChevronRight size={16} /></button>
              </div>
              <Link className="btn btn-outline btn-sm" to="/dashboard" state={{ tab: 'branch-dashboard' }}>Back to Branch Dashboard</Link>
            </div>
          </div>
        </div>

        {loading && !data ? (
          <div style={{ padding: 32, color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 10 }}>
            <RefreshCw size={16} className="spin" /> Loading commission…
          </div>
        ) : !data ? (
          <p style={{ color: 'var(--text-muted)' }}>Could not load this person's commission.</p>
        ) : (
          <>
            {!data.hasRule && (
              <div role="note" className="cm-note">
                {roleLabel(data.person.role)} does not earn commission. Sales are shown for reference.
              </div>
            )}

            <div className="bd-stats"><ReportStats
              items={[
                { label: 'Commission', value: fmt(data.totals.earned), color: data.totals.earned > 0 ? 'var(--success)' : undefined, sub: branches.length > 1 ? 'Each branch on its own tier' : null },
                { label: 'Primary branch sales', value: fmt(data.totals.sales), sub: `${data.totals.transactions} ${data.totals.transactions === 1 ? 'sale' : 'sales'} · they made ${short(data.totals.ownSales)}` },
                { label: 'Primary branches', value: branches.length, sub: branches.length ? branches.map((b) => b.branchName).join(', ') : 'None set' },
                ...(data.totals.elsewhere > 0 ? [{ label: 'Sold in other branches', value: fmt(data.totals.elsewhere), sub: 'Commission goes to those branches' }] : []),
              ]}
            /></div>

            <div className="overview-panel-head" style={{ margin: '4px 0 10px' }}>
              <h3 style={{ margin: 0 }}>Primary branches</h3>
            </div>
            {branches.length
              ? <BranchCommissionBlocks branches={branches} fmt={fmt} short={short} detailed />
              : <p style={{ color: 'var(--text-muted)' }}>No primary branch, so no commission. An admin can set one in Users.</p>}

            <div className="card overview-panel" style={{ margin: '20px 0' }}>
              <div className="overview-panel-head"><h3>Daily sales in their primary branches</h3></div>
              {soldIn.length ? (
                <ResponsiveContainer width="100%" height={compact ? 200 : 260}>
                  <BarChart data={daily} margin={{ top: 4, right: 8, left: -6, bottom: 0 }}>
                    <XAxis dataKey="label" tick={{ fontSize: 11 }} interval={compact ? 4 : 1} />
                    <YAxis tickFormatter={(v) => Number(v).toLocaleString('en-US')} tick={{ fontSize: 11 }} />
                    <Tooltip formatter={(v) => fmt(v)} labelFormatter={(l) => `Day ${l}`} />
                    {soldIn.length > 1 && <Legend wrapperStyle={{ fontSize: 12 }} />}
                    {soldIn.map((b, i) => (
                      <Bar
                        key={seriesKey(b.branchId)}
                        dataKey={seriesKey(b.branchId)}
                        name={b.branchName || 'No branch'}
                        stackId="sales"
                        fill={SERIES[i % SERIES.length]}
                      />
                    ))}
                  </BarChart>
                </ResponsiveContainer>
              ) : <p style={{ color: 'var(--text-muted)', fontSize: 13 }}>No sales this month.</p>}
            </div>

            {elsewhere.length > 0 && (
              <div className="card overview-panel" style={{ marginBottom: 20 }}>
                <div className="overview-panel-head"><h3>Their sales in other branches</h3></div>
                <p style={{ fontSize: 13, color: 'var(--text-muted)', margin: '0 0 10px' }}>
                  These count for the branch's primary person, not for {data.person.name}.
                </p>
                <Elsewhere rows={elsewhere} fmt={fmt} />
              </div>
            )}

            <div className="overview-charts">
              {ladders.length > 0 && (
                <div className="card overview-panel">
                  <div className="overview-panel-head"><h3>Tiers</h3></div>
                  <p style={{ fontSize: 13, color: 'var(--text-muted)', margin: '0 0 10px' }}>
                    Each branch's sales pick its tier, and that rate is paid on all of the branch's sales.
                  </p>
                  {ladders.map((l) => (
                    <div key={l.key} style={{ marginBottom: ladders.length > 1 ? 14 : 0 }}>
                      {ladders.length > 1 && (
                        <h4 style={{ margin: '0 0 6px', fontSize: 13.5 }}>
                          {l.branches.map((b) => b.branchName || 'No branch').join(', ')}
                          <span style={{ fontWeight: 400, color: 'var(--text-muted)' }}>{l.own ? ' · branch targets' : ' · role tiers'}</span>
                        </h4>
                      )}
                      <TierLadder tiers={l.tiers} branches={l.branches} short={short} />
                    </div>
                  ))}
                </div>
              )}
              <div className="card overview-panel">
                <div className="overview-panel-head"><h3>Last {data.history.length} months</h3></div>
                <History history={data.history} fmt={fmt} short={short} />
                <p style={{ fontSize: 12, color: 'var(--text-light)', margin: '8px 0 0' }}>
                  Past months use today's role tiers and primary branches, with each month's own branch targets where set.
                </p>
              </div>
            </div>
          </>
        )}
      </main>
    </div>
  )
}
