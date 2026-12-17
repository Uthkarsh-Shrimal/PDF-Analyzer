import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowRight, BookOpen, Check, LoaderCircle, MessageSquareText, Sparkles } from 'lucide-react'
import { Link } from 'react-router-dom'
import { Button } from '../../components/ui/Button'
import { Card } from '../../components/ui/Card'
import { Input } from '../../components/ui/Input'
import { askDocumentQuestion, clearConversations, deleteConversation, fetchConversation, fetchConversations, fetchDocuments, updateConversation, type StoredConversation } from '../../lib/documentsApi'
import { ConversationHistory } from './ConversationHistory'
import type { ChatTurn, StoredDocument } from '../../types'

type ChatMessage = ChatTurn & { id: string; sources?: { page_number: number; excerpt: string; section_title?: string | null }[] }

const suggestions = [
  'What are the main ideas in this document?',
  'What evidence supports the key conclusion?',
  'Explain an important concept in simple terms.',
]

export function ChatPage() {
  const [documents, setDocuments] = useState<StoredDocument[]>([])
  const [selectedDocumentId, setSelectedDocumentId] = useState('')
  const [conversationId, setConversationId] = useState('')
  const [conversations, setConversations] = useState<StoredConversation[]>([])
  const [loadingConversation, setLoadingConversation] = useState(false)
  const [loadingHistory, setLoadingHistory] = useState(false)
  const [historyError, setHistoryError] = useState('')
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [question, setQuestion] = useState('')
  const [mode, setMode] = useState<'answer' | 'compare' | 'explain' | 'summarize'>('answer')
  const [pageStart, setPageStart] = useState('')
  const [pageEnd, setPageEnd] = useState('')
  const [selectedText, setSelectedText] = useState('')
  const [loadingDocuments, setLoadingDocuments] = useState(true)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const conversationRequest = useRef(0)

  useEffect(() => {
    const controller = new AbortController()
    fetchDocuments(controller.signal)
      .then((result) => {
        const readyDocuments = result.items.filter((document) => document.status === 'ready' && document.pages_with_text > 0)
        setDocuments(readyDocuments)
        setSelectedDocumentId((current) => current || readyDocuments[0]?.id || '')
      })
      .catch((loadError: unknown) => {
        if (!controller.signal.aborted) setError(loadError instanceof Error ? loadError.message : 'Could not load documents.')
      })
      .finally(() => { if (!controller.signal.aborted) setLoadingDocuments(false) })
    return () => controller.abort()
  }, [])

  useEffect(() => {
    if (!selectedDocumentId) { setConversations([]); setLoadingHistory(false); return }
    const controller = new AbortController()
    setLoadingHistory(true); setHistoryError('')
    fetchConversations(selectedDocumentId, controller.signal)
      .then((items) => { if (!controller.signal.aborted) setConversations([...new Map(items.map((item) => [item.id, item])).values()]) })
      .catch((loadError: unknown) => { if (!controller.signal.aborted) setHistoryError(loadError instanceof Error ? loadError.message : 'Could not load chat history.') })
      .finally(() => { if (!controller.signal.aborted) setLoadingHistory(false) })
    return () => controller.abort()
  }, [selectedDocumentId])

  function chooseDocument(id: string) {
    conversationRequest.current += 1
    setLoadingConversation(false)
    setSelectedDocumentId(id)
    setConversationId('')
    setConversations([])
    setMessages([])
    setError('')
  }

  async function openConversation(id: string) {
    if (!selectedDocumentId) return
    const documentId = selectedDocumentId
    const requestId = ++conversationRequest.current
    setLoadingConversation(true); setError('')
    try {
      const record = await fetchConversation(documentId, id)
      if (requestId !== conversationRequest.current) return
      setConversationId(record.id)
      setMessages(record.messages.map((message, index) => ({ id: `${record.id}-${index}`, role: message.role, content: message.content, sources: message.sources })))
    } catch (loadError) { if (requestId === conversationRequest.current) setError(loadError instanceof Error ? loadError.message : 'Could not open this conversation.') }
    finally { if (requestId === conversationRequest.current) setLoadingConversation(false) }
  }

  async function sendQuestion(value = question) {
    const cleanQuestion = value.trim()
    if (!cleanQuestion || !selectedDocumentId || sending) return
    const documentId = selectedDocumentId
    const activeConversationId = conversationId
    const requestId = conversationRequest.current
    const history = messages.slice(-8).map(({ role, content }) => ({ role, content }))
    const pendingMessageId = crypto.randomUUID()
    setMessages((current) => [...current, { id: pendingMessageId, role: 'user', content: cleanQuestion }])
    setQuestion('')
    setSending(true)
    setError('')
    try {
      const response = await askDocumentQuestion(documentId, cleanQuestion, history, activeConversationId || undefined, {
        mode,
        ...(pageStart && Number.isInteger(Number(pageStart)) ? { page_start: Number(pageStart) } : {}),
        ...(pageEnd && Number.isInteger(Number(pageEnd)) ? { page_end: Number(pageEnd) } : {}),
        ...(selectedText.trim() ? { selected_text: selectedText.trim() } : {}),
      })
      if (requestId !== conversationRequest.current) return
      setConversationId(response.conversation_id)
      setMessages((current) => [...current, {
        id: crypto.randomUUID(),
        role: 'assistant',
        content: response.answer,
        sources: response.sources,
      }])
      void fetchConversations(documentId).then((items) => {
        if (requestId === conversationRequest.current) setConversations([...new Map(items.map((item) => [item.id, item])).values()])
      }).catch(() => undefined)
    } catch (chatError) {
      if (requestId === conversationRequest.current) {
        setMessages((current) => current.filter((message) => message.id !== pendingMessageId))
        setError(chatError instanceof Error ? chatError.message : 'The AI could not answer this question.')
      }
    } finally {
      setSending(false)
    }
  }

  function submitQuestion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void sendQuestion()
  }

  function startNewConversation() {
    conversationRequest.current += 1
    setConversationId(''); setMessages([]); setError('')
  }

  async function renameConversation(id: string, title: string) {
    if (!selectedDocumentId) return
    const updated = await updateConversation(selectedDocumentId, id, { title })
    setConversations((current) => current.map((item) => item.id === id ? updated : item))
  }

  async function archiveConversation(id: string, archived: boolean) {
    if (!selectedDocumentId) return
    const updated = await updateConversation(selectedDocumentId, id, { archived })
    setConversations((current) => current.map((item) => item.id === id ? updated : item))
    if (archived && conversationId === id) startNewConversation()
  }

  async function removeConversation(id: string) {
    if (!selectedDocumentId) return
    await deleteConversation(selectedDocumentId, id)
    setConversations((current) => current.filter((item) => item.id !== id))
    if (conversationId === id) startNewConversation()
  }

  async function clearHistory() {
    if (!selectedDocumentId) return
    await clearConversations(selectedDocumentId)
    setConversations([]); startNewConversation()
  }

  const selectedDocument = documents.find((document) => document.id === selectedDocumentId)

  return <div className="page-enter">
    <div className="page-heading-row"><div><div className="eyebrow"><span className="eyebrow-line" /> THINK OUT LOUD</div><h1>AI chat</h1><p className="page-subtitle">Ask a question and follow its evidence back to the page.</p></div></div>
    <div className="chat-layout">
      <Card className="chat-main">
        <div className="chat-context">
          <div className="chat-context-icon"><BookOpen size={17} /></div>
          <div><b>{selectedDocument?.original_filename ?? 'Choose a document to begin'}</b><span>{selectedDocument ? 'Answers are grounded in this PDF' : 'Only text-ready documents can be used for chat'}</span></div>
          <label className="chat-document-picker"><span className="sr-only">Select a document</span><select aria-label="Select a document" value={selectedDocumentId} onChange={(event) => chooseDocument(event.target.value)} disabled={loadingDocuments || documents.length === 0 || sending || loadingConversation}>
            {loadingDocuments && <option value="">Loading documents…</option>}
            {!loadingDocuments && documents.length === 0 && <option value="">No text-ready documents</option>}
            {documents.map((document) => <option key={document.id} value={document.id}>{document.original_filename}</option>)}
          </select></label>
        </div>

        <ConversationHistory items={conversations} activeId={conversationId} loading={loadingHistory} busy={sending || loadingConversation} error={historyError} onNew={startNewConversation} onOpen={(id) => void openConversation(id)} onRename={renameConversation} onArchive={archiveConversation} onDelete={removeConversation} onClear={clearHistory} />

        <div className={`chat-body ${messages.length ? 'has-messages' : ''}`}>
          {messages.length === 0 ? <div className="chat-welcome">
            <div className="chat-spark"><Sparkles size={22} /></div>
            <h2>{selectedDocument ? 'What would you like to understand?' : 'Your reading, ready to explore.'}</h2>
            <p>{selectedDocument ? 'Ask about an idea, detail, or connection. Page references keep the source close.' : loadingDocuments ? 'Loading your text-ready documents…' : 'Upload a PDF with extracted text, then come back to ask grounded questions.'}</p>
            {selectedDocument ? <div className="suggestion-list">{suggestions.map((item, index) => <button key={item} onClick={() => void sendQuestion(item)} disabled={sending}><span className="suggestion-mark">0{index + 1}</span><span>{item}</span><ArrowRight size={15} /></button>)}</div>
              : !loadingDocuments && <Link className="artifact-link" to="/documents">Browse documents <ArrowRight size={15} /></Link>}
          </div> : <div className="chat-messages" aria-live="polite">{messages.map((message) => <article key={message.id} className={`chat-message message-${message.role}`}>
            <div className="message-avatar">{message.role === 'assistant' ? <Sparkles size={14} /> : 'You'}</div>
            <div className="message-content"><div className="message-copy">{message.content}</div>
              {message.sources && message.sources.length > 0 && <div className="message-sources"><span>Sources</span>{message.sources.map((source) => <Link key={source.page_number} to={`/documents/${selectedDocumentId}?page=${source.page_number}`} title={source.excerpt}><FileReference /> Page {source.page_number}{source.section_title ? ` · ${source.section_title}` : ''}</Link>)}</div>}
            </div>
          </article>)}{sending && <div className="chat-thinking"><LoaderCircle size={15} className="spin" /> Searching the document and checking its sources…</div>}</div>}
        </div>

        {error && <div className="chat-error" role="alert">{error}</div>}
        <div className="chat-advanced-controls">
          <label><span>Task</span><select aria-label="Chat task" value={mode} onChange={(event) => setMode(event.target.value as typeof mode)} disabled={sending}><option value="answer">Ask</option><option value="compare">Compare sections</option><option value="explain">Explain text</option><option value="summarize">Summarize section</option></select></label>
          <label><span>From page</span><Input type="number" min="1" aria-label="First page" placeholder="Any" value={pageStart} onChange={(event) => setPageStart(event.target.value)} disabled={sending} /></label>
          <label><span>To page</span><Input type="number" min="1" aria-label="Last page" placeholder="Any" value={pageEnd} onChange={(event) => setPageEnd(event.target.value)} disabled={sending} /></label>
          <details className="chat-selected-text"><summary>Explain selected text</summary><textarea aria-label="Selected text" placeholder="Paste a passage from the PDF to explain or contextualize it…" value={selectedText} onChange={(event) => setSelectedText(event.target.value)} maxLength={6000} disabled={sending} /></details>
        </div>
        <form className="chat-composer" onSubmit={submitQuestion}>
          <Input aria-label="Ask a question" placeholder={selectedDocument ? 'Ask something about this document…' : 'Select a text-ready document first'} value={question} onChange={(event) => setQuestion(event.target.value)} disabled={!selectedDocument || sending} maxLength={1000} />
          <Button variant="primary" size="icon" aria-label="Send question" disabled={!selectedDocument || !question.trim() || sending}><ArrowRight size={17} /></Button>
        </form>
        <div className="chat-disclaimer">AI answers use retrieved PDF passages. Check important details against the original document.</div>
      </Card>

      <Card className="chat-side"><div className="section-overline">GROUNDED IN YOUR READING</div><h3>Stay curious.</h3><p>Relevant passages are retrieved before the answer is generated.</p><div className="tip-list"><div><span><Check size={13} /></span><p>Only the selected document is searched</p></div><div><span><Check size={13} /></span><p>Answers are asked to cite supporting pages</p></div><div><span><Check size={13} /></span><p>Text excerpts, not the whole PDF, are sent for each question</p></div></div><div className="chat-side-foot"><MessageSquareText size={15} /><span>Ask a focused question</span><ArrowRight size={14} /></div></Card>
    </div>
  </div>
}

function FileReference() {
  return <span aria-hidden="true" className="citation-mark">↗</span>
}
