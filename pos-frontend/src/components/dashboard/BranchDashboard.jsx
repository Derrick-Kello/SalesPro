import { Fragment, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../../api/client'
import { useAuth } from '../../context/AuthContext'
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
import { ChevronLeft, ChevronRight, ChevronDown, RefreshCw, Target, ArrowLeft, Award } from 'lucide-react'
import {
  num, thisMonth, shiftMonth, monthLabel, ProgressBar, progressColor, useShortMoney, roleLabel, BranchCommissionBlocks,
  commissionDetailsPath, tierRanges,
} from './commissionUi'

const COMPACT_QUERY = '(max-width: 640px)'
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

/**
 * One target, sized to share a phone screen with two others: label and
 * progress on top, the amount, how far is left, the bar, then one short hint.
 */
function TargetTile({ title, icon: Icon, value, valueColor, aside, sub, progress, barColor, hint, wide = false }) {
  return (
    <div className={`card bd-tile${wide ? ' bd-tile--wide' : ''}`}>
      <div className="bd-tile-head">
        <span className="bd-tile-label">{Icon && <Icon size={13} strokeWidth={2.2} />}{title}</span>
        {aside != null && <span className="bd-tile-aside">{aside}</span>}
      </div>
      <div className="bd-tile-value" style={valueColor ? { color: valueColor } : undefined}>{value}</div>
      <div className="bd-tile-sub">{sub}</div>
      <ProgressBar value={progress} color={barColor} />
      {hint && <div className="bd-tile-hint">{hint}</div>}
    </div>
  )
}

function SalesTile({ row, calendar, fmt, short }) {
  const has = row.salesTarget > 0
  return (
    <TargetTile
      title="Sales"
      value={fmt(row.sales)}
      aside={has ? `${num(row.salesProgress).toFixed(0)}%` : null}
      sub={has ? <>of {short(row.salesTarget)} · {row.salesRemaining > 0 ? `${short(row.salesRemaining)} to go` : 'reached'}</> : 'No target set'}
      progress={row.salesProgress}
      barColor={progressColor(has ? row.salesProgress : null)}
      hint={<>
        <StatusBadge status={row.status} />
        {has && calendar.daysLeft > 0 && row.salesRemaining > 0 && <> {short(row.dailySalesNeeded)}/day needed</>}
      </>}
    />
  )
}

function OverheadTile({ row, fmt, short }) {
  const has = row.overheadTarget > 0
  return (
    <TargetTile
      title="Overhead"
      value={fmt(row.overheadCollected)}
      aside={has ? `${num(row.overheadProgress).toFixed(0)}%` : null}
      sub={has ? <>of {short(row.overheadTarget)} · {row.overheadRemaining > 0 ? `${short(row.overheadRemaining)} to go` : 'reached'}</> : 'No target set'}
      progress={row.overheadProgress}
      barColor={progressColor(has ? row.overheadProgress : null)}
      hint={row.salesNeededForOverhead != null
        ? <span title={`Each sale brings in about ${num(row.overheadRate).toFixed(1)}% as overhead`}>Needs {short(row.salesNeededForOverhead)} in sales</span>
        : has ? 'No sales yet this month' : null}
    />
  )
}

/**
 * The signed-in person's commission in one of their primary branches: what
 * they have earned there and the way to the next tier. Every sale in the
 * branch counts, and each branch has its own tier.
 */
function CommissionTile({ me, fmt, short, wide, branchName }) {
  const color = me.topTier ? 'var(--success)' : progressColor(me.progress)
  return (
    <TargetTile
      wide={wide}
      title={branchName ? `My commission · ${branchName}` : 'My commission'}
      icon={Award}
      value={fmt(me.earned)}
      valueColor={me.qualified ? 'var(--success)' : undefined}
      aside={me.qualified ? `${me.rate}% tier` : `Starts at ${short(me.target)}`}
      sub={<>Branch sales {short(me.sales)}{me.ownSales > 0 && <> · mine {short(me.ownSales)}</>}</>}
      progress={me.progress}
      barColor={color}
      hint={me.topTier
        ? `Top tier: ${me.rate}% on every sale this month`
        : me.qualified
          ? <><strong>{short(me.remaining)}</strong> more to reach the {me.nextRate}% tier</>
          : <><strong>{short(me.remaining)}</strong> more to reach your target</>}
    />
  )
}

/** A tier list as plain lines, for tiers the editor shows but does not change. */
function TierList({ tiers }) {
  if (!tiers?.length) return <p className="bt-quiet">No commission tiers</p>
  return (
    <ul className="bt-tiers">
      {tierRanges(tiers).map((t) => (
        <li key={t.from}><span>{t.range}</span><strong className="num">{t.rate}%</strong></li>
      ))}
    </ul>
  )
}

/** Valid tiers from the editor's draft rows, ascending. */
const cleanTiers = (draft) => fromDraft(draft || []).filter((t) => t.rate > 0).sort((a, b) => a.from - b.from)

/** Where `sales` sits on `tiers`: the same rule the server pays on. */
function tierStanding(sales, tiers) {
  let index = -1
  tiers.forEach((t, i) => { if (sales >= t.from) index = i })
  const current = tiers[index] || null
  const next = tiers[index + 1] || null
  return {
    current,
    next,
    earned: current ? (sales * current.rate) / 100 : 0,
    remaining: next ? Math.max(0, next.from - sales) : 0,
  }
}

/** Width of an element, kept up to date, so chart labels can be spaced in pixels. */
function useWidth() {
  const [el, setEl] = useState(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    if (!el) return
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width))
    ro.observe(el)
    return () => ro.disconnect()
  }, [el])
  return [setEl, width]
}

/**
 * This month's branch sales against the commission tiers: a track with a tick
 * where each tier starts, filled to what the branch has sold, and the branch's
 * own sales target as a dashed line. Labels that would touch are dropped.
 */
function TierTrack({ tiers, sales, salesTarget, short }) {
  const [ref, width] = useWidth()
  const top = tiers.length ? tiers[tiers.length - 1].from : 0
  const max = Math.max(top * 1.25, sales * 1.08, salesTarget * 1.08, 1)
  const at = (v) => Math.min(100, (v / max) * 100)
  const MIN_GAP = 64
  let lastAbove = -Infinity
  let lastBelow = -Infinity
  const ticks = tiers.map((t) => {
    const x = (at(t.from) / 100) * width
    const above = x - lastAbove >= 40
    const below = x - lastBelow >= MIN_GAP
    if (above) lastAbove = x
    if (below) lastBelow = x
    return { ...t, pos: at(t.from), above, below }
  })
  const targetX = (at(salesTarget) / 100) * width
  const showTargetLabel = salesTarget > 0 && ticks.every((t) => Math.abs((t.pos / 100) * width - targetX) >= MIN_GAP)
  return (
    <div className="bt-track" ref={ref} role="img"
      aria-label={`Sold ${short(sales)} of tiers starting at ${tiers.map((t) => `${short(t.from)} (${t.rate}%)`).join(', ')}`}>
      <div className="bt-track-rates" aria-hidden="true">
        {ticks.map((t) => t.above && <span key={t.from} style={{ left: `${t.pos}%` }}>{t.rate}%</span>)}
      </div>
      <div className="bt-track-bar">
        <div className="bt-track-fill" style={{ width: `${at(sales)}%` }} />
        {ticks.map((t) => <span key={t.from} className="bt-track-tick" style={{ left: `${t.pos}%` }} />)}
        {salesTarget > 0 && <span className="bt-track-target" style={{ left: `${at(salesTarget)}%` }} />}
      </div>
      <div className="bt-track-amounts" aria-hidden="true">
        {ticks.map((t) => t.below && <span key={t.from} className="num" style={{ left: `${t.pos}%` }}>{short(t.from)}</span>)}
        {showTargetLabel && <span className="bt-track-target-label" style={{ left: `${at(salesTarget)}%` }}>Sales target</span>}
      </div>
    </div>
  )
}

/**
 * One sentence on what the chosen tiers pay at this month's sales so far.
 * `who` is the earner's first name, or null when nobody earns at the branch.
 */
function standingText({ who, sales, tiers, fmt, short, isPast }) {
  if (!tiers.length) return 'No tiers, so no commission is paid here.'
  const s = tierStanding(sales, tiers)
  const sold = isPast ? `At ${short(sales)} sold` : `At ${short(sales)} sold so far`
  if (!who) {
    if (!s.current) return `${sold}, the branch is ${short(s.remaining)} short of the first target (${s.next.rate}% from ${short(s.next.from)}). Nobody is paid until someone is made primary here.`
    return `${sold}, the branch is in the ${s.current.rate}% tier, worth ${fmt(s.earned)}. Nobody is paid until someone is made primary here.`
  }
  if (!s.current) return `${sold}, ${who} is ${short(s.remaining)} short of the first target (${s.next.rate}% from ${short(s.next.from)}) and earns nothing yet.`
  if (!s.next) return `${sold}, ${who} is in the top ${s.current.rate}% tier and earns ${fmt(s.earned)}.`
  return `${sold}, ${who} is in the ${s.current.rate}% tier and earns ${fmt(s.earned)}. ${short(s.remaining)} more reaches ${s.next.rate}%.`
}

/**
 * The month's budget and commission targets, one branch at a time. The list
 * picks a branch; the panel sets its overhead and sales targets and, for those
 * who manage commission, whether its primary person earns on their role's
 * tiers or on targets set for this branch alone. `branchSales` is what each
 * branch has sold this month, so every target is set against where it stands.
 */
function BudgetEditor({ month, branchSales = {}, onClose, onSaved }) {
  const { fmt, currency } = useCurrency()
  const short = useShortMoney()
  const { showError, showSuccess } = useAlert()
  const compact = useMediaQuery(COMPACT_QUERY)
  const [rows, setRows] = useState(null)
  const [commission, setCommission] = useState({ canSet: false, defaultTiers: [] })
  const [activeId, setActiveId] = useState(null)
  const [saving, saveError, runSave] = useAsync()

  async function load(m) {
    const data = await api.get(`/branch-dashboard/budgets?month=${m}`)
    return {
      canSet: Boolean(data.canSetCommission),
      defaultTiers: data.defaultTiers || [],
      rows: data.budgets.map((b) => ({
        ...b,
        overheadTarget: b.overheadTarget ? String(b.overheadTarget) : '',
        salesTarget: b.salesTarget ? String(b.salesTarget) : '',
        ownTiers: b.commissionTiers ? asDraft(b.commissionTiers) : null,
        note: b.note || '',
      })),
    }
  }

  useEffect(() => {
    load(month)
      .then((d) => {
        setRows(d.rows)
        setCommission({ canSet: d.canSet, defaultTiers: d.defaultTiers })
        setActiveId((id) => id ?? d.rows[0]?.branchId ?? null)
      })
      .catch((err) => { showError(err.message); onClose() })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month])

  async function copyLastMonth() {
    try {
      const last = (await load(shiftMonth(month, -1))).rows
      if (!last.some((b) => b.set)) { showError(`No budgets were set for ${monthLabel(shiftMonth(month, -1))}`); return }
      const byId = Object.fromEntries(last.map((b) => [b.branchId, b]))
      setRows((rs) => rs.map((r) => (byId[r.branchId]?.set
        ? {
            ...r,
            overheadTarget: byId[r.branchId].overheadTarget,
            salesTarget: byId[r.branchId].salesTarget,
            ...(commission.canSet ? { ownTiers: byId[r.branchId].ownTiers } : {}),
          }
        : r)))
      showSuccess(`Copied ${monthLabel(shiftMonth(month, -1))}. Check each branch, then save.`)
    } catch (err) { showError(err.message) }
  }

  const set = (branchId, patch) => setRows((rs) => rs.map((r) => (r.branchId === branchId ? { ...r, ...patch } : r)))
  const hasCustom = (r) => commission.canSet && Boolean(r.ownTiers)
  const soldAt = (r) => (branchSales[r.branchId] != null ? num(branchSales[r.branchId]) : null)

  async function save() {
    // A branch switched to custom targets needs at least one, or the save is refused.
    const empty = rows.find((r) => hasCustom(r) && !cleanTiers(r.ownTiers).length)
    if (empty) {
      setActiveId(empty.branchId)
      showError(`Add at least one commission target for ${empty.branchName}, or switch it back to the role rules`)
      return
    }
    await runSave(async () => {
      await api.put(`/branch-dashboard/budgets/${month}`, {
        budgets: rows.map((r) => ({
          branchId: r.branchId,
          overheadTarget: Number(r.overheadTarget) || 0,
          salesTarget: Number(r.salesTarget) || 0,
          ...(commission.canSet ? { commissionTiers: r.ownTiers ? fromDraft(r.ownTiers) : null } : {}),
          note: r.note,
        })),
      })
      showSuccess(`Budgets for ${monthLabel(month)} saved`)
      onSaved()
    })
  }

  const totalOverhead = (rows || []).reduce((s, r) => s + num(r.overheadTarget), 0)
  const totalSales = (rows || []).reduce((s, r) => s + num(r.salesTarget), 0)
  const active = rows?.find((r) => r.branchId === activeId) || rows?.[0]
  // Custom targets start from the tiers the branch is on now, so only the differences need typing.
  const startingTiers = (r) => {
    const current = r.earner?.roleTiers?.length ? r.earner.roleTiers : commission.defaultTiers
    return current.length ? asDraft(current) : [{ from: '', rate: '' }]
  }
  const rowLine = (r) => {
    const t = num(r.salesTarget)
    const s = soldAt(r)
    if (s == null) return t > 0 ? `Target ${short(t)}` : 'No sales target'
    return t > 0 ? `${short(s)} of ${short(t)}` : `${short(s)} sold · no target`
  }
  const isPast = month < thisMonth()

  const sold = active ? soldAt(active) : null
  const target = active ? num(active.salesTarget) : 0
  const tiersShown = active
    ? (active.ownTiers ? cleanTiers(active.ownTiers) : (active.earner ? active.earner.roleTiers : commission.defaultTiers) || [])
    : []
  const who = active?.earner ? active.earner.name.split(' ')[0] : null

  return (
    <Modal
      title={`${commission.canSet ? 'Budgets & commission' : 'Branch budgets'} · ${monthLabel(month)}`}
      size="xl"
      onClose={onClose}
      footer={<>
        <button className="btn btn-outline bt-copy" onClick={copyLastMonth} disabled={saving || !rows} style={{ marginRight: 'auto' }}>Copy last month</button>
        <button className="btn btn-outline" onClick={onClose} disabled={saving}>Cancel</button>
        <SaveBtn loading={saving} onClick={save}>Save all branches</SaveBtn>
      </>}
    >
      {!rows ? (
        <p className="bt-quiet" style={{ padding: 24 }}>Loading…</p>
      ) : !rows.length ? (
        <p className="bt-quiet" style={{ padding: 24 }}>No branches to set budgets for.</p>
      ) : (
        <div className="bt-layout">
          {compact ? (
            <label className="bt-field">
              <span>Branch</span>
              <select value={active.branchId} onChange={(e) => setActiveId(Number(e.target.value))}>
                {rows.map((r) => (
                  <option key={r.branchId} value={r.branchId}>
                    {r.branchName}{hasCustom(r) ? ' (own tiers)' : ''}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <div className="bt-side">
              <div className="bt-list" role="tablist" aria-label="Branches" aria-orientation="vertical">
                {rows.map((r) => (
                  <button
                    key={r.branchId}
                    type="button"
                    role="tab"
                    aria-selected={r.branchId === active.branchId}
                    className={`bt-branch${r.branchId === active.branchId ? ' is-active' : ''}`}
                    onClick={() => setActiveId(r.branchId)}
                  >
                    <span className="bt-branch-top">
                      <span className="bt-branch-name">{r.branchName}</span>
                      {hasCustom(r) && <span className="bt-tag">Own tiers</span>}
                    </span>
                    <span className="bt-branch-sub">{rowLine(r)}</span>
                    {soldAt(r) != null && num(r.salesTarget) > 0 && (
                      <span className="bt-branch-bar" aria-hidden="true">
                        <span style={{ width: `${Math.min(100, (soldAt(r) / num(r.salesTarget)) * 100)}%` }} />
                      </span>
                    )}
                  </button>
                ))}
              </div>
              <dl className="bt-totals">
                <div><dt>Overhead targets</dt><dd className="num">{short(totalOverhead)}</dd></div>
                <div><dt>Sales targets</dt><dd className="num">{short(totalSales)}</dd></div>
              </dl>
            </div>
          )}

          <div className="bt-panel" role={compact ? undefined : 'tabpanel'} aria-label={active.branchName}>
            <div className="bt-head">
              <h3>{active.branchName}</h3>
              {sold != null && (
                <p>
                  Sold <strong className="num">{fmt(sold)}</strong> {isPast ? 'in' : 'so far in'} {monthLabel(month, 'long').split(' ')[0]}
                  {target > 0 && <> · <span className="num">{Math.round((sold / target) * 100)}%</span> of its sales target</>}
                </p>
              )}
            </div>

            <section className="bt-section" aria-labelledby="bt-budget">
              <h4 id="bt-budget">Budget</h4>
              <div className="bt-grid">
                <label className="bt-field">
                  <span>Overhead target</span>
                  <span className="bt-money">
                    <span aria-hidden="true">{currency.symbol}</span>
                    <input type="number" min="0" step="0.01" inputMode="decimal" value={active.overheadTarget} placeholder="0.00"
                      onChange={(e) => set(active.branchId, { overheadTarget: e.target.value })} />
                  </span>
                  <small>What it must bring in to pay its own rent, salaries and bills.</small>
                </label>
                <label className="bt-field">
                  <span>Sales target</span>
                  <span className="bt-money">
                    <span aria-hidden="true">{currency.symbol}</span>
                    <input type="number" min="0" step="0.01" inputMode="decimal" value={active.salesTarget} placeholder="0.00"
                      onChange={(e) => set(active.branchId, { salesTarget: e.target.value })} />
                  </span>
                  <small>
                    {sold != null && target > 0
                      ? (sold >= target ? 'Already reached this month.' : `${short(target - sold)} still to sell.`)
                      : 'What it should sell this month.'}
                  </small>
                </label>
              </div>
              <label className="bt-field">
                <span>Note</span>
                <input value={active.note || ''} placeholder="Optional"
                  onChange={(e) => set(active.branchId, { note: e.target.value })} />
              </label>
            </section>

            {commission.canSet && (
              <section className="bt-section" aria-labelledby="bt-commission">
                <h4 id="bt-commission">Commission</h4>
                <p className="bt-help">
                  {active.earner
                    ? <>Paid to <strong>{active.earner.name}</strong>, {roleLabel(active.earner.role)} and the primary person at {active.branchName}. </>
                    : <>No one on commission has {active.branchName} as their primary branch yet. Whoever you make primary in Users earns on this. </>}
                  Staff see what they earn only once they reach a target.
                </p>

                <div className="bt-choices" role="radiogroup" aria-label={`Commission for ${active.branchName}`}>
                  <label className={`bt-choice${!active.ownTiers ? ' is-on' : ''}`}>
                    <input type="radio" name="bt-commission" checked={!active.ownTiers}
                      onChange={() => set(active.branchId, { ownTiers: null })} />
                    <span>
                      <strong>Same as role rules</strong>
                      <small>The {active.earner ? `${roleLabel(active.earner.role)}` : 'role'} tiers from Commission rules.</small>
                    </span>
                  </label>
                  <label className={`bt-choice${active.ownTiers ? ' is-on' : ''}`}>
                    <input type="radio" name="bt-commission" checked={Boolean(active.ownTiers)}
                      onChange={() => set(active.branchId, { ownTiers: startingTiers(active) })} />
                    <span>
                      <strong>Own tiers for {active.branchName}</strong>
                      <small>This branch in {monthLabel(month, 'long').split(' ')[0]} only. Copy last month carries them on.</small>
                    </span>
                  </label>
                </div>

                <div className="bt-tiers-box">
                  {active.ownTiers
                    ? <TierEditor tiers={active.ownTiers} summary={sold == null} onChange={(tiers) => set(active.branchId, { ownTiers: tiers })} />
                    : <TierList tiers={tiersShown} />}
                  {sold != null && tiersShown.length > 0 && (
                    <div className="bt-standing">
                      <TierTrack tiers={tiersShown} sales={sold} salesTarget={target} short={short} />
                      <p>{standingText({ who, sales: sold, tiers: tiersShown, fmt, short, isPast })}</p>
                    </div>
                  )}
                </div>
              </section>
            )}
          </div>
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

function BranchDetail({ row, detail, calendar, fmt, compact, me }) {
  const short = useShortMoney()
  const pctText = (p) => (p == null ? '—' : `${p > 0 ? '+' : ''}${num(p).toFixed(1)}%`)
  const daily = (detail?.daily || []).map((d) => ({ ...d, label: String(Number(d.day.slice(8))) }))

  return (
    <>
      <div className={`bd-tiles${me ? ' bd-tiles--three' : ''}`}>
        {me && <CommissionTile me={me} fmt={fmt} short={short} wide />}
        <SalesTile row={row} calendar={calendar} fmt={fmt} short={short} />
        <OverheadTile row={row} fmt={fmt} short={short} />
      </div>

      <div className="bd-stats"><ReportStats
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
      /></div>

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

/**
 * Everyone's commission for the month, for the people who pay it out. People
 * earn on their primary branches, every sale there counting. One line per
 * person; someone with several primary branches opens into a block per
 * branch, each on its own tier. Notes below flag branches nobody earns on.
 */
function TeamCommission({ team, totalEarned, fmt, month, unowned = [], clashes = [] }) {
  const short = useShortMoney()
  const [open, setOpen] = useState(() => new Set())
  if (!team.length && !unowned.length) return null
  const toggle = (id) => setOpen((o) => {
    const next = new Set(o)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })

  return (
    <div className="card overview-panel" style={{ marginTop: 20 }}>
      <div className="overview-panel-head">
        <h3>Staff commission</h3>
        <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>Total to pay {fmt(totalEarned)}</span>
      </div>
      <div className="table-container">
        <table className="data-table cm-table">
          <thead>
            <tr>
              <th>Name</th>
              <th style={{ textAlign: 'right' }}>Branch sales</th>
              <th style={{ textAlign: 'right' }}>Tier</th>
              <th style={{ minWidth: 170 }}>Next tier</th>
              <th style={{ textAlign: 'right' }}>Commission</th>
              <th aria-label="Details" />
            </tr>
          </thead>
          <tbody>
            {team.map((t) => {
              const multi = t.branches.length > 1
              const one = t.branches[0]
              const isOpen = multi && open.has(t.userId)
              const earning = t.branches.filter((b) => b.qualified).length
              return (
                <Fragment key={t.userId}>
                  <tr
                    className={multi ? `cm-row${isOpen ? ' is-open' : ''}` : undefined}
                    onClick={multi ? () => toggle(t.userId) : undefined}
                  >
                    <td style={{ fontWeight: 600 }}>
                      <div className="cm-name">
                        {multi && (
                          <button
                            type="button"
                            className="cm-toggle"
                            aria-expanded={isOpen}
                            aria-label={`${isOpen ? 'Hide' : 'Show'} ${t.name}'s branches`}
                            onClick={(e) => { e.stopPropagation(); toggle(t.userId) }}
                          >
                            <ChevronDown size={15} strokeWidth={2.2} />
                          </button>
                        )}
                        <div>
                          {t.name}
                          <div style={{ fontSize: 12, color: 'var(--text-light)', fontWeight: 400 }}>
                            {roleLabel(t.role)}
                            {multi ? <> · <span className="cm-count">{t.branches.length} primary branches</span></>
                              : one ? ` · ${one.branchName || 'No branch'}` : ' · No primary branch'}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td style={{ textAlign: 'right' }}>{fmt(t.sales)}</td>
                    <td style={{ textAlign: 'right', fontWeight: 600 }}>
                      {multi ? <span style={{ fontWeight: 500, color: 'var(--text-muted)' }}>Per branch</span>
                        : one?.qualified ? `${one.rate}%` : '—'}
                    </td>
                    <td>
                      {!one ? <span style={{ color: 'var(--text-light)', fontSize: 12.5 }}>No primary branch, so no commission</span>
                        : multi ? (
                          <span style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
                            Earning in {earning} of {t.branches.length} branches
                          </span>
                        )
                        : one.topTier ? <span style={{ color: 'var(--success)', fontSize: 12.5 }}>Top tier</span>
                        : (
                          <>
                            <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 4 }}>{short(one.remaining)} to {one.nextRate}% at {short(one.nextFrom)}</div>
                            <ProgressBar value={one.progress} color={progressColor(one.progress)} />
                          </>
                        )}
                    </td>
                    <td style={{ textAlign: 'right', fontWeight: 700, color: t.earned > 0 ? 'var(--success)' : 'var(--text-muted)' }}>{fmt(t.earned)}</td>
                    <td style={{ textAlign: 'right' }}>
                      <Link className="btn btn-outline btn-sm" to={commissionDetailsPath(t.userId, month)} onClick={(e) => e.stopPropagation()}>
                        Details
                      </Link>
                    </td>
                  </tr>
                  {isOpen && (
                    <tr className="cm-expand">
                      <td colSpan={6}>
                        <BranchCommissionBlocks branches={t.branches} fmt={fmt} short={short} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      </div>
      {clashes.length > 0 && (
        <div role="note" className="cm-note cm-note--warn" style={{ marginTop: 12 }}>
          {clashes.map((c) => `${c.branchName || 'A branch'} has more than one primary person on commission (${c.people.join(', ')})`).join('. ')}.
          {' '}Each is paid on it above. Keep one in Users.
        </div>
      )}
      {unowned.length > 0 && (
        <div role="note" className="cm-note" style={{ marginTop: 12, marginBottom: 0 }}>
          No one on commission has these as a primary branch, so their sales earn nothing:{' '}
          {unowned.map((u) => `${u.branchName || 'Unknown branch'} (${short(u.sales)})`).join(', ')}.
          {' '}Make someone primary there in Users.
        </div>
      )}
    </div>
  )
}

/**
 * Editable list of tiers: each row is where the band starts and its percent.
 * `summary` lists each band's range under the rows; leave it off where a chart
 * already shows them.
 */
function TierEditor({ tiers, onChange, summary = true }) {
  const ranges = tierRanges(
    tiers.filter((t) => t.from !== '' && Number(t.rate) > 0)
      .map((t) => ({ from: Number(t.from), rate: Number(t.rate) }))
      .sort((a, b) => a.from - b.from)
  )
  const set = (i, patch) => onChange(tiers.map((t, j) => (j === i ? { ...t, ...patch } : t)))
  return (
    <div>
      <table className="data-table" style={{ marginBottom: 8 }}>
        <thead>
          <tr>
            <th>Sales from</th>
            <th style={{ width: 110 }}>Commission %</th>
            <th style={{ width: 44 }} />
          </tr>
        </thead>
        <tbody>
          {tiers.map((t, i) => (
            <tr key={i}>
              <td><input type="number" min="0" step="0.01" value={t.from} placeholder="20000" onChange={(e) => set(i, { from: e.target.value })} /></td>
              <td><input type="number" min="0" max="100" step="0.1" value={t.rate} placeholder="1" onChange={(e) => set(i, { rate: e.target.value })} /></td>
              <td>
                <button className="icon-btn danger" aria-label="Remove tier" onClick={() => onChange(tiers.filter((_, j) => j !== i))}>×</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <button className="btn btn-outline btn-sm" onClick={() => onChange([...tiers, { from: '', rate: '' }])}>Add tier</button>
      {summary && ranges.length > 0 && (
        <div style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 10, lineHeight: 1.6 }}>
          {ranges.map((r) => <div key={r.from}>{r.range}: <strong>{r.rate}%</strong> of all sales</div>)}
          <div>Below {Number(ranges[0].from).toLocaleString('en-US')}: no commission</div>
        </div>
      )}
    </div>
  )
}

const asDraft = (tiers) => tiers.map((t) => ({ from: String(t.from), rate: String(t.rate) }))
const fromDraft = (tiers) => tiers
  .filter((t) => t.from !== '' || t.rate !== '')
  .map((t) => ({ from: Number(t.from) || 0, rate: Number(t.rate) || 0 }))

function CommissionRulesEditor({ onClose, onSaved }) {
  const { showError, showSuccess } = useAlert()
  const [draft, setDraft] = useState(null) // { defaultTiers, builtInDefault, roles }
  const [saving, saveError, runSave] = useAsync()

  useEffect(() => {
    api.get('/branch-dashboard/commission/rules')
      .then((d) => setDraft({
        defaultTiers: asDraft(d.defaultTiers),
        builtInDefault: d.builtInDefault,
        roles: d.roles.map((r) => ({ ...r, tiers: asDraft(r.tiers) })),
      }))
      .catch((err) => { showError(err.message); onClose() })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const setRole = (role, patch) => setDraft((d) => ({ ...d, roles: d.roles.map((r) => (r.role === role ? { ...r, ...patch } : r)) }))

  async function save() {
    await runSave(async () => {
      await api.put('/branch-dashboard/commission/rules', {
        defaultTiers: fromDraft(draft.defaultTiers),
        roles: draft.roles.map((r) => ({ role: r.role, mode: r.mode, tiers: fromDraft(r.tiers) })),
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
      {!draft ? (
        <div style={{ padding: 24, color: 'var(--text-muted)' }}>Loading…</div>
      ) : (
        <>
          <p style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 0 }}>
            A person&apos;s own sales for the month pick their tier, and that tier&apos;s percent is paid on <strong>all</strong> of those sales.
            With the standard tiers, selling 45,000 earns 1.5% of 45,000 = 675.
          </p>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8, marginBottom: 6 }}>
            <h4 style={{ margin: 0 }}>Default tiers</h4>
            <button className="btn btn-ghost btn-sm" onClick={() => setDraft((d) => ({ ...d, defaultTiers: asDraft(d.builtInDefault) }))}>
              Reset to standard
            </button>
          </div>
          <TierEditor tiers={draft.defaultTiers} onChange={(tiers) => setDraft((d) => ({ ...d, defaultTiers: tiers }))} />

          <h4 style={{ margin: '20px 0 4px' }}>Who earns commission</h4>
          <p style={{ fontSize: 12.5, color: 'var(--text-muted)', margin: '0 0 8px' }}>
            Tick the roles that earn commission. Ticked roles use the tiers above unless you give them their own.
            To give one branch different targets, use <strong>Budgets &amp; commission</strong> on the dashboard.
          </p>
          <div className="table-container">
            <table className="data-table">
              <tbody>
                {draft.roles.map((r) => {
                  const ticked = r.mode !== 'NONE'
                  return (
                    <tr key={r.role}>
                      <td>
                        <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontWeight: 600, cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            checked={ticked}
                            onChange={(e) => setRole(r.role, { mode: e.target.checked ? 'DEFAULT' : 'NONE' })}
                          />
                          {r.label}
                        </label>
                        {r.mode === 'OWN' && (
                          <div style={{ marginTop: 10 }}>
                            <TierEditor tiers={r.tiers} onChange={(tiers) => setRole(r.role, { tiers })} />
                          </div>
                        )}
                      </td>
                      <td style={{ textAlign: 'right', verticalAlign: 'top', whiteSpace: 'nowrap' }}>
                        {r.mode === 'DEFAULT' && (
                          <button
                            className="btn btn-ghost btn-sm"
                            // Start from the default so only the differences need typing.
                            onClick={() => setRole(r.role, { mode: 'OWN', tiers: r.tiers.length ? r.tiers : draft.defaultTiers })}
                          >
                            Own tiers
                          </button>
                        )}
                        {r.mode === 'OWN' && (
                          <button className="btn btn-ghost btn-sm" onClick={() => setRole(r.role, { mode: 'DEFAULT' })}>
                            Use default tiers
                          </button>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </>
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
  const { user } = useAuth()
  const { fmt } = useCurrency()
  const { can } = usePermissions()
  const { showError } = useAlert()
  const compact = useMediaQuery(COMPACT_QUERY)
  const canManage = can('branch_budgets.manage')
  const canCommission = can('commissions.manage')
  const short = useShortMoney()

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
    const of = `${num(totals[progressKey]).toFixed(0)}% of ${short(totals[key])}`
    return n < data.branches.length ? `${of} (${n} of ${data.branches.length} set)` : of
  }
  const focus = data?.focusBranchId != null ? data.branches.find((b) => b.branchId === data.focusBranchId) : null
  const totals = data?.totals
  // Commission is per branch, so a branch view shows only that branch's share.
  const myBranches = commission?.me?.branches || []
  const myFocus = focus ? myBranches.find((b) => b.branchId === focus.branchId) : null
  const team = commission?.team && focus
    ? commission.team.flatMap((t) => {
      const branches = t.branches.filter((b) => b.branchId === focus.branchId)
      if (!branches.length) return []
      const total = (key) => branches.reduce((s, b) => s + b[key], 0)
      return [{ ...t, branches, sales: total('sales'), earned: total('earned'), transactions: total('transactions') }]
    }).sort((a, b) => b.sales - a.sales)
    : commission?.team
  const teamEarned = team && focus ? team.reduce((s, t) => s + t.earned, 0) : commission?.totalEarned
  const inFocus = (list) => (focus ? (list || []).filter((x) => x.branchId === focus.branchId) : list || [])

  return (
    <div className="overview-page">
      <div className="overview-header bd-header">
        <div>
          <h2 style={{ margin: 0 }}>Branch Dashboard</h2>
          <div style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 4 }}>
            {focus ? focus.branchName : 'All branches'} · {monthLabel(month)}
          </div>
        </div>
        <div className="bd-controls">
          <div className="bd-controls-row">
            {branches.length > 1 && !selectedBranchId && (
              <select className="bd-select" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
                <option value="">All branches</option>
                {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            )}
            <div className="bd-month">
              <button className="icon-btn" onClick={() => setMonth(shiftMonth(month, -1))} aria-label="Previous month"><ChevronLeft size={16} /></button>
              <input type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
              <button className="icon-btn" onClick={() => setMonth(shiftMonth(month, 1))} aria-label="Next month"><ChevronRight size={16} /></button>
            </div>
            <button className="icon-btn" onClick={() => load(true)} aria-label="Refresh" title="Refresh">
              <RefreshCw size={15} strokeWidth={2} />
            </button>
          </div>
          {(canCommission || canManage) && (
          <div className="bd-controls-row">
          {canCommission && (
            <button className="btn btn-outline btn-sm" onClick={() => setEditingRules(true)} style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <Award size={14} strokeWidth={2} /> Commission rules
            </button>
          )}
          {canManage && (
            <button className="btn btn-primary btn-sm" onClick={() => setEditing(true)} style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <Target size={14} strokeWidth={2} /> {canCommission ? 'Budgets & commission' : 'Set budgets'}
            </button>
          )}
          </div>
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
          {!focus && commission?.me && myBranches.length === 0 && (
            <div role="note" className="cm-note">
              You have no primary branch, so you earn no commission yet. Ask an admin to set one in Users.
            </div>
          )}
          {!focus && myBranches.length > 0 && (
            <>
              <div className="bd-tiles" style={{ marginBottom: 8 }}>
                {myBranches.map((b) => (
                  <CommissionTile key={b.branchId ?? 'none'} me={b} fmt={fmt} short={short} wide
                    branchName={myBranches.length > 1 ? b.branchName || 'No branch' : null} />
                ))}
              </div>
              {user?.id != null && (
                <Link className="cm-link" to={commissionDetailsPath(user.id, month)}>My commission details</Link>
              )}
            </>
          )}

          {focus && !focus.budgetSet && (
            <div role="note" style={{ border: '1px solid var(--warning)', background: 'var(--warning-light)', padding: '12px 14px', borderRadius: 10, marginBottom: 18, fontSize: 13.5 }}>
              No budget is set for {focus.branchName} in {monthLabel(month)}.{' '}
              {canManage ? `Use ${canCommission ? 'Budgets & commission' : 'Set budgets'} to give it an overhead and sales target.` : 'Ask an admin to set its overhead and sales targets.'}
            </div>
          )}

          {focus ? (
            <>
              {data.branches.length === 1 && branchId && branches.length > 1 && !selectedBranchId && (
                <button className="btn btn-outline btn-sm" onClick={() => setBranchId('')} style={{ display: 'flex', alignItems: 'center', gap: 5, marginBottom: 14 }}>
                  <ArrowLeft size={13} /> All branches
                </button>
              )}
              <BranchDetail row={focus} detail={data.detail} calendar={data.calendar} fmt={fmt} compact={compact} me={myFocus} />
            </>
          ) : (
            <>
              <div className="bd-stats"><ReportStats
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
              /></div>
              <p style={{ fontSize: 13, color: 'var(--text-muted)', margin: '0 0 10px' }}>
                Click a branch to see its targets, daily pace and running costs.
              </p>
              <BranchTable rows={data.branches} totals={totals} fmt={fmt} onOpen={(id) => setBranchId(String(id))} />
            </>
          )}
          {team && <TeamCommission team={team} totalEarned={teamEarned} fmt={fmt} month={month}
            unowned={inFocus(commission.unowned)} clashes={inFocus(commission.clashes)} />}
        </>
      )}

      {editingRules && (
        <CommissionRulesEditor onClose={() => setEditingRules(false)} onSaved={() => { setEditingRules(false); load(true) }} />
      )}

      {editing && (
        <BudgetEditor
          month={month}
          branchSales={Object.fromEntries((data?.branches || []).map((b) => [b.branchId, b.sales]))}
          onClose={() => setEditing(false)}
          onSaved={() => { setEditing(false); load(true) }}
        />
      )}
    </div>
  )
}
