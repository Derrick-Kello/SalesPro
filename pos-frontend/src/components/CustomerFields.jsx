import { useEffect, useState } from 'react'
import { cachedGet } from '../offline/refCache'

export const EMPTY_CUSTOMER = { name: '', phone: '', branchId: '', address: '' }

/**
 * Branches the signed-in user can register customers at, plus the one the
 * form should start on: the only branch when there is one, otherwise
 * `preferredId` when the user can reach it.
 */
export function useCustomerBranches(preferredId) {
  const [branches, setBranches] = useState([])
  useEffect(() => {
    cachedGet('customer-branches', '/customers/branches')
      .then(({ data }) => setBranches(Array.isArray(data) ? data : []))
      .catch(() => {})
  }, [])
  const defaultId =
    branches.length === 1
      ? String(branches[0].id)
      : branches.some((b) => String(b.id) === String(preferredId)) ? String(preferredId) : ''
  return { branches, defaultId }
}

/** The request body for POST/PUT /customers. Blank optional fields go as null. */
export function customerPayload(form) {
  return {
    name: form.name.trim(),
    phone: form.phone.trim() || null,
    address: form.address.trim() || null,
    branchId: form.branchId ? Number(form.branchId) : null,
  }
}

/** Missing-field message for the form, or '' when it can be saved. */
export function customerFormError(form) {
  if (!form.name.trim()) return 'Name is required'
  if (!form.branchId) return 'Choose the branch this customer belongs to'
  return ''
}

/** Name, phone, branch and optional address. Shared by the POS and People forms. */
export default function CustomerFields({ form, setForm, branches }) {
  const set = (field) => (e) => setForm((f) => ({ ...f, [field]: e.target.value }))
  return (
    <>
      <div className="form-group">
        <label>Full Name *</label>
        <input value={form.name} onChange={set('name')} placeholder="Customer name" autoFocus />
      </div>
      <div className="form-row">
        <div className="form-group">
          <label>Phone</label>
          <input type="tel" value={form.phone} onChange={set('phone')} placeholder="+1 234 567 8900" />
        </div>
        <div className="form-group">
          <label>Branch *</label>
          <select value={form.branchId} onChange={set('branchId')} disabled={branches.length === 1}>
            {branches.length !== 1 && <option value="">Select branch</option>}
            {branches.map((b) => (
              <option key={b.id} value={b.id}>{b.name}</option>
            ))}
          </select>
        </div>
      </div>
      <div className="form-group">
        <label>Address <span style={{ fontWeight: 400, color: 'var(--text-muted)' }}>(optional)</span></label>
        <input value={form.address} onChange={set('address')} placeholder="Street address" />
      </div>
    </>
  )
}
