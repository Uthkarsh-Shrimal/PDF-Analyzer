import { useMemo, useState } from 'react'
import { Archive, Check, Clock3, MessageSquareText, MoreHorizontal, Plus, Search, Trash2, X } from 'lucide-react'
import { Button } from '../../components/ui/Button'
import { Dialog } from '../../components/ui/Dialog'
import { Input } from '../../components/ui/Input'
import type { StoredConversation } from '../../lib/documentsApi'

type ConversationHistoryProps = {
  items: StoredConversation[]
  activeId: string
  loading: boolean
  busy: boolean
  error: string
  onNew: () => void
  onOpen: (id: string) => void
  onRename: (id: string, title: string) => Promise<void>
  onArchive: (id: string, archived: boolean) => Promise<void>
  onDelete: (id: string) => Promise<void>
  onClear: () => Promise<void>
}

type GroupName = 'Today' | 'Yesterday' | 'Previous 7 Days' | 'Older'
const groupOrder: GroupName[] = ['Today', 'Yesterday', 'Previous 7 Days', 'Older']

function dateGroup(value: string): GroupName {
  const date = new Date(value)
  const today = new Date(); today.setHours(0, 0, 0, 0)
  const yesterday = new Date(today); yesterday.setDate(today.getDate() - 1)
  const sevenDaysAgo = new Date(today); sevenDaysAgo.setDate(today.getDate() - 7)
  if (date >= today) return 'Today'
  if (date >= yesterday) return 'Yesterday'
  if (date >= sevenDaysAgo) return 'Previous 7 Days'
  return 'Older'
}

function shortDate(value: string) {
  const date = new Date(value)
  const today = new Date()
  if (date.toDateString() === today.toDateString()) return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' })
}

export function ConversationHistory({ items, activeId, loading, busy, error, onNew, onOpen, onRename, onArchive, onDelete, onClear }: ConversationHistoryProps) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<'active' | 'archived'>('active')
  const [menuId, setMenuId] = useState('')
  const [renamingId, setRenamingId] = useState('')
  const [renameValue, setRenameValue] = useState('')
  const [confirm, setConfirm] = useState<'delete' | 'clear' | null>(null)
  const [targetId, setTargetId] = useState('')
  const [actionBusy, setActionBusy] = useState(false)
  const [actionError, setActionError] = useState('')

  const filtered = useMemo(() => {
    const needle = search.trim().toLocaleLowerCase()
    return items.filter((item) => (filter === 'archived') === Boolean(item.archived_at))
      .filter((item) => !needle || `${item.title} ${item.preview}`.toLocaleLowerCase().includes(needle))
      .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))
  }, [filter, items, search])
  const groups = useMemo(() => groupOrder.map((name) => ({ name, items: filtered.filter((item) => dateGroup(item.updated_at) === name) })).filter((group) => group.items.length), [filtered])

  async function runConfirmed() {
    setActionBusy(true); setActionError('')
    try {
      if (confirm === 'clear') await onClear()
      else if (targetId) await onDelete(targetId)
      setConfirm(null); setTargetId('')
    } catch (cause) { setActionError(cause instanceof Error ? cause.message : 'The history change could not be saved.') }
    finally { setActionBusy(false) }
  }

  async function saveRename(id: string) {
    const title = renameValue.trim()
    if (!title) return
    setActionBusy(true); setActionError('')
    try { await onRename(id, title); setRenamingId('') }
    catch (cause) { setActionError(cause instanceof Error ? cause.message : 'Could not rename this conversation.') }
    finally { setActionBusy(false) }
  }

  return <div className="conversation-history">
    <div className="conversation-history-toolbar">
      <div className="conversation-history-actions">
        <Button variant="primary" size="sm" onClick={onNew} disabled={busy}><Plus size={15} /> New conversation</Button>
        <Button variant="secondary" size="sm" onClick={() => { setOpen((value) => !value); setActionError('') }} aria-expanded={open} aria-controls="conversation-history-panel">
          <MessageSquareText size={15} /> History <span className="history-total">{items.length}</span>
        </Button>
      </div>
      {items.length > 0 && <Button variant="ghost" size="sm" className="history-clear-trigger" onClick={() => setConfirm('clear')} disabled={busy || actionBusy}><Trash2 size={14} /> Clear all</Button>}
    </div>
    {open && <section className="conversation-history-panel" id="conversation-history-panel" aria-label="Conversation history">
      <div className="history-panel-heading"><div><b>Your conversations</b><span>Saved with this document</span></div><Button variant="ghost" size="icon" aria-label="Close conversation history" onClick={() => setOpen(false)}><X size={16} /></Button></div>
      <div className="history-search"><Search size={15} /><Input aria-label="Search conversations" placeholder="Search titles and messages" value={search} onChange={(event) => setSearch(event.target.value)} /></div>
      <div className="history-filters" role="tablist" aria-label="Filter conversations">
        <button type="button" role="tab" aria-selected={filter === 'active'} className={filter === 'active' ? 'is-active' : ''} onClick={() => setFilter('active')}>Active <span>{items.filter((item) => !item.archived_at).length}</span></button>
        <button type="button" role="tab" aria-selected={filter === 'archived'} className={filter === 'archived' ? 'is-active' : ''} onClick={() => setFilter('archived')}>Archived <span>{items.filter((item) => item.archived_at).length}</span></button>
      </div>
      <div className="history-list" aria-live="polite">
        {loading ? <div className="history-state"><span className="history-spinner" /> Loading conversation history…</div>
          : error ? <div className="history-state history-state-error">{error}</div>
            : groups.length === 0 ? <div className="history-state">{search ? 'No conversations match your search.' : filter === 'archived' ? 'No archived conversations.' : 'No conversations yet. Start a new chat to save it here.'}</div>
              : groups.map((group) => <section className="history-group" key={group.name}><h4>{group.name}</h4>{group.items.map((item) => <article className={`history-item ${activeId === item.id ? 'is-current' : ''}`} key={item.id}>
                {renamingId === item.id ? <form className="history-rename" onSubmit={(event) => { event.preventDefault(); void saveRename(item.id) }}><Input aria-label="Conversation title" autoFocus maxLength={120} value={renameValue} onChange={(event) => setRenameValue(event.target.value)} onKeyDown={(event) => { if (event.key === 'Escape') setRenamingId('') }} /><Button variant="ghost" size="icon" aria-label="Save title" disabled={!renameValue.trim() || actionBusy}><Check size={15} /></Button></form>
                  : <><button className="history-item-main" type="button" onClick={() => { onOpen(item.id); setOpen(false) }} disabled={busy} aria-current={activeId === item.id ? 'true' : undefined}>
                    <span className="history-item-title">{item.title || 'Untitled conversation'}</span><span className="history-item-preview">{item.preview || 'No message preview'}</span>
                    <span className="history-item-meta"><span><Clock3 size={12} /> {shortDate(item.updated_at)}</span><span><MessageSquareText size={12} /> {item.message_count} messages</span></span>
                  </button><div className="history-item-menu-wrap"><Button variant="ghost" size="icon" className="history-menu-trigger" aria-label={`Actions for ${item.title}`} aria-expanded={menuId === item.id} onClick={() => setMenuId(menuId === item.id ? '' : item.id)}><MoreHorizontal size={17} /></Button>
                    {menuId === item.id && <div className="history-item-menu" role="menu"><button type="button" role="menuitem" onClick={() => { setRenamingId(item.id); setRenameValue(item.title); setMenuId('') }}>Rename</button><button type="button" role="menuitem" onClick={() => { void (async () => { setActionBusy(true); setActionError(''); try { await onArchive(item.id, !item.archived_at) } catch (cause) { setActionError(cause instanceof Error ? cause.message : 'Could not update archive state.') } finally { setActionBusy(false); setMenuId('') } })() }}><Archive size={14} /> {item.archived_at ? 'Restore' : 'Archive'}</button><button type="button" role="menuitem" className="history-delete-action" onClick={() => { setTargetId(item.id); setConfirm('delete'); setMenuId('') }}><Trash2 size={14} /> Delete</button></div>}
                  </div></>}
              </article>)}</section>)}
      </div>
      {(actionError || error) && <p className="history-action-error" role="alert">{actionError || error}</p>}
      <div className="history-panel-footer"><span>History is private to you</span>{items.length > 0 && <button type="button" onClick={() => setConfirm('clear')} disabled={busy || actionBusy}>Clear all history</button>}</div>
    </section>}
    <Dialog open={confirm !== null} onClose={() => { if (!actionBusy) setConfirm(null) }} title={confirm === 'clear' ? 'Clear conversation history?' : 'Delete this conversation?'}>
      <p className="history-confirm-copy">{confirm === 'clear' ? 'This permanently deletes every saved conversation and its messages for the selected PDF.' : 'This permanently deletes the conversation and all of its messages.'}</p>
      {actionError && <p className="history-action-error" role="alert">{actionError}</p>}
      <div className="history-confirm-actions"><Button variant="secondary" onClick={() => setConfirm(null)} disabled={actionBusy}>Cancel</Button><Button variant="primary" className="history-confirm-delete" onClick={() => void runConfirmed()} disabled={actionBusy}>{actionBusy ? 'Deleting…' : confirm === 'clear' ? 'Clear history' : 'Delete conversation'}</Button></div>
    </Dialog>
  </div>
}
