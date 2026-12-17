import { lazy, Suspense, useEffect, useRef, useState, type DragEvent, type ChangeEvent, type ReactNode, type FormEvent } from 'react'
import { ArrowRight, ChevronDown, FileText, Menu, MessageSquareText, Search, Settings2, Sparkles, Upload, WandSparkles, X, LoaderCircle, Trash2, Pencil } from 'lucide-react'
import { Link, useSearchParams } from 'react-router-dom'
import { Button } from '../../components/ui/Button'
import { Card } from '../../components/ui/Card'
import { Dialog } from '../../components/ui/Dialog'
import { Input } from '../../components/ui/Input'
import { bulkUpdateDocuments, createFolder, deleteDocument, deleteFolder, fetchDocuments, fetchFolders, renameFolder, updateDocumentMetadata, uploadDocument } from '../../lib/documentsApi'
import type { StoredDocument, StoredFolder } from '../../types'
import { useAuth } from '../auth/AuthContext'

const DocumentThumbnail = lazy(() => import('./DocumentThumbnail'))

export function DocumentsPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const folderParam = searchParams.get('folder_id')
  const [documents, setDocuments] = useState<StoredDocument[]>([])
  const [folders, setFolders] = useState<StoredFolder[]>([])
  const [total, setTotal] = useState(0)
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<'all' | 'ready' | 'processing' | 'attention' | 'favorites' | 'recent'>('all')
  const [folderFilter, setFolderFilter] = useState<string>(() => folderParam || 'all')
  const [sortBy, setSortBy] = useState<'newest' | 'oldest' | 'name' | 'recent'>('newest')
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid')
  const [selected, setSelected] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [uploadOpen, setUploadOpen] = useState(false)
  const [uploadProgress, setUploadProgress] = useState<number | null>(null)
  const [uploadError, setUploadError] = useState('')
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [actionError, setActionError] = useState('')
  const [folderModal, setFolderModal] = useState<{ mode: 'create' | 'rename'; folder?: StoredFolder } | null>(null)
  const [folderName, setFolderName] = useState('')
  const [confirmAction, setConfirmAction] = useState<{ title: string; message: string; run: () => Promise<void>; skipDocumentRefresh?: boolean } | null>(null)
  const [bulkTags, setBulkTags] = useState('')
  const [bulkCategory, setBulkCategory] = useState('')

  useEffect(() => {
    const requestedFolder = folderParam || 'all'
    setFolderFilter((current) => current === requestedFolder ? current : requestedFolder)
  }, [folderParam])

  async function refreshDocuments(signal?: AbortSignal, showLoading = true) {
    if (showLoading) setLoading(true)
    setLoadError('')
    try {
      const result = await fetchDocuments(signal, { q: search || undefined, folder_id: folderFilter === 'all' ? undefined : folderFilter, favorite: statusFilter === 'favorites' ? true : undefined, recently_viewed: statusFilter === 'recent', sort: sortBy, limit: 100 })
      setDocuments(result.items)
      setTotal(result.total)
    } catch (error) {
      if (!signal?.aborted) setLoadError(error instanceof Error ? error.message : 'Could not load your documents.')
    } finally {
      if (!signal?.aborted && showLoading) setLoading(false)
    }
  }

  useEffect(() => {
    const controller = new AbortController()
    const timer = window.setTimeout(() => void refreshDocuments(controller.signal), search ? 250 : 0)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [search, folderFilter, statusFilter, sortBy])

  useEffect(() => {
    const controller = new AbortController()
    void fetchFolders(controller.signal).then(setFolders).catch((error) => { if (!controller.signal.aborted) setActionError(error instanceof Error ? error.message : 'Could not load folders.') })
    return () => controller.abort()
  }, [])

  useEffect(() => {
    if (!documents.some((document) => document.status === 'queued' || document.status === 'processing')) return
    const timer = window.setInterval(() => void refreshDocuments(undefined, false), 1200)
    return () => window.clearInterval(timer)
  }, [documents])

  useEffect(() => {
    if (searchParams.get('upload') === '1') {
      setUploadOpen(true)
      const next = new URLSearchParams(searchParams)
      next.delete('upload')
      setSearchParams(next, { replace: true })
    }
  }, [searchParams, setSearchParams])

  function selectFolder(folderId: string) {
    setFolderFilter(folderId)
    const next = new URLSearchParams(searchParams)
    if (folderId === 'all') next.delete('folder_id')
    else next.set('folder_id', folderId)
    setSearchParams(next, { replace: true })
  }

  async function handleUpload(files: File[]) {
    setUploadError('')
    setUploadProgress(0)
    try {
      let completed = 0
      for (const file of files) {
        const uploaded = await uploadDocument(file, (percent) => setUploadProgress(Math.round((completed + percent / 100) / files.length * 100)))
        completed += 1
        setDocuments((current) => [uploaded, ...current.filter((document) => document.id !== uploaded.id)])
        setTotal((current) => current + 1)
      }
      setUploadOpen(false)
      setUploadProgress(null)
      void refreshDocuments(undefined, false)
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : 'Upload failed. Please try again.')
      setUploadProgress(null)
    }
  }

  async function handleDelete(document: StoredDocument) {
    setConfirmAction({ title: 'Delete document?', message: `Delete “${document.original_filename}” and its stored PDF?`, run: async () => {
      setDeletingId(document.id)
      try {
        await deleteDocument(document.id)
        setDocuments((current) => current.filter((item) => item.id !== document.id))
        setTotal((current) => Math.max(0, current - 1))
      } finally { setDeletingId(null) }
    } })
  }

  async function submitFolder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    try {
      if (folderModal?.mode === 'rename' && folderModal.folder) await renameFolder(folderModal.folder.id, folderName)
      else await createFolder(folderName, folderFilter === 'all' || folderFilter === 'none' ? null : folderFilter)
      setFolderModal(null); setFolderName(''); setFolders(await fetchFolders())
    } catch (error) { setActionError(error instanceof Error ? error.message : 'Could not save folder.') }
  }

  async function runConfirmed() {
    if (!confirmAction) return
    try { await confirmAction.run(); setConfirmAction(null); if (!confirmAction.skipDocumentRefresh) await refreshDocuments(undefined, false); setFolders(await fetchFolders()) }
    catch (error) { setConfirmAction(null); setActionError(error instanceof Error ? error.message : 'The action could not be completed.') }
  }

  async function bulkDelete() {
    const removed = [...selected]
    for (const id of removed) await deleteDocument(id)
    setDocuments((current) => current.filter((document) => !removed.includes(document.id)))
    setTotal((current) => Math.max(0, current - removed.length))
    setSelected([])
  }
  async function applyBulkMetadata(patch: { folder_id?: string | null; tags?: string[]; category?: string | null }) {
    try { await bulkUpdateDocuments(selected, patch); setActionError(''); await refreshDocuments(undefined, false) }
    catch (error) { setActionError(error instanceof Error ? error.message : 'Could not update selected documents.') }
  }
  const visibleDocuments = documents.filter((document) => statusFilter === 'all' || statusFilter === 'favorites' || statusFilter === 'recent' || (statusFilter === 'ready' ? document.status === 'ready' : statusFilter === 'processing' ? ['queued', 'processing'].includes(document.status) : ['failed', 'deleting'].includes(document.status)))
  function folderDepth(folder: StoredFolder) {
    let depth = 0
    let parentId = folder.parent_id
    while (parentId && depth < 8) { depth += 1; parentId = folders.find((item) => item.id === parentId)?.parent_id ?? null }
    return depth
  }
  function isFolderInSubtree(folderId: string, rootId: string) {
    let current = folders.find((folder) => folder.id === folderId)
    while (current) {
      if (current.id === rootId) return true
      current = folders.find((folder) => folder.id === current?.parent_id)
    }
    return false
  }

  function confirmBulkDelete() {
    setConfirmAction({ title: `Delete ${selected.length} documents?`, message: 'This permanently removes the selected PDFs and their extracted content.', run: bulkDelete })
  }

  return <div className="page-enter">
    <PageHeading overline="YOUR LIBRARY" title="My documents" subtitle="A home for all the things you're curious about." action={<><Button variant="secondary" onClick={() => { setFolderName(''); setFolderModal({ mode: 'create' }) }}><FileText size={15} /> New folder</Button><Button variant="primary" onClick={() => { setUploadError(''); setUploadOpen(true) }}><Upload size={15} /> Add documents</Button></>} />
    <div className="library-workspace"><aside className="folder-sidebar card"><button className={`folder-nav-item ${folderFilter === 'all' ? 'active' : ''}`} onClick={() => selectFolder('all')}><FileText size={15} /> All documents <span>{total}</span></button><button className={`folder-nav-item ${folderFilter === 'none' ? 'active' : ''}`} onClick={() => selectFolder('none')}><FileText size={15} /> Unfiled</button><div className="folder-nav-label">FOLDERS <button aria-label="Create folder" onClick={() => { setFolderName(''); setFolderModal({ mode: 'create' }) }}><FileText size={14} /></button></div>{folders.map((folder) => <div className={`folder-nav-row ${folderFilter === folder.id ? 'active' : ''}`} key={folder.id} style={{ marginLeft: `${folderDepth(folder) * 12}px` }}><button className="folder-nav-item" onClick={() => selectFolder(folder.id)}><FileText size={15} /> {folder.name}</button><div className="folder-actions"><button aria-label={`Rename ${folder.name}`} onClick={() => { setFolderName(folder.name); setFolderModal({ mode: 'rename', folder }) }}><Pencil size={13} /></button><button aria-label={`Delete ${folder.name}`} onClick={() => setConfirmAction({ title: 'Delete folder?', message: `Delete “${folder.name}” and its subfolders? Documents will remain in your library as unfiled.`, skipDocumentRefresh: true, run: async () => { const resetActiveFolder = folderFilter !== 'all' && folderFilter !== 'none' && isFolderInSubtree(folderFilter, folder.id); await deleteFolder(folder.id); setFolders(await fetchFolders()); if (resetActiveFolder) selectFolder('all')} })}><Trash2 size={13} /></button></div></div>)}</aside><div className="library-results">
    <div className="document-toolbar"><label className="toolbar-search"><Search size={16} /><Input aria-label="Search filenames and PDF content" placeholder="Search filenames and PDF text" value={search} onChange={(event) => setSearch(event.target.value)} /></label><div className="library-toolbar-end"><div className="library-filters" aria-label="Filter documents">{(['all', 'ready', 'processing', 'attention', 'favorites', 'recent'] as const).map((filter) => <button key={filter} className={`filter-chip ${statusFilter === filter ? 'selected' : ''}`} onClick={() => setStatusFilter(filter)}>{filter === 'all' ? 'All' : filter === 'ready' ? 'Ready' : filter === 'processing' ? 'Processing' : filter === 'attention' ? 'Attention' : filter === 'favorites' ? 'Favorites' : 'Recently viewed'}</button>)}</div><select aria-label="Sort documents" value={sortBy} onChange={(event) => setSortBy(event.target.value as typeof sortBy)}><option value="newest">Newest</option><option value="oldest">Oldest</option><option value="name">Name</option><option value="recent">Recently viewed</option></select><span className="document-count">{visibleDocuments.length} of {total}</span><div className="view-toggle" aria-label="Document layout"><button className={viewMode === 'grid' ? 'active' : ''} aria-label="Grid view" aria-pressed={viewMode === 'grid'} onClick={() => setViewMode('grid')}><FileText size={16} /></button><button className={viewMode === 'list' ? 'active' : ''} aria-label="List view" aria-pressed={viewMode === 'list'} onClick={() => setViewMode('list')}><Menu size={17} /></button></div></div></div>
    {selected.length > 0 && <div className="bulk-toolbar"><strong>{selected.length} selected</strong><select aria-label="Move selected documents" defaultValue="" onChange={(event) => { if (event.target.value) void applyBulkMetadata({ folder_id: event.target.value === 'none' ? null : event.target.value }) }}><option value="" disabled>Move to folder…</option><option value="none">Unfiled</option>{folders.map((folder) => <option key={folder.id} value={folder.id}>{folder.name}</option>)}</select><Input aria-label="Tags for selected documents" placeholder="Tags, comma separated" value={bulkTags} onChange={(event) => setBulkTags(event.target.value)} /><Button size="sm" variant="secondary" onClick={() => void applyBulkMetadata({ tags: bulkTags.split(',').map((tag) => tag.trim()).filter(Boolean) })}>Apply tags</Button><Input aria-label="Category for selected documents" placeholder="Category" value={bulkCategory} onChange={(event) => setBulkCategory(event.target.value)} /><Button size="sm" variant="secondary" onClick={() => void applyBulkMetadata({ category: bulkCategory.trim() || null })}>Set category</Button><Button size="sm" variant="secondary" onClick={confirmBulkDelete}><Trash2 size={14} /> Delete</Button><Button size="sm" variant="ghost" onClick={() => setSelected([])}>Clear</Button></div>}
    {loadError && <div className="inline-alert" role="alert">{loadError}<Button variant="secondary" size="sm" onClick={() => void refreshDocuments()}>Try again</Button></div>}
    {actionError && <div className="inline-alert" role="alert">{actionError}<button aria-label="Dismiss" onClick={() => setActionError('')}><X size={14} /></button></div>}
    {loading ? <div className="documents-loading" aria-live="polite"><LoaderCircle size={18} /> Loading your library…</div> : loadError ? null : visibleDocuments.length > 0 ? <div className={`document-grid ${viewMode === 'list' ? 'document-list-view' : ''}`}>{visibleDocuments.map((document) => <Card key={document.id} className="document-card stored-document-card"><div className="doc-card-top"><label className="doc-select"><input type="checkbox" checked={selected.includes(document.id)} onChange={(event) => setSelected((current) => event.target.checked ? [...current, document.id] : current.filter((id) => id !== document.id))} aria-label={`Select ${document.original_filename}`} /><span /></label><Link to={`/documents/${document.id}`} className="document-preview-link" aria-label={`Open ${document.original_filename}`}><Suspense fallback={<div className="document-thumbnail"><span className="thumbnail-skeleton" /></div>}><DocumentThumbnail documentId={document.id} /></Suspense></Link><Button variant="ghost" size="icon" aria-label={`${document.is_favorite ? 'Remove from' : 'Add to'} favorites`} onClick={async () => { try { const updated = await updateDocumentMetadata(document.id, { is_favorite: !document.is_favorite }); setDocuments((current) => current.map((item) => item.id === updated.id ? updated : item)) } catch (error) { setActionError(error instanceof Error ? error.message : 'Could not update favorite.') } }}><Sparkles size={16} fill={document.is_favorite ? 'currentColor' : 'none'} /></Button><Button variant="ghost" size="icon" aria-label={`Delete ${document.original_filename}`} disabled={deletingId === document.id} onClick={() => void handleDelete(document)}>{deletingId === document.id ? <LoaderCircle size={16} className="spin" /> : <Trash2 size={16} />}</Button></div><h3 title={document.original_filename}><Link className="document-title-link" to={`/documents/${document.id}`}>{document.original_filename}</Link></h3><div className="document-meta-row"><span>{document.page_count} {document.page_count === 1 ? 'page' : 'pages'} · {formatBytes(document.file_size_bytes)}</span><StatusPill document={document} /></div><div className="document-tags">{document.category && <span>{document.category}</span>}{document.tags?.map((tag) => <span key={tag}>{tag}</span>)}</div><div className="doc-card-foot"><Link className="open-document-link" to={`/documents/${document.id}`}>Open document <ArrowRight size={13} /></Link><span>{formatDate(document.created_at)}</span></div></Card>)}</div> : search || statusFilter !== 'all' ? <EmptyDocuments title="No documents found." body="Adjust the search or choose another status filter." /> : <EmptyDocuments title="Your library is ready for its first PDF." body="Add a document to keep it here. PDF files up to 50 MB are supported." action={<Button variant="primary" onClick={() => setUploadOpen(true)}><Upload size={15} /> Choose a PDF</Button>} />}
    {uploadProgress !== null && <div className="upload-progress-card" role="status"><div className="progress-copy"><LoaderCircle size={15} className="spin" /><span>Uploading your PDF</span><b>{uploadProgress}%</b></div><div className="progress-track"><span style={{ width: `${uploadProgress}%` }} /></div></div>}
    </div></div>
    <Dialog open={uploadOpen} onClose={() => setUploadOpen(false)} title="Add documents"><UploadDropzone onSelect={(files) => void handleUpload(files)} error={uploadError} /></Dialog>
    <Dialog open={folderModal !== null} onClose={() => setFolderModal(null)} title={folderModal?.mode === 'rename' ? 'Rename folder' : 'Create folder'}><form className="folder-dialog-form" onSubmit={(event) => void submitFolder(event)}><Input aria-label="Folder name" value={folderName} onChange={(event) => setFolderName(event.target.value)} maxLength={80} autoFocus required /><div className="annotation-dialog-actions"><Button variant="secondary" type="button" onClick={() => setFolderModal(null)}>Cancel</Button><Button variant="primary" type="submit">{folderModal?.mode === 'rename' ? 'Save name' : 'Create folder'}</Button></div></form></Dialog>
    <Dialog open={confirmAction !== null} onClose={() => setConfirmAction(null)} title={confirmAction?.title ?? 'Confirm action'}><div className="annotation-dialog-form"><p>{confirmAction?.message}</p><div className="annotation-dialog-actions"><Button variant="secondary" onClick={() => setConfirmAction(null)}>Cancel</Button><Button variant="primary" onClick={() => void runConfirmed()}>Confirm</Button></div></div></Dialog>
  </div>
}

function UploadDropzone({ onSelect, error }: { onSelect: (files: File[]) => void; error: string }) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  const [invalidFile, setInvalidFile] = useState('')

  function chooseFiles(input?: FileList | File[]) {
    if (!input?.length) return
    const files = Array.from(input)
    const invalid = files.find((file) => !file.name.toLowerCase().endsWith('.pdf') || file.size > 50 * 1024 * 1024)
    if (invalid) {
      setInvalidFile(!invalid.name.toLowerCase().endsWith('.pdf') ? `${invalid.name} is not a PDF file.` : `${invalid.name} exceeds the 50 MB file limit.`)
      return
    }
    setInvalidFile('')
    onSelect(files)
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault()
    setDragging(false)
    chooseFiles(event.dataTransfer.files)
  }

  function onInput(event: ChangeEvent<HTMLInputElement>) {
    chooseFiles(event.target.files ?? undefined)
    event.target.value = ''
  }

  return <div className={`upload-dropzone ${dragging ? 'dragging' : ''}`} onDragOver={(event) => { event.preventDefault(); setDragging(true) }} onDragLeave={() => setDragging(false)} onDrop={onDrop}>
    <input ref={inputRef} type="file" accept="application/pdf,.pdf" multiple className="visually-hidden" aria-label="Choose PDF files" onChange={onInput} />
    <div className="upload-symbol"><Upload size={21} /></div><h3>Bring PDFs into your library</h3><p>Drop one or more files here, or choose them from your computer.</p>
    <Button variant="secondary" onClick={() => inputRef.current?.click()}>Choose PDFs</Button><span className="upload-limit">PDF only · Up to 50 MB each</span>
    {(invalidFile || error) && <div className="upload-error" role="alert">{invalidFile || error}</div>}
  </div>
}

function EmptyDocuments({ title, body, action }: { title: string; body: string; action?: ReactNode }) {
  return <Card className="documents-empty"><div className="empty-doc-icon"><FileText size={22} /></div><h2>{title}</h2><p>{body}</p>{action}</Card>
}

function StatusPill({ document }: { document: StoredDocument }) {
  const label = document.status === 'ready'
    ? document.ocr_status === 'partial' ? `OCR partial · ${document.ocr_pages_failed} failed` : document.ocr_status === 'complete' ? `OCR complete · ${document.ocr_pages_total} pages` : 'Text ready'
    : document.status === 'processing'
      ? document.ocr_status === 'processing' ? `OCR ${document.ocr_pages_processed}/${document.ocr_pages_total}` : `Reading ${document.processing_progress}/${document.page_count}`
      : document.status === 'queued' ? 'Queued' : document.status === 'failed' ? 'Needs attention' : document.status === 'deleting' ? 'Deleting' : 'Stored'
  return <span className={`document-status status-${document.status}`}><i />{label}</span>
}

function formatBytes(bytes: number): string {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function formatDate(value: string): string {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(value))
}


export function SettingsPage() {
  const { user, updateProfile, claimLegacyData } = useAuth()
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(user?.name ?? '')
  const [email, setEmail] = useState(user?.email ?? '')
  const [claimToken, setClaimToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  useEffect(() => { setName(user?.name ?? ''); setEmail(user?.email ?? '') }, [user])
  async function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError(''); setNotice('')
    try { await updateProfile(name, email); setEditing(false); setNotice('Your profile has been updated.') }
    catch (saveError) { setError(saveError instanceof Error ? saveError.message : 'Could not update your profile.') }
    finally { setBusy(false) }
  }
  async function importLegacy(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError(''); setNotice('')
    try { const result = await claimLegacyData(claimToken); setClaimToken(''); setNotice(`${result.message} ${result.documents_migrated} documents and ${result.related_records_migrated} related records migrated.`) }
    catch (claimError) { setError(claimError instanceof Error ? claimError.message : 'Could not migrate the existing library.') }
    finally { setBusy(false) }
  }
  const avatar = (user?.name ?? 'U').split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase()).join('')
  return <div className="page-enter"><PageHeading overline="MAKE IT YOURS" title="Settings" subtitle="A few details to make this space feel like yours." />{(notice || error) && <div className={error ? 'inline-alert' : 'settings-notice'} role="status">{error || notice}</div>}<div className="settings-grid"><Card className="settings-card"><div className="settings-card-head"><div className="settings-symbol"><Settings2 size={18} /></div><div><h2>Preferences</h2><p>Small things that shape your workspace.</p></div></div><SettingRow title="Appearance" detail="Choose your preferred color theme" trailing={<span className="setting-control">Use the theme switcher <span>↗</span></span>} /><SettingRow title="Language" detail="Language used across the workspace" trailing={<button className="setting-select">English <ChevronDown size={14} /></button>} /><SettingRow title="Default summary length" detail="How much detail to start with" trailing={<button className="setting-select">Balanced <ChevronDown size={14} /></button>} /></Card><Card className="settings-card account-card"><div className="settings-card-head"><div className="settings-symbol blush"><MessageSquareText size={18} /></div><div><h2>Your account</h2><p>Profile details for this workspace.</p></div></div>{editing ? <form className="profile-edit-form" onSubmit={(event) => void saveProfile(event)}><label>Name<Input value={name} onChange={(event) => setName(event.target.value)} maxLength={80} required /></label><label>Email<Input type="email" value={email} onChange={(event) => setEmail(event.target.value)} maxLength={254} required /></label><div><Button variant="primary" size="sm" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</Button><Button variant="secondary" size="sm" type="button" onClick={() => setEditing(false)}>Cancel</Button></div></form> : <div className="account-profile"><div className="profile-avatar account-avatar">{avatar}</div><div><strong>{user?.name}</strong><span>{user?.email}</span></div><Button variant="secondary" size="sm" onClick={() => setEditing(true)}>Edit profile</Button></div>}<div className="account-note"><Sparkles size={15} /><span>Your profile and reading history belong to this account.</span></div></Card></div><Card className="settings-card legacy-claim-card"><div className="settings-card-head"><div className="settings-symbol blush"><FileText size={18} /></div><div><h2>Import your existing library</h2><p>Attach documents uploaded before accounts were enabled to this account.</p></div></div><form className="legacy-claim-form" onSubmit={(event) => void importLegacy(event)}><label>One-time migration token<Input type="password" autoComplete="off" value={claimToken} onChange={(event) => setClaimToken(event.target.value)} required minLength={20} maxLength={256} placeholder="Paste the token configured by your administrator" /></label><Button variant="secondary" type="submit" disabled={busy || claimToken.length < 20}>{busy ? 'Importing…' : 'Import legacy documents'}</Button></form><p className="legacy-claim-help">The token is configured in the backend environment as LEGACY_DATA_CLAIM_TOKEN. It is used once and never stored in this browser.</p></Card><div className="settings-footnote"><WandSparkles size={15} /><span>Your account keeps your documents, chats, and study materials private.</span></div></div>
}

function PageHeading({ overline, title, subtitle, action }: { overline: string; title: string; subtitle: string; action?: React.ReactNode }) { return <div className="page-heading-row"><div><div className="eyebrow"><span className="eyebrow-line" /> {overline}</div><h1>{title}</h1><p className="page-subtitle">{subtitle}</p></div>{action}</div> }

function SettingRow({ title, detail, trailing }: { title: string; detail: string; trailing: React.ReactNode }) { return <div className="setting-row"><div><strong>{title}</strong><span>{detail}</span></div>{trailing}</div> }


