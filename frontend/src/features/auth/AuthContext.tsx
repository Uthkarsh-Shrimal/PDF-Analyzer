import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { claimLegacyDataRequest, fetchMe, loginRequest, logoutRequest, registerRequest, updateProfileRequest, type AuthUser, type LegacyClaimResult } from './authApi'

type AuthContextValue = {
  user: AuthUser | null
  loading: boolean
  login: (email: string, password: string) => Promise<void>
  register: (name: string, email: string, password: string) => Promise<void>
  logout: () => Promise<void>
  updateProfile: (name: string, email: string) => Promise<void>
  claimLegacyData: (token: string) => Promise<LegacyClaimResult>
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let active = true
    fetchMe().then((profile) => { if (active) setUser(profile) }).catch(() => { if (active) setUser(null) }).finally(() => { if (active) setLoading(false) })
    const invalidateSession = () => setUser(null)
    window.addEventListener('pagewise:unauthorized', invalidateSession)
    return () => { active = false; window.removeEventListener('pagewise:unauthorized', invalidateSession) }
  }, [])

  const value = useMemo<AuthContextValue>(() => ({
    user,
    loading,
    async login(email, password) { setUser(await loginRequest(email, password)) },
    async register(name, email, password) { setUser(await registerRequest(name, email, password)) },
    async logout() { try { await logoutRequest() } finally { setUser(null) } },
    async updateProfile(name, email) { setUser(await updateProfileRequest(name, email)) },
    claimLegacyData: claimLegacyDataRequest,
  }), [user, loading])

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth() {
  const context = useContext(AuthContext)
  if (!context) throw new Error('useAuth must be used inside AuthProvider.')
  return context
}
