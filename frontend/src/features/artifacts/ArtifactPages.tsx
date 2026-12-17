import { useEffect, useState, type ReactNode } from 'react'
import { ArrowRight, BookOpen, BookmarkCheck, Check, ChevronDown, CircleHelp, FileText, GraduationCap, LoaderCircle, NotebookPen, Sparkles, WandSparkles } from 'lucide-react'
import { Link } from 'react-router-dom'
import { Button } from '../../components/ui/Button'
import { Card } from '../../components/ui/Card'
import { fetchDocuments, fetchGeneratedArtifacts, generateNotes, generateQuestions, generateSummary } from '../../lib/documentsApi'
import type { ArtifactType, CitationText, GeneratedArtifact, GeneratedNotes, GeneratedQuestions, GeneratedSummary, StoredDocument } from '../../types'

const lengthOptions = [
  { value: 'concise', label: 'Concise' },
  { value: 'balanced', label: 'Balanced' },
  { value: 'comprehensive', label: 'Comprehensive' },
] as const

export function SummariesPage() {
  return <ArtifactStudio kind="summary" />
}

export function NotesPage() {
  return <ArtifactStudio kind="notes" />
}

export function GeneratorPage() {
  return <ArtifactStudio kind="questions" />
}

function ArtifactStudio({ kind }: { kind: ArtifactType }) {
  const [documents, setDocuments] = useState<StoredDocument[]>([])
  const [documentId, setDocumentId] = useState('')
  const [history, setHistory] = useState<GeneratedArtifact[]>([])
  const [active, setActive] = useState<GeneratedArtifact | null>(null)
  const [loadingDocuments, setLoadingDocuments] = useState(true)
  const [loadingHistory, setLoadingHistory] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [error, setError] = useState('')
  const [summaryType, setSummaryType] = useState<'short' | 'detailed' | 'sections'>('short')
  const [length, setLength] = useState<'concise' | 'balanced' | 'comprehensive'>('balanced')
  const [notesStyle, setNotesStyle] = useState<'study' | 'exam'>('study')
  const [questionCount, setQuestionCount] = useState(8)
  const [difficulty, setDifficulty] = useState<'easy' | 'medium' | 'hard'>('medium')
  const [questionTypes, setQuestionTypes] = useState<('multiple_choice' | 'short_answer' | 'long_answer')[]>(['multiple_choice', 'short_answer', 'long_answer'])

  useEffect(() => {
    const controller = new AbortController()
    fetchDocuments(controller.signal)
      .then((result) => {
        const ready = result.items.filter((item) => item.status === 'ready' && item.pages_with_text > 0)
        setDocuments(ready)
        setDocumentId((current) => current || ready[0]?.id || '')
      })
      .catch((loadError: unknown) => {
        if (!controller.signal.aborted) setError(loadError instanceof Error ? loadError.message : 'Could not load your documents.')
      })
      .finally(() => { if (!controller.signal.aborted) setLoadingDocuments(false) })
    return () => controller.abort()
  }, [])

  useEffect(() => {
    if (!documentId) {
      setHistory([])
      setActive(null)
      return
    }
    const controller = new AbortController()
    setLoadingHistory(true)
    setError('')
    fetchGeneratedArtifacts<GeneratedSummary | GeneratedNotes | GeneratedQuestions>(documentId, kind, controller.signal)
      .then((result) => {
        setHistory(result.items)
        setActive((current) => current && result.items.some((item) => item.id === current.id) ? current : result.items[0] ?? null)
      })
      .catch((loadError: unknown) => {
        if (!controller.signal.aborted) setError(loadError instanceof Error ? loadError.message : 'Could not load saved work.')
      })
      .finally(() => { if (!controller.signal.aborted) setLoadingHistory(false) })
    return () => controller.abort()
  }, [documentId, kind])

  const pageContent = kind === 'summary'
    ? { overline: 'AT A GLANCE', title: 'Summaries', subtitle: 'Find the shape of a long read, with evidence close at hand.', icon: FileText, button: 'Create summary' }
    : kind === 'notes'
      ? { overline: 'IDEAS TO KEEP', title: 'Smart notes', subtitle: 'Turn a document into clear, topic-wise study notes.', icon: NotebookPen, button: 'Create study notes' }
      : { overline: 'PRACTICE & RECALL', title: 'Question generator', subtitle: 'Build a focused practice set from your document.', icon: CircleHelp, button: 'Generate questions' }
  const HeadingIcon = pageContent.icon
  const selectedDocument = documents.find((document) => document.id === documentId)

  function toggleQuestionType(value: 'multiple_choice' | 'short_answer' | 'long_answer') {
    setQuestionTypes((current) => current.includes(value) ? current.filter((item) => item !== value) : [...current, value])
  }

  async function create() {
    if (!documentId || generating) return
    setGenerating(true)
    setError('')
    try {
      const artifact = kind === 'summary'
        ? await generateSummary(documentId, { summary_type: summaryType, length })
        : kind === 'notes'
          ? await generateNotes(documentId, { style: notesStyle, length })
          : await generateQuestions(documentId, { count: questionCount, difficulty, question_types: questionTypes })
      setHistory((current) => [artifact, ...current.filter((item) => item.id !== artifact.id)])
      setActive(artifact)
    } catch (generationError) {
      setError(generationError instanceof Error ? generationError.message : 'Generation failed. Please try again.')
    } finally {
      setGenerating(false)
    }
  }

  return <div className="page-enter artifact-studio">
    <div className="page-heading-row"><div><div className="eyebrow"><span className="eyebrow-line" /> {pageContent.overline}</div><h1>{pageContent.title}</h1><p className="page-subtitle">{pageContent.subtitle}</p></div><div className="artifact-save-note"><BookmarkCheck size={15} /> New results save to this document</div></div>
    {error && documents.length === 0 && !loadingDocuments && <div className="inline-alert" role="alert">{error}</div>}

    {loadingDocuments ? <div className="documents-loading"><LoaderCircle size={18} className="spin" /> Loading your library…</div> : documents.length === 0 ? <Card className="artifact-empty"><div className="artifact-illustration"><div className="artifact-ring" /><div className="artifact-sheet"><span /><span /><span /><span /></div><div className="artifact-icon"><HeadingIcon size={22} /></div><div className="artifact-spark">✳</div></div><h2>Choose a document to begin.</h2><p>Add a PDF and wait for its text extraction to finish. Generated content will be grounded in its pages and saved in your library.</p><Link to="/documents" className="artifact-link">Browse documents <ArrowRight size={16} /></Link></Card> : <div className="artifact-workspace">
      <Card className="artifact-controls">
        <div className="artifact-control-head"><div className="artifact-control-icon"><HeadingIcon size={17} /></div><div><h2>Set up your {kind === 'summary' ? 'summary' : kind === 'notes' ? 'notes' : 'practice set'}</h2><p>Only processed document text is used.</p></div></div>
        <label className="artifact-field"><span>Document</span><span className="artifact-select-wrap"><select value={documentId} onChange={(event) => { setDocumentId(event.target.value); setActive(null) }}>{documents.map((document) => <option key={document.id} value={document.id}>{document.original_filename}</option>)}</select><ChevronDown size={14} /></span></label>

        {kind === 'summary' && <>
          <fieldset className="artifact-fieldset"><legend>Summary format</legend><div className="artifact-choice-row">{([['short', 'Short'], ['detailed', 'Detailed'], ['sections', 'By section']] as const).map(([value, label]) => <button key={value} type="button" className={`artifact-choice ${summaryType === value ? 'selected' : ''}`} onClick={() => setSummaryType(value)}>{label}</button>)}</div></fieldset>
          <SelectField label="Level of detail" value={length} onChange={(value) => setLength(value as typeof length)} options={lengthOptions} />
          <div className="artifact-hint"><Sparkles size={14} /><span>Includes key points, keywords, takeaways, and page citations.</span></div>
        </>}

        {kind === 'notes' && <>
          <fieldset className="artifact-fieldset"><legend>Notes style</legend><div className="artifact-choice-row">{([['study', 'Study notes'], ['exam', 'Exam focus']] as const).map(([value, label]) => <button key={value} type="button" className={`artifact-choice ${notesStyle === value ? 'selected' : ''}`} onClick={() => setNotesStyle(value)}>{label}</button>)}</div></fieldset>
          <SelectField label="Level of detail" value={length} onChange={(value) => setLength(value as typeof length)} options={lengthOptions} />
          <div className="artifact-hint"><GraduationCap size={15} /><span>Organizes supported definitions, concepts, examples, pros and cons.</span></div>
        </>}

        {kind === 'questions' && <>
          <label className="artifact-field"><span>Number of questions <b>{questionCount}</b></span><input type="range" min={1} max={20} value={questionCount} onChange={(event) => setQuestionCount(Number(event.target.value))} /></label>
          <SelectField label="Difficulty" value={difficulty} onChange={(value) => setDifficulty(value as typeof difficulty)} options={[{ value: 'easy', label: 'Easy' }, { value: 'medium', label: 'Medium' }, { value: 'hard', label: 'Hard' }]} />
          <fieldset className="artifact-fieldset"><legend>Question types <small>Choose at least one</small></legend><div className="artifact-check-list">
            {([['multiple_choice', 'Multiple choice'], ['short_answer', 'Short answer'], ['long_answer', 'Descriptive']] as const).map(([value, label]) => <label key={value}><input type="checkbox" checked={questionTypes.includes(value)} onChange={() => toggleQuestionType(value)} /><span className="custom-check"><Check size={11} /></span><span>{label}</span></label>)}
          </div></fieldset>
        </>}

        <Button variant="primary" className="artifact-generate-button" disabled={!documentId || generating || (kind === 'questions' && questionTypes.length === 0)} onClick={() => void create()}>{generating ? <><LoaderCircle size={15} className="spin" /> Reading the document…</> : <><WandSparkles size={15} /> {pageContent.button}</>}</Button>
        {generating && <p className="artifact-progress-copy">Long documents are processed in page-cited sections. This may take a little while.</p>}
      </Card>

      <section className="artifact-results-column" aria-live="polite">
        {error && <div className="inline-alert" role="alert">{error}</div>}
        <Card className="artifact-result-card">
          {active ? <>
            <div className="artifact-result-head"><div><div className="section-overline">{kind === 'summary' ? 'DOCUMENT SUMMARY' : kind === 'notes' ? 'STUDY NOTES' : 'PRACTICE SET'}</div><h2>{selectedDocument?.original_filename}</h2></div><span className="artifact-result-date">Saved · {formatDate(active.created_at)}</span></div>
            <div className="artifact-result-body">
              {kind === 'summary' && <SummaryPreview result={active.result as GeneratedSummary} documentId={documentId} />}
              {kind === 'notes' && <NotesPreview result={active.result as GeneratedNotes} documentId={documentId} />}
              {kind === 'questions' && <QuestionsPreview result={active.result as GeneratedQuestions} documentId={documentId} />}
            </div>
          </> : <div className="artifact-result-empty"><div className="artifact-empty-mark"><BookOpen size={21} /></div><h2>{loadingHistory ? 'Opening saved work…' : 'Your generated content will appear here.'}</h2><p>{loadingHistory ? 'Checking this document’s saved results.' : `Create a ${kind === 'summary' ? 'summary' : kind === 'notes' ? 'set of notes' : 'practice set'} to see a page-cited preview.`}</p></div>}
        </Card>

        <Card className="artifact-history-card"><div className="artifact-history-head"><div><h2>Saved for this document</h2><p>{history.length} {history.length === 1 ? 'result' : 'results'}</p></div><span className="artifact-history-icon"><BookmarkCheck size={16} /></span></div>
          {history.length ? <div className="artifact-history-list">{history.map((item) => <button key={item.id} className={`artifact-history-item ${active?.id === item.id ? 'active' : ''}`} onClick={() => setActive(item)}><span className="artifact-history-copy"><b>{historyTitle(item, kind)}</b><small>{formatDate(item.created_at)}</small></span><ArrowRight size={14} /></button>)}</div> : <div className="artifact-history-empty">{loadingHistory ? 'Loading saved results…' : 'Generated results are saved automatically.'}</div>}
        </Card>
      </section>
    </div>}
  </div>
}

function SelectField({ label, value, onChange, options }: { label: string; value: string; onChange: (value: string) => void; options: readonly { value: string; label: string }[] }) {
  return <label className="artifact-field"><span>{label}</span><span className="artifact-select-wrap"><select value={value} onChange={(event) => onChange(event.target.value)}>{options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select><ChevronDown size={14} /></span></label>
}

function SummaryPreview({ result, documentId }: { result: GeneratedSummary; documentId: string }) {
  return <>
    <section className="generated-section generated-overview"><h3><Sparkles size={15} /> In a nutshell</h3><p>{result.overview.text}</p><SourceLinks pages={result.overview.pages} documentId={documentId} /></section>
    {!!result.section_summaries.length && <section className="generated-section"><h3>By section</h3><div className="generated-section-list">{result.section_summaries.map((item, index) => <article key={`${item.title}-${index}`} className="generated-subsection"><h4>{item.title}</h4><p>{item.summary.text}</p><SourceLinks pages={item.summary.pages} documentId={documentId} /></article>)}</div></section>}
    <CitationList title="Important points" items={result.important_points} documentId={documentId} />
    {!!result.keywords.length && <section className="generated-section"><h3>Keywords</h3><div className="artifact-keywords">{result.keywords.map((word) => <span key={word}>{word}</span>)}</div></section>}
    <CitationList title="Key takeaways" items={result.key_takeaways} documentId={documentId} />
    {result.unavailable && <UnavailableMessage>{result.unavailable}</UnavailableMessage>}
  </>
}

function NotesPreview({ result, documentId }: { result: GeneratedNotes; documentId: string }) {
  return <>
    {!result.topics.length && <UnavailableMessage>{result.unavailable || 'The document did not contain enough supported text to build notes.'}</UnavailableMessage>}
    {result.topics.map((topic, index) => <section className="generated-topic" key={`${topic.title}-${index}`}>
      <div className="generated-topic-head"><span>{String(index + 1).padStart(2, '0')}</span><h3>{topic.title}</h3></div>
      {topic.overview.text && <p className="generated-topic-overview">{topic.overview.text}<SourceLinks pages={topic.overview.pages} documentId={documentId} /></p>}
      {!!topic.definitions.length && <div className="generated-section"><h4>Definitions</h4><dl className="generated-definitions">{topic.definitions.map((item) => <div key={item.term}><dt>{item.term}</dt><dd>{item.definition}<SourceLinks pages={item.pages} documentId={documentId} /></dd></div>)}</dl></div>}
      <CitationList title="Key concepts" items={topic.key_concepts} documentId={documentId} />
      <div className="generated-two-col"><CitationList title="Advantages" items={topic.advantages} documentId={documentId} /><CitationList title="Limitations" items={topic.disadvantages} documentId={documentId} /></div>
      <CitationList title="Examples" items={topic.examples} documentId={documentId} />
      {topic.exam_explanation.text && <div className="generated-exam"><h4><GraduationCap size={14} /> Exam-ready explanation</h4><p>{topic.exam_explanation.text}</p><SourceLinks pages={topic.exam_explanation.pages} documentId={documentId} /></div>}
    </section>)}
    {result.unavailable && result.topics.length > 0 && <UnavailableMessage>{result.unavailable}</UnavailableMessage>}
  </>
}

function QuestionsPreview({ result, documentId }: { result: GeneratedQuestions; documentId: string }) {
  let index = 0
  return <>
    {!!result.multiple_choice.length && <section className="generated-section"><h3>Multiple choice</h3><div className="generated-question-list">{result.multiple_choice.map((item) => { index += 1; return <article className="generated-question" key={`mcq-${index}`}><QuestionHeading index={index} question={item.question} /><ol type="A">{item.options.map((option, optionIndex) => <li className={optionIndex === item.correct_option ? 'correct-option' : ''} key={`${optionIndex}-${option}`}><span>{option}</span>{optionIndex === item.correct_option && <Check size={14} aria-label="Correct answer" />}</li>)}</ol><div className="question-explanation"><b>Why it’s correct</b><p>{item.explanation}</p><SourceLinks pages={item.pages} documentId={documentId} /></div></article> })}</div></section>}
    {!!result.short_answer.length && <section className="generated-section"><h3>Short answer</h3><div className="generated-question-list">{result.short_answer.map((item) => { index += 1; return <article className="generated-question" key={`short-${index}`}><QuestionHeading index={index} question={item.question} /><div className="question-explanation"><b>Suggested answer</b><p>{item.answer}</p><SourceLinks pages={item.pages} documentId={documentId} /></div></article> })}</div></section>}
    {!!result.long_answer.length && <section className="generated-section"><h3>Descriptive questions</h3><div className="generated-question-list">{result.long_answer.map((item) => { index += 1; return <article className="generated-question" key={`long-${index}`}><QuestionHeading index={index} question={item.question} /><div className="question-explanation"><b>Answer outline</b><p>{item.answer_outline}</p><SourceLinks pages={item.pages} documentId={documentId} /></div></article> })}</div></section>}
    {result.unavailable && <UnavailableMessage>{result.unavailable}</UnavailableMessage>}
    {!index && !result.unavailable && <UnavailableMessage>No cited questions could be generated from the selected text.</UnavailableMessage>}
  </>
}

function QuestionHeading({ index, question }: { index: number; question: string }) { return <div className="generated-question-heading"><span>{String(index).padStart(2, '0')}</span><h4>{question}</h4></div> }

function CitationList({ title, items, documentId }: { title: string; items: CitationText[]; documentId: string }) {
  if (!items.length) return null
  return <section className="generated-section"><h3>{title}</h3><ul className="generated-citation-list">{items.map((item, index) => <li key={`${item.text}-${index}`}><span>{item.text}</span><SourceLinks pages={item.pages} documentId={documentId} /></li>)}</ul></section>
}

function SourceLinks({ pages, documentId }: { pages: number[]; documentId: string }) {
  const uniquePages = [...new Set(pages)]
  if (!uniquePages.length) return null
  return <span className="artifact-sources" aria-label="Source pages">{uniquePages.map((page) => <Link key={page} to={`/documents/${documentId}?page=${page}`}>Page {page}</Link>)}</span>
}

function UnavailableMessage({ children }: { children: ReactNode }) { return <div className="artifact-unavailable"><BookOpen size={14} /><span>{children}</span></div> }

function historyTitle(artifact: GeneratedArtifact, kind: ArtifactType): string {
  const config = artifact.config
  if (kind === 'summary') return `${labelValue(config.summary_type)} · ${labelValue(config.length)}`
  if (kind === 'notes') return `${config.style === 'exam' ? 'Exam focus' : 'Study notes'} · ${labelValue(config.length)}`
  return `${config.count} questions · ${labelValue(config.difficulty)}`
}

function labelValue(value: unknown): string { return typeof value === 'string' ? value.charAt(0).toUpperCase() + value.slice(1) : 'Saved' }
function formatDate(value: string): string { return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(value)) }
