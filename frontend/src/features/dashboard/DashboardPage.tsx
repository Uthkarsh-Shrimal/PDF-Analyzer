import { useEffect, useState } from 'react'
import { ArrowRight, ArrowUpRight, Clock3, FilePlus2, FileText, MessageSquareText } from 'lucide-react'
import { Link } from 'react-router-dom'
import { Card } from '../../components/ui/Card'
import { fetchDocuments } from '../../lib/documentsApi'
import type { StoredDocument } from '../../types'
import { useAuth } from '../auth/AuthContext'

export function DashboardPage() {
  const [documents, setDocuments] = useState<StoredDocument[]>([])
  const [documentsLoading, setDocumentsLoading] = useState(true)
  const { user } = useAuth()

  useEffect(() => {
    const controller = new AbortController()
    fetchDocuments(controller.signal).then((result) => setDocuments(result.items)).catch(() => setDocuments([])).finally(() => setDocumentsLoading(false))
    return () => controller.abort()
  }, [])

  return <div className="page-enter dashboard-page">
    <div className="welcome-row"><div><div className="eyebrow">WORKSPACE OVERVIEW</div><h1>Good to see you, {user?.name.split(' ')[0]}</h1><p className="page-subtitle">Your documents and reading tools, all in one place.</p></div><Link to="/documents?upload=1" className="button button-primary button-md new-doc-button"><FilePlus2 size={17} /> Add a document</Link></div>
    <section className="stats-grid dashboard-stats" aria-label="Workspace overview">
      <StatCard icon={FileText} tone="lavender" label="Documents" value={documentsLoading ? '…' : String(documents.length)} foot="In your library" />
      <Link to="/chat" className="dashboard-tool-link"><StatCard icon={MessageSquareText} tone="mint" label="Chat with a PDF" value="Open" foot="Ask questions with citations" /></Link>
      <Link to="/summaries" className="dashboard-tool-link"><StatCard icon={Clock3} tone="peach" label="Summaries & notes" value="Open" foot="Build a study guide" /></Link>
    </section>
    <Card className="recent-card dashboard-recent"><div className="section-heading"><div><div className="section-overline">LIBRARY</div><h2>Recent documents</h2></div><Link to="/documents" className="text-link">View library <ArrowRight size={15} /></Link></div><div className="recent-list">{documentsLoading ? <div className="dashboard-library-empty">Loading your library…</div> : documents.length ? documents.slice(0, 5).map((doc, index) => <Link className="recent-item recent-item-link" to={`/documents/${doc.id}`} key={doc.id}><div className={`document-icon ${['violet', 'blue', 'amber'][index % 3]}`}><FileText size={19} strokeWidth={1.7} /></div><div className="recent-doc-copy"><b>{doc.original_filename}</b><span>{doc.page_count} {doc.page_count === 1 ? 'page' : 'pages'} · PDF</span></div><span className="recent-date">{formatShortDate(doc.created_at)}</span><ArrowRight size={15} className="recent-arrow" /></Link>) : <div className="dashboard-library-empty">Your library is empty. <Link to="/documents?upload=1">Add your first PDF <ArrowRight size={13} /></Link></div>}</div></Card>
  </div>
}


function StatCard({ icon: Icon, tone, label, value, foot }: { icon: typeof FileText; tone: string; label: string; value: string; foot: string }) {
  return <Card className="stat-card"><div className="stat-top"><div className={`stat-icon ${tone}`}><Icon size={18} /></div>{value !== '—' && <span className="stat-change"><ArrowUpRight size={13} /> In your space</span>}</div><div className="stat-value">{value}</div><div className="stat-label">{label}</div><div className="stat-foot">{foot}</div></Card>
}

function formatShortDate(value: string): string {
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(new Date(value))
}
