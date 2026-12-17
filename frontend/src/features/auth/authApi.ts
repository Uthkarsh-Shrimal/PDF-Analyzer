// Keep the UI and API on the same host. Mixing localhost and 127.0.0.1
// prevents browsers from returning the HttpOnly session cookie reliably.
const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? `${window.location.protocol}//${window.location.hostname}:8000/api/v1`

export type AuthUser = { id: string; name: string; email: string; created_at: string }
export type LegacyClaimResult = { message: string; documents_migrated: number; related_records_migrated: number }

async function jsonRequest<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    method,
    credentials: 'include',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!response.ok) {
    if (response.status === 401 && path !== '/auth/login' && path !== '/auth/register') window.dispatchEvent(new Event('pagewise:unauthorized'))
    let message = `Request failed (${response.status}).`
    try {
      const payload = await response.json() as { error?: { message?: string }; detail?: string }
      message = payload.error?.message ?? payload.detail ?? message
    } catch { /* use status fallback */ }
    throw new Error(message)
  }
  if (response.status === 204) return undefined as T
  return response.json() as Promise<T>
}

export const fetchMe = () => jsonRequest<AuthUser>('/auth/me')
export const loginRequest = (email: string, password: string) => jsonRequest<AuthUser>('/auth/login', 'POST', { email, password })
export const registerRequest = (name: string, email: string, password: string) => jsonRequest<AuthUser>('/auth/register', 'POST', { name, email, password })
export const logoutRequest = () => jsonRequest<void>('/auth/logout', 'POST', {})
export const updateProfileRequest = (name: string, email: string) => jsonRequest<AuthUser>('/auth/me', 'PATCH', { name, email })
export const claimLegacyDataRequest = (token: string) => jsonRequest<LegacyClaimResult>('/auth/claim-legacy-data', 'POST', { token })
