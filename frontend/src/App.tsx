import { lazy, Suspense } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'
import { AppShell } from './components/layout/AppShell'
import { ViewerErrorBoundary } from './features/viewer/ViewerErrorBoundary'
import { AuthPage } from './features/auth/AuthPage'
import { useAuth } from './features/auth/AuthContext'

const DashboardPage = lazy(() => import('./features/dashboard/DashboardPage').then((module) => ({ default: module.DashboardPage })))
const DocumentsPage = lazy(() => import('./features/pages/LibraryPages').then((module) => ({ default: module.DocumentsPage })))
const SettingsPage = lazy(() => import('./features/pages/LibraryPages').then((module) => ({ default: module.SettingsPage })))
const ChatPage = lazy(() => import('./features/chat/ChatPage').then((module) => ({ default: module.ChatPage })))
const SummariesPage = lazy(() => import('./features/artifacts/ArtifactPages').then((module) => ({ default: module.SummariesPage })))
const NotesPage = lazy(() => import('./features/artifacts/ArtifactPages').then((module) => ({ default: module.NotesPage })))
const GeneratorPage = lazy(() => import('./features/artifacts/ArtifactPages').then((module) => ({ default: module.GeneratorPage })))
const DocumentViewerPage = lazy(() => import('./features/viewer/DocumentViewerPage').then((module) => ({ default: module.DocumentViewerPage })))

export default function App() {
  const { user, loading } = useAuth()
  if (loading) return <div className="auth-loading">Preparing your private workspace…</div>
  return <Suspense fallback={<div className="auth-loading">Loading your workspace…</div>}><Routes>
    <Route path="/login" element={user ? <Navigate to="/" replace /> : <AuthPage mode="login" />} />
    <Route path="/register" element={user ? <Navigate to="/" replace /> : <AuthPage mode="register" />} />
    <Route element={user ? <AppShell /> : <Navigate to="/login" replace />}>
      <Route index element={<DashboardPage />} />
      <Route path="documents" element={<DocumentsPage />} />
      <Route path="documents/:documentId" element={<ViewerErrorBoundary><DocumentViewerPage /></ViewerErrorBoundary>} />
      <Route path="chat" element={<ChatPage />} />
      <Route path="summaries" element={<SummariesPage />} />
      <Route path="notes" element={<NotesPage />} />
      <Route path="questions" element={<GeneratorPage />} />
      <Route path="settings" element={<SettingsPage />} />
    </Route>
    <Route path="*" element={<Navigate to={user ? '/' : '/login'} replace />} />
  </Routes></Suspense>
}
