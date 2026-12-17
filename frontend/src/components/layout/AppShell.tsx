import { useEffect, useState } from 'react'
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom'
import { Bell, ChevronDown, Command, Menu, Moon, Search, Settings, Sun, X } from 'lucide-react'
import { Button } from '../ui/Button'
import { Input } from '../ui/Input'
import { libraryNavigation, navigation } from '../../lib/content'
import { applyTheme, type Theme } from '../../lib/theme'
import { useAuth } from '../../features/auth/AuthContext'
import { fetchFolders } from '../../lib/documentsApi'
import type { StoredFolder } from '../../types'

const pageTitles: Record<string, string> = {
  '/': 'Overview', '/documents': 'My documents', '/chat': 'AI chat', '/summaries': 'Summaries',
  '/notes': 'Smart notes', '/questions': 'Question generator', '/settings': 'Settings',
}

function readTheme(): Theme {
  const saved = localStorage.getItem('pagewise-theme')
  if (saved === 'light' || saved === 'dark') return saved
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

export function AppShell() {
  const [theme, setTheme] = useState<Theme>(readTheme)
  const [menuOpen, setMenuOpen] = useState(false)
  const [workspaceOpen, setWorkspaceOpen] = useState(false)
  const [folders, setFolders] = useState<StoredFolder[]>([])
  const [foldersLoading, setFoldersLoading] = useState(false)
  const [foldersError, setFoldersError] = useState('')
  const { user, logout } = useAuth()
  const location = useLocation()
  const title = pageTitles[location.pathname] ?? (location.pathname.startsWith('/documents/') ? 'Document viewer' : 'Pagewise')

  useEffect(() => {
    applyTheme(theme)
    localStorage.setItem('pagewise-theme', theme)
  }, [theme])

  useEffect(() => { setMenuOpen(false); setWorkspaceOpen(false) }, [location.pathname, location.search])

  useEffect(() => {
    if (!workspaceOpen) return
    const controller = new AbortController()
    setFoldersLoading(true); setFoldersError('')
    fetchFolders(controller.signal).then(setFolders).catch((error) => {
      if (!controller.signal.aborted) setFoldersError(error instanceof Error ? error.message : 'Could not load folders.')
    }).finally(() => { if (!controller.signal.aborted) setFoldersLoading(false) })
    return () => controller.abort()
  }, [workspaceOpen])

  const activeFolderId = location.pathname === '/documents' ? new URLSearchParams(location.search).get('folder_id') : null
  const activeFolder = folders.find((folder) => folder.id === activeFolderId)

  return (
    <div className="app-shell">
      {menuOpen && <button className="mobile-scrim" aria-label="Close navigation" onClick={() => setMenuOpen(false)} />}
      <aside className={`sidebar ${menuOpen ? 'sidebar-open' : ''}`}>
        <div className="brand-row">
          <div className="brand-mark"><span /><span /><span /></div>
          <span className="brand-name">pagewise</span>
          <Button variant="ghost" size="icon" className="mobile-close" aria-label="Close menu" onClick={() => setMenuOpen(false)}><X size={18} /></Button>
        </div>
        <div className="workspace-menu-wrap">
          <button className="workspace-switcher" aria-haspopup="menu" aria-expanded={workspaceOpen} onClick={() => setWorkspaceOpen((open) => !open)}>
            <div className="workspace-avatar">S</div><span className="workspace-copy"><b>Study space</b><small>{activeFolder?.name ?? (activeFolderId === 'none' ? 'Unfiled' : 'All documents')}</small></span><ChevronDown size={15} className="muted" />
          </button>
          {workspaceOpen && <div className="workspace-popover" role="menu" aria-label="Study spaces">
            <div className="workspace-popover-heading">DOCUMENT SPACES</div>
            <Link role="menuitem" to="/documents" className={!activeFolderId ? 'active' : ''}><span className="workspace-space-mark">A</span><span><b>All documents</b><small>Everything in your library</small></span></Link>
            <Link role="menuitem" to="/documents?folder_id=none" className={activeFolderId === 'none' ? 'active' : ''}><span className="workspace-space-mark">U</span><span><b>Unfiled</b><small>Documents without a folder</small></span></Link>
            {foldersLoading && <div className="workspace-popover-note">Loading folders…</div>}
            {foldersError && <div className="workspace-popover-note" role="alert">{foldersError}</div>}
            {!foldersLoading && !foldersError && folders.map((folder) => <Link role="menuitem" key={folder.id} to={`/documents?folder_id=${encodeURIComponent(folder.id)}`} className={activeFolderId === folder.id ? 'active' : ''}><span className="workspace-space-mark">{folder.name.trim().slice(0, 1).toUpperCase() || 'F'}</span><span><b>{folder.name}</b><small>Folder in your library</small></span></Link>)}
            <Link role="menuitem" className="workspace-manage" to="/documents">Manage document spaces <span aria-hidden="true">→</span></Link>
          </div>}
        </div>
        <div className="sidebar-navigation">
          <div className="sidebar-nav-group">
            <div className="nav-label">WORKSPACE</div>
            <nav className="nav-list" aria-label="Workspace">
              {navigation.map(({ label, to, icon: Icon }) => <NavLink key={to} to={to} end={to === '/'} className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}><Icon size={18} strokeWidth={1.8} /><span>{label}</span></NavLink>)}
            </nav>
          </div>
          <div className="sidebar-nav-group sidebar-library-group">
            <div className="nav-label">YOUR LIBRARY</div>
            <nav className="nav-list" aria-label="Your library">
              {libraryNavigation.map(({ label, to, icon: Icon }) => <NavLink key={to} to={to} className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}><Icon size={18} strokeWidth={1.8} /><span>{label}</span></NavLink>)}
            </nav>
          </div>
          <div className="sidebar-spacer" />
          <div className="sidebar-library-note"><span className="status-dot" /> Your library is up to date</div>
        </div>
        <div className="sidebar-account">
          <NavLink to="/settings" className={({ isActive }) => `nav-link settings-link ${isActive ? 'active' : ''}`}><Settings size={18} strokeWidth={1.8} /><span>Settings</span></NavLink>
          <div className="profile-row"><div className="profile-avatar">{initials(user?.name ?? '')}</div><span className="profile-copy"><b>{user?.name}</b><small>{user?.email}</small></span><button type="button" className="profile-logout" onClick={() => void logout()} aria-label="Sign out">Sign out</button></div>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <div className="topbar-leading"><Button variant="ghost" size="icon" className="mobile-menu" aria-label="Open menu" onClick={() => setMenuOpen(true)}><Menu size={19} /></Button><div className="breadcrumbs"><span>Workspace</span><span className="crumb-slash">/</span><b>{title}</b></div></div>
          <div className="topbar-actions"><label className="search-box"><Search size={16} /><Input aria-label="Search" placeholder="Search anything..." /><kbd><Command size={11} /> K</kbd></label><Button variant="ghost" size="icon" aria-label="Notifications" className="notification-button"><Bell size={18} /><span className="notification-dot" /></Button><span className="topbar-divider" /><Button variant="ghost" size="icon" aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} mode`} onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}>{theme === 'light' ? <Moon size={18} /> : <Sun size={18} />}</Button><NavLink to="/settings" className="topbar-profile" aria-label="Open profile settings"><div className="profile-avatar small">{initials(user?.name ?? '')}</div><ChevronDown size={14} className="muted" /></NavLink></div>
        </header>
        <div className="page-content"><Outlet /></div>
        <footer className="app-footer"><span>© 2026 Pagewise</span><span><i className="status-dot" /> All systems operational</span><span>Made for curious minds</span></footer>
      </main>
    </div>
  )
}

function initials(name: string) { return name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase() ?? '').join('') || 'U' }
