import { useEffect, useState, useCallback } from 'react'
import { api } from '../../api/client'
import { useAuth } from '../../context/AuthContext'
import Modal from '../Modal'
import { LoadingRow } from '../LoadingRow'
import { useTabRefresh } from '../../hooks/useTabRefresh'
import {
  ShieldCheck, Search, Filter, Download, RefreshCw,
  Clock, User, Tag, Eye, ChevronLeft, ChevronRight, Activity, Calendar
} from 'lucide-react'
import { fmtDate } from '../../utils/dateFormat'

const ACTION_COLORS = {
  CREATE_SALE: 'badge-success',
  CREATE_PRODUCT: 'badge-success',
  CREATE_USER: 'badge-success',
  CREATE_EXPENSE: 'badge-success',
  CREATE_BRANCH: 'badge-success',
  CREATE_TRANSFER: 'badge-info',
  BULK_TRANSFER: 'badge-info',
  LOGIN_SUCCESS: 'badge-info',
  UPDATE_PRODUCT: 'badge-warning',
  UPDATE_USER: 'badge-warning',
  UPDATE_EXPENSE: 'badge-warning',
  UPDATE_ROLE_PERMISSIONS: 'badge-warning',
  UPDATE_USER_PERMISSIONS: 'badge-warning',
  ADJUST_STOCK: 'badge-warning',
  RESTOCK: 'badge-success',
  CANCEL_SALE: 'badge-danger',
  DELETE_SALE: 'badge-danger',
  BULK_DELETE_SALES: 'badge-danger',
  DEACTIVATE_USER: 'badge-danger',
  DELETE_PRODUCT: 'badge-danger',
  DELETE_EXPENSE: 'badge-danger',
  DELETE_TRANSFER: 'badge-danger',
  LOGIN_FAILED: 'badge-danger',
}

const ROLE_BADGES = {
  ADMIN: 'badge-danger',
  BRANCH_MANAGER: 'badge-purple',
  MANAGER: 'badge-warning',
  CASHIER: 'badge-info',
}

export default function AuditLogs() {
  const { user } = useAuth()
  const [logs, setLogs] = useState([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [totalPages, setTotalPages] = useState(1)
  const [limit] = useState(50)
  const [stats, setStats] = useState({ totalSystemLogs: 0, todayCount: 0 })
  const [tableLoading, setTableLoading] = useState(true)

  // Filters
  const [search, setSearch] = useState('')
  const [selectedEntity, setSelectedEntity] = useState('')
  const [selectedAction, setSelectedAction] = useState('')
  const [selectedUserId, setSelectedUserId] = useState('')
  const [selectedBranchId, setSelectedBranchId] = useState('')
  const [startDate, setStartDate] = useState('')
  const [endDate, setEndDate] = useState('')

  // Filter options
  const [filterOptions, setFilterOptions] = useState({ entities: [], actions: [], users: [] })
  const [branches, setBranches] = useState([])

  // Details modal
  const [activeLog, setActiveLog] = useState(null)

  const loadFilters = useCallback(async () => {
    try {
      const [fData, bData] = await Promise.all([
        api.get('/audit-logs/filters'),
        api.get('/branches'),
      ])
      setFilterOptions(fData)
      setBranches(bData)
    } catch (err) {
      console.error('Failed to load audit filters:', err)
    }
  }, [])

  const loadLogs = useCallback(async (p = page, silent = false) => {
    if (!silent) setTableLoading(true)
    try {
      const params = new URLSearchParams()
      params.append('page', p)
      params.append('limit', limit)
      if (search.trim()) params.append('search', search.trim())
      if (selectedEntity) params.append('entity', selectedEntity)
      if (selectedAction) params.append('action', selectedAction)
      if (selectedUserId) params.append('userId', selectedUserId)
      if (selectedBranchId) params.append('branchId', selectedBranchId)
      if (startDate) params.append('startDate', startDate)
      if (endDate) params.append('endDate', endDate)

      const res = await api.get(`/audit-logs?${params.toString()}`)
      setLogs(res.logs || [])
      setTotal(res.total || 0)
      setPage(res.page || 1)
      setTotalPages(res.totalPages || 1)
      if (res.stats) setStats(res.stats)
    } catch (err) {
      console.error('Failed to load audit logs:', err)
    } finally {
      if (!silent) setTableLoading(false)
    }
  }, [page, limit, search, selectedEntity, selectedAction, selectedUserId, selectedBranchId, startDate, endDate])

  useEffect(() => {
    loadFilters()
  }, [loadFilters])

  useEffect(() => {
    loadLogs(1)
  }, [selectedEntity, selectedAction, selectedUserId, selectedBranchId, startDate, endDate])

  useTabRefresh('audit-logs', () => loadLogs(page, true))

  function handleSearchSubmit(e) {
    e.preventDefault()
    loadLogs(1)
  }

  function handleResetFilters() {
    setSearch('')
    setSelectedEntity('')
    setSelectedAction('')
    setSelectedUserId('')
    setSelectedBranchId('')
    setStartDate('')
    setEndDate('')
    loadLogs(1)
  }

  function exportCSV() {
    if (!logs.length) return
    const headers = ['ID', 'Timestamp', 'Employee', 'Role', 'Action', 'Entity', 'Entity ID', 'Branch', 'IP Address', 'Details']
    const headers = ['ID', 'Timestamp', 'Employee', 'Role', 'Action', 'Entity', 'Entity ID', 'Branch', 'Details']
    const rows = logs.map(l => [
      l.id,
      new Date(l.createdAt).toLocaleString(),
      `"${(l.userName || '').replace(/"/g, '""')}"`,
      l.userRole || '',
      l.action || '',
      l.entity || '',
      l.entityId || '',
      l.branch?.name || '',
      l.ipAddress || '',
      `"${(l.details || '').replace(/"/g, '""')}"`,
    ])

    const csvContent = 'data:text/csv;charset=utf-8,' + [headers.join(','), ...rows.map(e => e.join(','))].join('\n')
    const encodedUri = encodeURI(csvContent)
    const link = document.createElement('a')
    link.setAttribute('href', encodedUri)
    link.setAttribute('download', `audit-logs-${new Date().toISOString().slice(0, 10)}.csv`)
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
  }

  function formatDetailsSnippet(details) {
    if (!details) return <span style={{ color: 'var(--text-light)' }}>—</span>
    try {
      const parsed = JSON.parse(details)
      if (typeof parsed === 'object' && parsed !== null) {
        return (
          <span style={{ fontFamily: 'monospace', fontSize: 12 }}>
            {Object.entries(parsed).slice(0, 3).map(([k, v]) => `${k}: ${v}`).join(', ')}
            {Object.keys(parsed).length > 3 ? ' …' : ''}
          </span>
        )
      }
    } catch {}
    return details.length > 60 ? details.slice(0, 60) + '…' : details
  }

  return (
    <div>
      <div className="section-header" style={{ alignItems: 'flex-start' }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
            <h2 style={{ margin: 0 }}>Audit Logs</h2>
            <span className="badge badge-danger" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <ShieldCheck size={12} /> Sys Admin Only
            </span>
          </div>
          <p style={{ margin: 0, fontSize: 13, color: 'var(--text-muted)' }}>
            Comprehensive, tamper-evident audit trail recording all employee actions and security events.
          </p>
        </div>

        <div style={{ display: 'flex', gap: 8 }}>
          <button className="btn btn-outline" onClick={exportCSV} disabled={logs.length === 0} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Download size={15} /> Export CSV
          </button>
          <button className="btn btn-outline" onClick={() => loadLogs(page)} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <RefreshCw size={15} /> Refresh
          </button>
        </div>
      </div>

      {/* Summary KPI Cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 14, marginBottom: 18 }}>
        <div style={{ background: 'var(--surface)', padding: 14, borderRadius: 10, border: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 12 }}>
          <div style={{ width: 40, height: 40, borderRadius: 8, background: 'rgba(0, 102, 204, 0.12)', color: 'var(--primary)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <Activity size={20} />
          </div>
          <div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600, textTransform: 'uppercase' }}>Total Logged Actions</div>
            <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--text)' }}>{stats.totalSystemLogs.toLocaleString()}</div>
          </div>
        </div>

        <div style={{ background: 'var(--surface)', padding: 14, borderRadius: 10, border: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 12 }}>
          <div style={{ width: 40, height: 40, borderRadius: 8, background: 'rgba(40, 167, 69, 0.12)', color: 'var(--success, #28a745)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <Clock size={20} />
          </div>
          <div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600, textTransform: 'uppercase' }}>Actions Today</div>
            <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--text)' }}>{stats.todayCount.toLocaleString()}</div>
          </div>
        </div>

        <div style={{ background: 'var(--surface)', padding: 14, borderRadius: 10, border: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 12 }}>
          <div style={{ width: 40, height: 40, borderRadius: 8, background: 'rgba(111, 66, 193, 0.12)', color: '#6f42c1', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <User size={20} />
          </div>
          <div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600, textTransform: 'uppercase' }}>Active Employees</div>
            <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--text)' }}>{filterOptions.users.length}</div>
          </div>
        </div>
      </div>

      {/* Filter Toolbar */}
      <div style={{ background: 'var(--surface)', padding: 14, borderRadius: 10, border: '1px solid var(--border)', marginBottom: 16 }}>
        <form onSubmit={handleSearchSubmit} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10 }}>
          {/* Search box */}
          <div style={{ position: 'relative', gridColumn: 'span 2' }}>
            <Search size={15} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search keyword, employee, details..."
              style={{ width: '100%', paddingLeft: 32, fontSize: 13 }}
            />
          </div>

          {/* Entity Filter */}
          <select value={selectedEntity} onChange={(e) => setSelectedEntity(e.target.value)} style={{ fontSize: 13 }}>
            <option value="">All Entities</option>
            {filterOptions.entities.map((ent) => (
              <option key={ent} value={ent}>{ent}</option>
            ))}
          </select>

          {/* Action Filter */}
          <select value={selectedAction} onChange={(e) => setSelectedAction(e.target.value)} style={{ fontSize: 13 }}>
            <option value="">All Actions</option>
            {filterOptions.actions.map((act) => (
              <option key={act} value={act}>{act}</option>
            ))}
          </select>

          {/* Employee Filter */}
          <select value={selectedUserId} onChange={(e) => setSelectedUserId(e.target.value)} style={{ fontSize: 13 }}>
            <option value="">All Employees</option>
            {filterOptions.users.map((u) => (
              <option key={u.id} value={u.id}>{u.fullName} ({u.username})</option>
            ))}
          </select>

          {/* Branch Filter */}
          <select value={selectedBranchId} onChange={(e) => setSelectedBranchId(e.target.value)} style={{ fontSize: 13 }}>
            <option value="">All Branches</option>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>{b.name}</option>
            ))}
          </select>

          {/* Start Date */}
          <input
            type="date"
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
            title="Start Date"
            style={{ fontSize: 13 }}
          />

          {/* End Date */}
          <input
            type="date"
            value={endDate}
            onChange={(e) => setEndDate(e.target.value)}
            title="End Date"
            style={{ fontSize: 13 }}
          />

          {/* Filter action buttons */}
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="submit" className="btn btn-primary" style={{ flex: 1 }}>Filter</button>
            <button type="button" className="btn btn-outline" onClick={handleResetFilters} title="Reset filters">Reset</button>
          </div>
        </form>
      </div>

      {/* Logs Table */}
      <div className="table-container">
        <table className="data-table">
          <thead>
            <tr>
              <th style={{ width: 140 }}>Timestamp</th>
              <th>Employee</th>
              <th style={{ width: 110 }}>Role</th>
              <th>Action</th>
              <th style={{ width: 110 }}>Entity</th>
              <th>Branch</th>
              <th>Details</th>
              <th style={{ width: 110 }}>IP Address</th>
              <th style={{ width: 60, textAlign: 'center' }}>View</th>
            </tr>
          </thead>
          <tbody>
            {tableLoading && <LoadingRow cols={9} />}
            {tableLoading && <LoadingRow cols={8} />}
            {!tableLoading && logs.length === 0 && (
              <tr>
                <td colSpan={9} style={{ textAlign: 'center', padding: '36px 0', color: 'var(--text-muted)' }}>
                <td colSpan={8} style={{ textAlign: 'center', padding: '36px 0', color: 'var(--text-muted)' }}>
                  No audit log entries matching your criteria.
                </td>
              </tr>
            )}
            {!tableLoading && logs.map((log) => (
              <tr key={log.id}>
                <td style={{ fontSize: 12, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                  {new Date(log.createdAt).toLocaleString(undefined, {
                    month: 'short',
                    day: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                  })}
                </td>
                <td style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>
                  {log.userName}
                </td>
                <td>
                  <span className={`badge ${ROLE_BADGES[log.userRole] || 'badge-warning'}`}>
                    {log.userRole}
                  </span>
                </td>
                <td>
                  <span className={`badge ${ACTION_COLORS[log.action] || 'badge-info'}`} style={{ fontFamily: 'monospace', fontSize: 11 }}>
                    {log.action}
                  </span>
                </td>
                <td style={{ whiteSpace: 'nowrap', fontSize: 13 }}>
                  <strong>{log.entity}</strong> {log.entityId ? <span style={{ color: 'var(--text-muted)' }}>#{log.entityId}</span> : null}
                </td>
                <td style={{ fontSize: 13, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                  {log.branch?.name || <span style={{ color: 'var(--text-light)' }}>—</span>}
                </td>
                <td style={{ fontSize: 12, maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={log.details || ''}>
                  {formatDetailsSnippet(log.details)}
                </td>
                <td style={{ fontFamily: 'monospace', fontSize: 11, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                  {log.ipAddress || '—'}
                </td>
                <td style={{ textAlign: 'center' }}>
                  <button className="icon-btn primary" title="View Full Details" onClick={() => setActiveLog(log)}>
                    <Eye size={13} strokeWidth={2} />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Pagination Bar */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 14, fontSize: 13, color: 'var(--text-muted)' }}>
        <div>
          Showing {logs.length > 0 ? (page - 1) * limit + 1 : 0} to {Math.min(page * limit, total)} of {total.toLocaleString()} entries
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            className="btn btn-outline btn-sm"
            disabled={page <= 1 || tableLoading}
            onClick={() => loadLogs(page - 1)}
            style={{ display: 'flex', alignItems: 'center', gap: 4 }}
          >
            <ChevronLeft size={14} /> Previous
          </button>
          <span>Page {page} of {totalPages}</span>
          <button
            className="btn btn-outline btn-sm"
            disabled={page >= totalPages || tableLoading}
            onClick={() => loadLogs(page + 1)}
            style={{ display: 'flex', alignItems: 'center', gap: 4 }}
          >
            Next <ChevronRight size={14} />
          </button>
        </div>
      </div>

      {/* Detail Modal */}
      {activeLog && (
        <Modal
          title={`Audit Log Entry #${activeLog.id}`}
          onClose={() => setActiveLog(null)}
          footer={<button className="btn btn-primary" onClick={() => setActiveLog(null)}>Close</button>}
        >
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 14 }}>
            <div>
              <span style={{ fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', display: 'block' }}>Timestamp</span>
              <strong>{new Date(activeLog.createdAt).toLocaleString()}</strong>
            </div>
            <div>
              <span style={{ fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', display: 'block' }}>Employee / User</span>
              <strong>{activeLog.userName}</strong> <span className={`badge ${ROLE_BADGES[activeLog.userRole] || 'badge-warning'}`} style={{ marginLeft: 6 }}>{activeLog.userRole}</span>
            </div>
            <div>
              <span style={{ fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', display: 'block' }}>Action</span>
              <span className={`badge ${ACTION_COLORS[activeLog.action] || 'badge-info'}`} style={{ fontFamily: 'monospace' }}>{activeLog.action}</span>
            </div>
            <div>
              <span style={{ fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', display: 'block' }}>Entity</span>
              <strong>{activeLog.entity}</strong> {activeLog.entityId ? `(#${activeLog.entityId})` : ''}
            </div>
            <div>
              <span style={{ fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', display: 'block' }}>Branch</span>
              <span>{activeLog.branch?.name || 'All / General'}</span>
            </div>
            <div>
              <span style={{ fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', display: 'block' }}>IP Address</span>
              <span style={{ fontFamily: 'monospace' }}>{activeLog.ipAddress || 'Not recorded'}</span>
            </div>
          </div>

          <div>
            <span style={{ fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', display: 'block', marginBottom: 6 }}>Details Payload</span>
            <pre style={{
              background: 'var(--bg, #f8f9fa)',
              padding: 12,
              borderRadius: 8,
              border: '1px solid var(--border)',
              fontSize: 12,
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              maxHeight: 250,
              overflowY: 'auto',
            }}>
              {(() => {
                if (!activeLog.details) return 'No extra details recorded.'
                try {
                  const p = JSON.parse(activeLog.details)
                  return JSON.stringify(p, null, 2)
                } catch {
                  return activeLog.details
                }
              })()}
            </pre>
          </div>
        </Modal>
      )}
    </div>
  )
}

