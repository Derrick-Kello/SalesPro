import { useEffect, useState } from 'react'
import { api } from '../../api/client'
import { useAuth } from '../../context/AuthContext'
import { useBranch } from '../../context/BranchContext'
import { useCurrency } from '../../context/CurrencyContext'
import WarehouseReportSection from './WarehouseReportSection'
import SalesReportSection from './SalesReportSection'
import PaymentsReportSection from './PaymentsReportSection'
import ProfitLossReportSection from './ProfitLossReportSection'
import UserReportSection from './UserReportSection'
import StockAlertsSection from './StockAlertsSection'
import BranchesReportSection from './BranchesReportSection'
import ShippingReportSection from './ShippingReportSection'
import ExpensesReportSection from './ExpensesReportSection'
import Modal from '../Modal'
import RefreshButton from '../RefreshButton'
import { fmtDate } from '../../utils/dateFormat'
import DateRangeFilter from '../DateRangeFilter'
import { FileDown, FileText } from 'lucide-react'
import { makeMoney, downloadReportCsv, downloadReportPdf } from '../../utils/reportExport'
import { buildReportModel, exportLayoutsFor } from '../../utils/reportModels'

export default function Reports({ subSection = 'sales-report' }) {
  const { user } = useAuth()
  const { selectedBranchId } = useBranch()
  const { fmt, currency } = useCurrency()
  const isAdmin = user?.role === 'ADMIN'

  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(false)
  const [startDate, setStartDate] = useState('')
  const [endDate, setEndDate] = useState('')
  const [branches, setBranches] = useState([])
  const [warehouses, setWarehouses] = useState([])
  const [reportBranchId, setReportBranchId] = useState(null)
  const [reportWarehouseId, setReportWarehouseId] = useState(null)
  const [expenseCategories, setExpenseCategories] = useState([])
  const [reportCategoryId, setReportCategoryId] = useState(null)
  const [exportFormat, setExportFormat] = useState(null)
  const [exportLayout, setExportLayout] = useState('both')

  // The warehouse report has no branch picker — warehouses are their own
  // ledger and outlet-level figures live on the Branches Report instead. Admins
  // therefore always see every warehouse; managers stay scoped to their branch.
  const branchPickerReport = subSection !== 'warehouse-report'

  // Admins pick from every branch. Anyone else assigned to more than one branch
  // (General Manager, supervisors) picks from their own; the server only honours
  // a branch they are assigned to, and with none picked it covers all of them.
  const canPickBranch = isAdmin || branches.length > 1
  const pickedBranchId =
    reportBranchId != null && (isAdmin || branches.some((b) => b.id === reportBranchId))
      ? reportBranchId
      : null

  // Non-admins send no branch unless they pick one: the server then covers every
  // branch they are assigned to, the same way an admin's "All branches" works.
  const effectiveBranchId = branchPickerReport
    ? (isAdmin ? (reportBranchId ?? selectedBranchId) : pickedBranchId)
    : null

  // The picker list, which also lets exports name the branch.
  useEffect(() => {
    if (!user) return
    api.get(isAdmin ? '/branches' : '/branches?assignedOnly=true')
      .then((br) => setBranches(Array.isArray(br) ? br : []))
      .catch(() => {})
  }, [isAdmin, user?.id])

  useEffect(() => {
    if (subSection === 'warehouse-report') {
      api.get('/warehouses').then(setWarehouses).catch(() => setWarehouses([]))
    }
    if (subSection === 'expenses-report') {
      api.get('/expenses/categories').then(setExpenseCategories).catch(() => setExpenseCategories([]))
    }
  }, [subSection])

  // Layout ids are per report ('grids' means nothing on Payments), so switching
  // reports falls back to the one option every report offers.
  useEffect(() => { setExportLayout('both'); setExportFormat(null) }, [subSection])

  const warehousesForFilter = warehouses.filter(
    (w) =>
      !effectiveBranchId ||
      w.branchId === effectiveBranchId ||
      w.branchId == null,
  )

  useEffect(() => {
    if (subSection !== 'warehouse-report') return
    if (reportWarehouseId == null) return
    if (!warehousesForFilter.some((w) => w.id === reportWarehouseId)) {
      setReportWarehouseId(null)
    }
  }, [subSection, effectiveBranchId, warehouses, reportWarehouseId])

  // Date inputs are only applied when the user picks a complete date (or on subSection/branch change).
  // Do NOT include startDate/endDate in the effect — DateRangeFilter calls loadWithDates directly
  // once both values are complete, avoiding partial-date requests.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { loadWithDates(startDate, endDate) }, [subSection, effectiveBranchId, reportWarehouseId, reportCategoryId])

  /** `silent` keeps the current report on screen while it reloads. */
  async function loadWithDates(s = startDate, e = endDate, { silent = false } = {}) {
    if (!silent) { setLoading(true); setData(null) }
    try {
      const params = new URLSearchParams()
      if (s) params.append('startDate', s)
      if (e) params.append('endDate', e)
      if (effectiveBranchId) params.append('branchId', effectiveBranchId)
      const qs = params.toString() ? '?' + params : ''

      if (subSection === 'warehouse-report') {
        const wp = new URLSearchParams()
        if (reportWarehouseId) wp.append('warehouseId', reportWarehouseId)
        if (s) wp.append('startDate', s)
        if (e) wp.append('endDate', e)
        if (effectiveBranchId) wp.append('branchId', effectiveBranchId)
        const wqs = wp.toString() ? '?' + wp : ''
        setData(await api.get(`/reports/warehouse${wqs}`))
        return
      }

      if (subSection === 'sales-report') {
        setData(await api.get(`/reports/products${qs}`))
      } else if (subSection === 'payments') {
        setData(await api.get(`/reports/weekly${qs}`))
      } else if (subSection === 'profit-loss') {
        setData(await api.get(`/reports/profit-loss${qs}`))
      } else if (subSection === 'user-report') {
        setData(await api.get(`/reports/cashiers${qs}`))
      } else if (subSection === 'stock-alerts') {
        setData(await api.get(`/reports/inventory${qs}`))
      } else if (subSection === 'branches-report') {
        setData(await api.get(`/reports/branches${qs}`))
      } else if (subSection === 'shipping-report') {
        setData(await api.get(`/reports/shipping${qs}`))
      } else if (subSection === 'expenses-report') {
        if (reportCategoryId) params.append('categoryId', reportCategoryId)
        setData(await api.get(`/reports/expenses${params.toString() ? '?' + params : ''}`))
      }
    } catch (err) {
      if (!silent) setData({ error: err.message })
    } finally {
      if (!silent) setLoading(false)
    }
  }

  const titles = {
    'sales-report': 'Sales Report',
    'payments': 'Payments Report',
    'profit-loss': 'Profit & Loss',
    'user-report': 'User Report',
    'stock-alerts': 'Product Quality & Stock Alerts',
    'warehouse-report': 'Warehouse Report',
    'branches-report': 'Branches Report',
    'shipping-report': 'Shipping Report',
    'expenses-report': 'Expenses Report',
  }

  const canExport = !loading && !!data && !data.error

  function currentModel(layout = 'both') {
    const branchLabel = effectiveBranchId
      ? (branches.find(b => b.id === effectiveBranchId)?.name ?? `Branch #${effectiveBranchId}`)
      : (isAdmin ? 'All branches' : branches.length === 1 ? branches[0].name : 'All my branches')
    const warehouseLabel = reportWarehouseId
      ? (warehouses.find(w => w.id === reportWarehouseId)?.name ?? `Warehouse #${reportWarehouseId}`)
      : 'All warehouses'

    const meta = [
      `Period: ${startDate || endDate ? `${startDate ? fmtDate(startDate) : 'start'} → ${endDate ? fmtDate(endDate) : 'today'}` : 'All time'}`,
      `Branch: ${branchLabel}`,
    ]
    if (subSection === 'warehouse-report') {
      meta[1] = `Scope: ${isAdmin ? 'All warehouses' : branchLabel}`
      meta.push(`Warehouse: ${warehouseLabel}`)
    }
    if (subSection === 'expenses-report') {
      meta.push(`Category: ${reportCategoryId ? (expenseCategories.find(c => c.id === reportCategoryId)?.name ?? `Category #${reportCategoryId}`) : 'All categories'}`)
    }
    if (subSection === 'payments') meta[0] = 'Period: last 7 days'
    if (subSection === 'stock-alerts') meta[0] = 'Period: current stock levels'
    meta.push(`Amounts in ${currency?.code || ''}`.trim())
    meta.push(`Exported by: ${user?.fullName || user?.username || '—'}`)

    return buildReportModel({
      type: subSection,
      data,
      title: titles[subSection] || 'Report',
      meta,
      money: makeMoney(currency?.code),
      layout,
    })
  }

  // Every report ships in more than one shape (grids / detail tables, or
  // summary / detail), so the download asks what to include first.
  const exportLayouts = exportLayoutsFor(subSection)

  function startExport(format) {
    if (exportLayouts.length) { setExportFormat(format); return }
    download(format, 'both')
  }

  function download(format, layout) {
    const model = currentModel(layout)
    if (format === 'csv') downloadReportCsv(model)
    else downloadReportPdf(model)
    setExportFormat(null)
  }

  return (
    <div>
      <div className="section-header" style={{ marginBottom: 16 }}>
        <div className="section-title">
          <h2>{titles[subSection] || 'Reports'}</h2>
          <RefreshButton onRefresh={() => loadWithDates(startDate, endDate, { silent: true })} />
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-start' }}>
          {canPickBranch && branchPickerReport && branches.length > 0 && (
            <select
              value={(isAdmin ? reportBranchId : pickedBranchId) ?? ''}
              onChange={e => setReportBranchId(e.target.value ? parseInt(e.target.value) : null)}
              style={{ minWidth: 140 }}
            >
              <option value="">{isAdmin ? 'All Branches' : 'All my branches'}</option>
              {branches.filter(b => b.isActive).map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          )}
          {subSection === 'warehouse-report' && (
            <select
              value={reportWarehouseId ?? ''}
              onChange={e =>
                setReportWarehouseId(e.target.value ? parseInt(e.target.value, 10) : null)
              }
              style={{ minWidth: 180 }}
            >
              <option value="">All warehouses</option>
              {warehousesForFilter.filter((w) => w.isActive !== false).map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}{w.branch?.name ? ` · ${w.branch.name}` : ''}
                </option>
              ))}
            </select>
          )}
          {subSection === 'expenses-report' && (
            <select
              value={reportCategoryId ?? ''}
              onChange={e => setReportCategoryId(e.target.value ? parseInt(e.target.value, 10) : null)}
              style={{ minWidth: 160 }}
            >
              <option value="">All categories</option>
              {expenseCategories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          )}
          {subSection !== 'stock-alerts' && (
            <DateRangeFilter
              startDate={startDate}
              endDate={endDate}
              onStartChange={setStartDate}
              onEndChange={setEndDate}
              onChange={(s, e) => loadWithDates(s, e)}
              loading={loading}
            />
          )}
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="btn btn-outline"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
              disabled={!canExport}
              title={canExport ? 'Download this report as CSV' : 'Nothing to export yet'}
              onClick={() => startExport('csv')}
            >
              <FileDown size={16} strokeWidth={2} /> CSV
            </button>
            <button
              type="button"
              className="btn btn-outline"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
              disabled={!canExport}
              title={canExport ? 'Download this report as PDF' : 'Nothing to export yet'}
              onClick={() => startExport('pdf')}
            >
              <FileText size={16} strokeWidth={2} /> PDF
            </button>
          </div>
        </div>
      </div>

      {loading && <p style={{ color: 'var(--text-muted)' }}>Loading…</p>}
      {data?.error && <p style={{ color: 'var(--danger)' }}>{data.error}</p>}
      {!loading && data && !data.error && (
        <ReportBody type={subSection} data={data} fmt={fmt} title={titles[subSection]} onRefresh={() => loadWithDates(startDate, endDate, { silent: true })} />
      )}

      {exportFormat && (
        <ExportLayoutModal
          reportTitle={titles[subSection] || 'Report'}
          options={exportLayouts}
          format={exportFormat}
          layout={exportLayout}
          onLayout={setExportLayout}
          onClose={() => setExportFormat(null)}
          onDownload={() => download(exportFormat, exportLayout)}
        />
      )}
    </div>
  )
}

function ExportLayoutModal({ reportTitle, options, format, layout, onLayout, onClose, onDownload }) {
  return (
    <Modal
      title={`Download ${reportTitle} (${format.toUpperCase()})`}
      onClose={onClose}
      footer={
        <>
          <button className="btn btn-outline" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" onClick={onDownload}>
            <FileDown size={15} strokeWidth={2.5} /> Download
          </button>
        </>
      }
    >
      <p style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 14, lineHeight: 1.5 }}>
        Choose what goes into the file. The header — period, branch and who exported it — is always included.
      </p>
      {options.map((opt) => (
        <label
          key={opt.id}
          style={{
            display: 'flex',
            gap: 10,
            alignItems: 'flex-start',
            padding: '12px 14px',
            marginBottom: 8,
            borderRadius: 10,
            cursor: 'pointer',
            border: `1.5px solid ${layout === opt.id ? 'var(--primary)' : 'var(--border)'}`,
            background: layout === opt.id ? 'var(--primary-light)' : 'var(--surface)',
          }}
        >
          <input
            type="radio"
            name="export-layout"
            checked={layout === opt.id}
            onChange={() => onLayout(opt.id)}
            style={{ marginTop: 3, width: 'auto' }}
          />
          <span>
            <span style={{ display: 'block', fontWeight: 700, fontSize: 13.5 }}>{opt.label}</span>
            <span style={{ display: 'block', fontSize: 12.5, color: 'var(--text-muted)', marginTop: 2, lineHeight: 1.45 }}>
              {opt.hint}
            </span>
          </span>
        </label>
      ))}
    </Modal>
  )
}

function ReportBody({ type, data, fmt, title = '', onRefresh }) {
  if (type === 'sales-report') return <SalesReportSection data={data} fmt={fmt} />
  if (type === 'payments') return <PaymentsReportSection data={data} fmt={fmt} />
  if (type === 'profit-loss') return <ProfitLossReportSection data={data} fmt={fmt} />
  if (type === 'user-report') return <UserReportSection data={data} fmt={fmt} />
  if (type === 'stock-alerts') return <StockAlertsSection data={data} />
  if (type === 'branches-report') return <BranchesReportSection data={data} fmt={fmt} title={title} />
  if (type === 'shipping-report') return <ShippingReportSection data={data} fmt={fmt} />
  if (type === 'expenses-report') return <ExpensesReportSection data={data} fmt={fmt} />

  if (type === 'warehouse-report') {
    return (
      <WarehouseReportSection
        data={data}
        fmt={fmt}
        title={title}
        onRefresh={onRefresh}
      />
    )
  }

  return null
}
