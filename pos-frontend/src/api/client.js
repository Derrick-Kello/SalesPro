// Central API helper - all requests go through here.
// Change VITE_API_URL in .env to point to a different backend.
// Set VITE_API_FALLBACK_URL to a second backend on the same database; requests
// go there while the primary is down.

import { reportReachable, reportUnreachable } from '../offline/connectivity'

export const API_BASE = import.meta.env.VITE_API_URL || '/api'
const FALLBACK_BASE = import.meta.env.VITE_API_FALLBACK_URL || ''

// Once the primary fails, stay on the fallback for a while so every request
// doesn't wait on a dead server first.
const PRIMARY_COOLDOWN_MS = 2 * 60 * 1000
let primaryDownUntil = 0

// 502/503 mean the platform answered for an app that is down or restarting.
// 504 can mean the app is still working on the request, so only reads move on.
function isGatewayFailure(method, status) {
  return status === 502 || status === 503 || (method === 'GET' && status === 504)
}

export const SERVERS = { primary: API_BASE, fallback: FALLBACK_BASE }

// Developer mode can pin this device to one server, skipping the failover.
const SERVER_KEY = 'pos.apiServer'

/** 'primary', 'fallback', or null for automatic failover. */
export function getServerOverride() {
  try {
    const v = localStorage.getItem(SERVER_KEY)
    return v === 'primary' || (v === 'fallback' && FALLBACK_BASE) ? v : null
  } catch { return null }
}

export function setServerOverride(server) {
  try {
    if (server) localStorage.setItem(SERVER_KEY, server)
    else localStorage.removeItem(SERVER_KEY)
  } catch { /* private mode */ }
}

/** The server the next request goes to first. */
export function currentServer() {
  return getServerOverride()
    || (FALLBACK_BASE && Date.now() < primaryDownUntil ? 'fallback' : 'primary')
}

// Tries the primary then the fallback (or the reverse during the cooldown).
// Throws only if the last backend tried could not be reached at all.
async function send(method, path, init) {
  const override = getServerOverride()
  const bases = override
    ? [SERVERS[override]]
    : !FALLBACK_BASE
      ? [API_BASE]
      : Date.now() < primaryDownUntil
        ? [FALLBACK_BASE, API_BASE]
        : [API_BASE, FALLBACK_BASE]

  for (const [i, base] of bases.entries()) {
    const isLast = i === bases.length - 1
    let res
    try {
      res = await fetch(`${base}${path}`, init)
    } catch (err) {
      if (base === API_BASE) primaryDownUntil = Date.now() + PRIMARY_COOLDOWN_MS
      if (isLast) throw err
      continue
    }
    const down = isGatewayFailure(method, res.status)
    if (base === API_BASE) primaryDownUntil = down ? Date.now() + PRIMARY_COOLDOWN_MS : 0
    if (!down || isLast) return res
  }
}

/** Thrown when the server could not be reached at all (vs. rejecting the request). */
export class NetworkError extends Error {
  constructor(cause) {
    super('No connection to the server')
    this.name = 'NetworkError'
    this.isNetworkError = true
    this.cause = cause
  }
}

function getToken() {
  return localStorage.getItem('token')
}

function parseJsonBody(text, status) {
  const t = (text || '').trim()
  if (!t) return {}
  try {
    return JSON.parse(t)
  } catch {
    throw new Error(
      status === 404
        ? 'API not found — is the backend running and VITE_API_URL correct?'
        : `Server returned non-JSON (${status}). Check the Network tab for this request.`
    )
  }
}

async function request(method, path, body, _retries = 0) {
  const headers = { 'Content-Type': 'application/json' }
  const token = getToken()
  if (token) headers['Authorization'] = `Bearer ${token}`

  let res
  try {
    res = await send(method, path, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    })
  } catch (networkErr) {
    if (method === 'GET' && _retries < 2) {
      await new Promise(r => setTimeout(r, 1000 * (_retries + 1)))
      return request(method, path, body, _retries + 1)
    }
    // fetch threw: the request never reached the server, so a write is safe to
    // queue and replay. Callers distinguish this from a server rejection.
    reportUnreachable()
    throw new NetworkError(networkErr)
  }

  // We got bytes back, so the backend is reachable even if it answers with an error.
  reportReachable()

  const text = await res.text()

  // Must not return undefined: callers do setState(await api.get()) and would crash on .map
  if (res.status === 401 && path !== '/auth/login') {
    localStorage.clear()
    window.location.assign('/login')
    throw new Error('Session expired')
  }

  const data = parseJsonBody(text, res.status)

  if (!res.ok) {
    if (res.status >= 500 && method === 'GET' && _retries < 2) {
      await new Promise(r => setTimeout(r, 1000 * (_retries + 1)))
      return request(method, path, body, _retries + 1)
    }
    throw new Error(data.error || `Request failed (${res.status})`)
  }
  return data
}

export const api = {
  get:    (path)        => request('GET',    path),
  post:   (path, body)  => request('POST',   path, body),
  put:    (path, body)  => request('PUT',    path, body),
  patch:  (path, body)  => request('PATCH',  path, body),
  delete: (path)        => request('DELETE', path),
}
