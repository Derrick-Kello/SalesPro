import { useEffect, useState } from 'react'
import { api } from '../../api/client'
import RefreshButton from '../RefreshButton'
import { useAuth } from '../../context/AuthContext'
import Modal from '../Modal'
import { LoadingRow, SaveBtn } from '../LoadingRow'
import { useAsync } from '../../hooks/useAsync'
import { useTabRefresh } from '../../hooks/useTabRefresh'
import { Plus, Pencil, UserX, KeyRound } from 'lucide-react'
import { useTableSelection } from '../../hooks/useTableSelection'
import { TableBulkBar, TableNumberCell, TableSelectCell, TableSelectHeader } from '../table/TableColumns'
import { bulkDeleteLoop } from '../../utils/bulkDelete'
import { useAlert } from '../../context/AlertContext'
import TempPasswordNotice from '../TempPasswordNotice'

const EMPTY = { fullName: '', username: '', role: 'CASHIER', branchId: '', branchIds: [], primaryBranchIds: [], isSuperPrimary: false }

/** Assigned branches with the primary ones first, the main one leading. */
function branchesPrimaryFirst(u) {
  const ids = u.branchIds && u.branchIds.length > 0 ? u.branchIds : (u.branchId ? [u.branchId] : [])
  const primaries = primariesOf(u)
  return [...primaries, ...ids.filter((id) => !primaries.includes(id))]
}

/** A user's primary branches, the main one first. */
function primariesOf(u) {
  const ids = u.primaryBranchIds || []
  return u.branchId ? [u.branchId, ...ids.filter((id) => id !== u.branchId)] : ids
}

const BUILT_IN_ROLES = [
  { key: 'CASHIER', label: 'Cashier' },
  { key: 'MANAGER', label: 'Manager' },
  { key: 'BRANCH_MANAGER', label: 'Branch Manager' },
  { key: 'ADMIN', label: 'Admin' },
]

const ROLE_COLORS = {
  ADMIN: 'badge-danger',
  BRANCH_MANAGER: 'badge-purple',
  MANAGER: 'badge-warning',
  CASHIER: 'badge-info',
}

export default function Users() {
  const { user: currentUser } = useAuth()
  const isBranchManager = currentUser?.role === 'BRANCH_MANAGER'
  const isAdmin = currentUser?.role === 'ADMIN'
  const { showError } = useAlert()
  const [users, setUsers]               = useState([])
  const [branches, setBranches]         = useState([])
  const [customRoles, setCustomRoles]   = useState({})
  const [modal, setModal]               = useState(false)
  const [form, setForm]                 = useState(EMPTY)
  const [editId, setEditId]             = useState(null)
  const [tableLoading, setTableLoading] = useState(true)
  const [saving, saveError, runSave, setSaveError] = useAsync()
  const [issued, setIssued]             = useState(null) // { fullName, username, tempPassword }
  const [resetting, setResetting]       = useState(false)
  // Who holds each branch as primary for commission: { earningRoles, holders }.
  const [commissionPrimaries, setCommissionPrimaries] = useState({ earningRoles: [], holders: [] })

  // Branch Manager cannot create or assign ADMIN accounts
  const availableBuiltInRoles = isBranchManager
    ? BUILT_IN_ROLES.filter((r) => r.key !== 'ADMIN')
    : BUILT_IN_ROLES

  const allRoleOptions = [
    ...availableBuiltInRoles,
    ...Object.entries(customRoles).map(([key, def]) => ({ key, label: def.name || key })),
  ]

  // Branch Manager can only assign their own supervised branches
  const assignableBranches = branches.filter((b) => {
    if (!b.isActive) return false
    if (isBranchManager) {
      const myBranchIds = currentUser?.branchIds || (currentUser?.branchId ? [currentUser.branchId] : [])
      return myBranchIds.includes(b.id)
    }
    return true
  })

  function roleName(role) {
    const found = BUILT_IN_ROLES.find((r) => r.key === role) || Object.entries(customRoles).find(([k]) => k === role)?.[1]
    return found?.label || found?.name || role
  }

  async function load(silent) {
    if (!silent) setTableLoading(true)
    try {
      const [u, b, rolesData, primaries] = await Promise.all([
        api.get('/users'),
        api.get('/branches'),
        api.get('/settings/roles').catch(() => ({ customRoles: {} })),
        api.get('/users/commission-primaries').catch(() => ({ earningRoles: [], holders: [] })),
      ])
      setUsers(u)
      setBranches(b)
      setCustomRoles(rolesData.customRoles || {})
      setCommissionPrimaries(primaries)
    } catch {} finally {
      if (!silent) setTableLoading(false)
    }
  }

  useEffect(() => { load() }, [])
  useTabRefresh('users', () => load(true))

  function openAdd() {
    setForm({
      ...EMPTY,
      branchIds: assignableBranches.length === 1 ? [assignableBranches[0].id] : [],
      primaryBranchIds: [],
    })
    setEditId(null)
    setSaveError('')
    setModal(true)
  }

  function openEdit(u) {
    const uBranchIds = u.branchIds || (u.branchId ? [u.branchId] : [])
    setForm({
      fullName: u.fullName,
      username: u.username,
      role: u.role,
      branchId: u.branchId ? String(u.branchId) : '',
      branchIds: uBranchIds,
      primaryBranchIds: primariesOf(u),
      isSuperPrimary: !!u.isSuperPrimary,
    })
    setEditId(u.id)
    setSaveError('')
    setModal(true)
  }

  /**
   * The person on commission who already holds `branchId` as primary, when the
   * role in the form earns commission too. Each branch can have only one.
   */
  function takenBy(branchId, role = form.role) {
    if (!commissionPrimaries.earningRoles.includes(role)) return null
    return commissionPrimaries.holders.find((h) => h.userId !== editId && h.branchIds.includes(branchId)) || null
  }

  /** Primaries with the main one first; the main one falls back to the first left. */
  function withPrimaries(prev, primaryBranchIds, main = prev.branchId) {
    const keep = main && primaryBranchIds.includes(parseInt(main, 10))
    return { ...prev, primaryBranchIds, branchId: keep ? String(main) : (primaryBranchIds[0] ? String(primaryBranchIds[0]) : '') }
  }

  function toggleBranchSelection(branchId) {
    const id = parseInt(branchId, 10)
    setForm((prev) => {
      const current = prev.branchIds || []
      const ticking = !current.includes(id)
      const next = ticking ? [...current, id] : current.filter((x) => x !== id)
      let primaries = (prev.primaryBranchIds || []).filter((x) => next.includes(x))
      // The first branch ticked becomes primary, unless someone on commission holds it.
      if (ticking && primaries.length === 0 && !takenBy(id, prev.role)) primaries = [id]
      return withPrimaries({ ...prev, branchIds: next }, primaries)
    })
  }

  function togglePrimary(id) {
    setForm((prev) => {
      const current = prev.primaryBranchIds || []
      const on = current.includes(id)
      // Only an admin can give someone more than one primary branch.
      const next = on ? current.filter((x) => x !== id) : isAdmin ? [...current, id] : [id]
      return withPrimaries(prev, next)
    })
  }

  // Someone an admin gave several primaries keeps them unless an admin changes it.
  const primariesLocked = !isAdmin && (form.primaryBranchIds || []).length > 1

  async function save() {
    if (!form.fullName || !form.username) {
      setSaveError('Full name and username are required')
      return
    }
    if (isBranchManager && (!form.branchIds || form.branchIds.length === 0)) {
      setSaveError('Please assign at least one branch that you supervise')
      return
    }

    await runSave(async () => {
      const primaryBranchId = form.branchId ? parseInt(form.branchId, 10) : (form.primaryBranchIds[0] || null)
      const payload = {
        fullName: form.fullName,
        role: form.role,
        branchIds: form.branchIds,
        branchId: primaryBranchId,
        primaryBranchId,
        primaryBranchIds: form.primaryBranchIds,
      }
      // Only an admin can grant or remove super primary.
      if (isAdmin) payload.isSuperPrimary = form.isSuperPrimary
      if (editId) {
        await api.put(`/users/${editId}`, payload)
      } else {
        payload.username = form.username.trim().toLowerCase()
        const created = await api.post('/users', payload)
        setIssued(created)
      }
      setModal(false)
      load(true)
    })
  }

  async function resetPassword() {
    if (!confirm(`Give ${form.fullName} a new temporary password? Their current password stops working.`)) return
    setResetting(true)
    setSaveError('')
    try {
      const updated = await api.put(`/users/${editId}`, { resetPassword: true })
      setModal(false)
      setIssued(updated)
      load(true)
    } catch (err) {
      setSaveError(err.message || 'Could not reset password')
    } finally {
      setResetting(false)
    }
  }

  async function deactivate(id) {
    if (!confirm('Deactivate this user?')) return
    await api.delete(`/users/${id}`)
    load(true)
  }

  const getBranchName = (branchId) => branches.find((b) => b.id === branchId)?.name || `Branch #${branchId}`

  const activeUsers = users.filter((u) => u.isActive)
  const { selectedIds, bulkDeleting, setBulkDeleting, toggle, toggleAll, allSelected, clear } =
    useTableSelection(activeUsers)

  async function deactivateSelected() {
    if (!selectedIds.length) return
    if (!confirm(`Deactivate ${selectedIds.length} user(s)?`)) return
    setBulkDeleting(true)
    try {
      await bulkDeleteLoop(api, '/users', selectedIds)
      clear()
      load(true)
    } catch (err) {
      showError(err.message || 'Bulk deactivate failed')
    } finally {
      setBulkDeleting(false)
    }
  }

  return (
    <div>
      <div className="section-header">
        <div>
          <div className="section-title"><h2>User Management</h2><RefreshButton onRefresh={() => load(true)} /></div>
          <p style={{ margin: 0, fontSize: 13, color: 'var(--text-muted)' }}>
            {isBranchManager
              ? 'Manage cashiers and staff for your supervised branches'
              : 'Manage system users, roles, and branch assignments'}
          </p>
        </div>
        <button className="btn btn-primary" onClick={openAdd}>
          <Plus size={15} strokeWidth={2.5} /> Add User
        </button>
      </div>

      <TableBulkBar
        selectedCount={selectedIds.length}
        onDelete={deactivateSelected}
        onClear={clear}
        deleting={bulkDeleting}
        entityLabel="user"
      />

      <div className="table-container">
        <table className="data-table">
          <thead>
            <tr>
              <TableSelectHeader
                checked={allSelected}
                disabled={tableLoading || activeUsers.length === 0}
                onChange={toggleAll}
              />
              <th style={{ width: 44, textAlign: 'center' }}>#</th>
              <th>Full Name</th>
              <th>Username</th>
              <th>Role</th>
              <th>Assigned Branches</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {tableLoading && <LoadingRow cols={8} />}
            {!tableLoading && users.length === 0 && (
              <tr>
                <td colSpan={8} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '32px 0' }}>
                  No users found
                </td>
              </tr>
            )}
            {!tableLoading && users.map((u, idx) => {
              const canModify = !isBranchManager || u.role !== 'ADMIN'
              const userBranchesList = branchesPrimaryFirst(u)

              return (
                <tr key={u.id}>
                  {u.isActive && canModify ? (
                    <TableSelectCell checked={selectedIds.includes(u.id)} onChange={(c) => toggle(u.id, c)} />
                  ) : (
                    <td />
                  )}
                  <TableNumberCell index={idx} />
                  <td style={{ fontWeight: 600 }}>{u.fullName}</td>
                  <td style={{ fontFamily: 'monospace', fontSize: 13, color: 'var(--text-muted)' }}>{u.username}</td>
                  <td>
                    <span className={`badge ${ROLE_COLORS[u.role] || 'badge-warning'}`}>
                      {roleName(u.role)}
                    </span>
                    {u.isSuperPrimary && (
                      <span
                        className="badge badge-success"
                        title="Confirms transfers into every assigned branch and its warehouses"
                        style={{ marginLeft: 4, whiteSpace: 'nowrap' }}
                      >
                        Super primary
                      </span>
                    )}
                  </td>
                  <td style={{ maxWidth: 220 }}>
                    {userBranchesList.length > 0 ? (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                        {userBranchesList.map((bId) => {
                          const primaries = primariesOf(u)
                          const primary = primaries.includes(bId)
                          const main = primaries.length > 1 && bId === u.branchId
                          return (
                            <span
                              key={bId}
                              className={`badge ${primary ? 'badge-purple' : 'badge-info'}`}
                              title={main
                                ? 'Main primary branch: commission, and where transfers wait for this user'
                                : primary ? 'Primary branch: this user earns commission on its sales' : undefined}
                              style={{ fontSize: 11, padding: '2px 7px', fontWeight: primary ? 700 : 500, whiteSpace: 'nowrap' }}
                            >
                              {getBranchName(bId)}{main ? ' · Main' : primary && userBranchesList.length > 1 ? ' · Primary' : ''}
                            </span>
                          )
                        })}
                      </div>
                    ) : (
                      <span style={{ color: 'var(--text-light)', fontSize: 13 }}>—</span>
                    )}
                  </td>
                  <td>
                    <span className={`badge ${u.isActive ? 'badge-success' : 'badge-danger'}`}>
                      {u.isActive ? 'Active' : 'Inactive'}
                    </span>
                  </td>
                  <td>
                    {canModify ? (
                      <div className="action-group">
                        <button className="icon-btn primary" title="Edit" onClick={() => openEdit(u)}>
                          <Pencil size={13} strokeWidth={2} />
                        </button>
                        {u.isActive && (
                          <button className="icon-btn danger" title="Deactivate" onClick={() => deactivate(u.id)}>
                            <UserX size={13} strokeWidth={2} />
                          </button>
                        )}
                      </div>
                    ) : (
                      <span style={{ fontSize: 11, color: 'var(--text-muted)', fontStyle: 'italic' }}>Protected</span>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {issued && <TempPasswordNotice user={issued} onClose={() => setIssued(null)} />}

      {modal && (
        <Modal
          title={editId ? 'Edit User' : 'Add User'}
          onClose={() => setModal(false)}
          footer={
            <>
              <button className="btn btn-outline" onClick={() => setModal(false)} disabled={saving}>
                Cancel
              </button>
              <SaveBtn loading={saving} onClick={save}>
                Save User
              </SaveBtn>
            </>
          }
        >
          <div className="form-row">
            <div className="form-group">
              <label>Full Name *</label>
              <input
                value={form.fullName}
                onChange={(e) => setForm((f) => ({ ...f, fullName: e.target.value }))}
                placeholder="e.g. Jane Smith"
                autoFocus
              />
            </div>
            <div className="form-group">
              <label>Username *</label>
              <input
                value={form.username}
                disabled={!!editId}
                onChange={(e) => setForm((f) => ({ ...f, username: e.target.value }))}
                placeholder="login username"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                style={editId ? { opacity: 0.55 } : {}}
              />
            </div>
          </div>

          <div className="form-row">
            <div className="form-group">
              <label>Password</label>
              {editId ? (
                <button type="button" className="btn btn-outline" onClick={resetPassword} disabled={resetting}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <KeyRound size={14} strokeWidth={2} /> {resetting ? 'Resetting…' : 'Reset password'}
                </button>
              ) : (
                <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-muted)', lineHeight: 1.5 }}>
                  An 8-character login code is created when you save. The user sets their own password
                  the first time they sign in.
                </p>
              )}
            </div>
            <div className="form-group">
              <label>Role</label>
              <select value={form.role} onChange={(e) => setForm((f) => ({ ...f, role: e.target.value }))}>
                {allRoleOptions.map((r) => (
                  <option key={r.key} value={r.key}>
                    {r.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Multiple Branch Assignment Checkbox Pills */}
          <div className="form-group" style={{ marginTop: 8 }}>
            <label style={{ fontWeight: 600, display: 'block', marginBottom: 4 }}>
              Branch Assignment (Multiple Supported)
            </label>
            <p style={{ fontSize: 12, color: 'var(--text-muted)', margin: '0 0 8px', lineHeight: 1.4 }}>
              Tick every branch this user can access, then mark their primary {isAdmin ? 'branches' : 'branch'}.
              Commission comes from every sale in a primary branch, whoever made it, and each branch can have only one
              primary person on commission.{isAdmin && ' With several primaries, the main one is where transfers wait for them to confirm what arrived.'}
            </p>

            {assignableBranches.length === 0 ? (
              <div style={{ color: 'var(--text-muted)', fontSize: 13, fontStyle: 'italic' }}>
                No active branches available for assignment.
              </div>
            ) : (
              <div style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
                gap: 8,
                padding: 10,
                borderRadius: 8,
                border: '1px solid var(--border)',
                background: 'var(--surface)',
                maxHeight: 240,
                overflowY: 'auto',
              }}>
                {assignableBranches.map((b) => {
                  const isChecked = (form.branchIds || []).includes(b.id)
                  const primaries = form.primaryBranchIds || []
                  const isPrimary = isChecked && primaries.includes(b.id)
                  const isMain = isPrimary && primaries.length > 1 && String(b.id) === String(form.branchId)
                  const holder = isChecked && !isPrimary ? takenBy(b.id) : null
                  return (
                    <label
                      key={b.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        padding: '6px 10px',
                        borderRadius: 6,
                        cursor: 'pointer',
                        background: isChecked ? 'rgba(0, 102, 204, 0.08)' : 'transparent',
                        border: isChecked ? '1px solid var(--primary)' : '1px solid transparent',
                        fontSize: 13,
                        fontWeight: isChecked ? 600 : 400,
                        transition: 'all 0.15s ease',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() => toggleBranchSelection(b.id)}
                        style={{ cursor: 'pointer', width: 'auto', flexShrink: 0 }}
                      />
                      <span style={{ flex: 1, textAlign: 'left' }}>{b.name}</span>
                      {holder && (
                        <span style={{ fontSize: 11, fontWeight: 500, color: 'var(--text-muted)' }} title={`${holder.fullName} already has ${b.name} as primary for commission`}>
                          Primary: {holder.fullName}
                        </span>
                      )}
                      {isChecked && !holder && (
                        <button
                          type="button"
                          className={`filter-btn${isPrimary ? ' active' : ''}`}
                          style={{ padding: '2px 8px', fontSize: 11 }}
                          aria-pressed={isPrimary}
                          disabled={primariesLocked}
                          title={primariesLocked ? 'Only an admin can change someone with more than one primary branch' : undefined}
                          onClick={(e) => { e.preventDefault(); togglePrimary(b.id) }}
                        >
                          {isPrimary ? 'Primary' : 'Make primary'}
                        </button>
                      )}
                      {isAdmin && isPrimary && primaries.length > 1 && (
                        <button
                          type="button"
                          className={`filter-btn${isMain ? ' active' : ''}`}
                          style={{ padding: '2px 8px', fontSize: 11 }}
                          aria-pressed={isMain}
                          title="Main primary: where transfers wait for this user and the till opens"
                          onClick={(e) => { e.preventDefault(); setForm((f) => ({ ...f, branchId: String(b.id) })) }}
                        >
                          {isMain ? 'Main' : 'Set main'}
                        </button>
                      )}
                    </label>
                  )
                })}
              </div>
            )}
          </div>

          {isAdmin && (
            <div className="form-group" style={{ marginTop: 8 }}>
              <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={!!form.isSuperPrimary}
                  onChange={(e) => setForm((f) => ({ ...f, isSuperPrimary: e.target.checked }))}
                  style={{ cursor: 'pointer', width: 'auto', flexShrink: 0, marginTop: 3 }}
                />
                <span>
                  <span style={{ fontWeight: 600 }}>Super primary</span>
                  <span style={{ display: 'block', fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.4 }}>
                    Confirms transfers into every branch ticked above and the warehouses linked to them,
                    not only the primary branch. Their role still needs "Confirm Received Transfers".
                  </span>
                </span>
              </label>
            </div>
          )}

          {saveError && <div className="error-message" style={{ marginTop: 12 }}>{saveError}</div>}
        </Modal>
      )}
    </div>
  )
}
