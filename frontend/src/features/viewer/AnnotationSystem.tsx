import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react'
import { Check, CircleHelp, FileText, Highlighter, LoaderCircle, MessageSquareText, Minus, Pencil, Save, Square, Strikethrough, Trash2, Underline } from 'lucide-react'
import { Button } from '../../components/ui/Button'
import { Dialog } from '../../components/ui/Dialog'
import { deleteAnnotation, fetchAnnotations, createAnnotation, updateAnnotation, type AnnotationColor, type AnnotationKind, type AnnotationPoint, type AnnotationRect, type NewPdfAnnotation, type PdfAnnotation } from '../../lib/documentsApi'

type LocalAnnotation = PdfAnnotation & { saveState?: 'saving' | 'failed'; saveError?: string }
type TextTool = Extract<AnnotationKind, 'highlight' | 'underline' | 'strikethrough' | 'note'>
type DrawingTool = Extract<AnnotationKind, 'freehand' | 'rectangle' | 'line'>
type Tool = 'select' | TextTool | DrawingTool
type AnnotationSlots = {
  toolbar: ReactNode
  sidebar: ReactNode
  overlay: ReactNode
  pageRef: RefObject<HTMLDivElement | null>
  shellRef: RefObject<HTMLDivElement | null>
  onSelectionEnd: () => void
}
type AnnotationSystemProps = {
  documentId: string
  pageNumber: number
  onNavigatePage: (page: number) => void
  children: (slots: AnnotationSlots) => ReactNode
}

const palette: { value: AnnotationColor; label: string }[] = [
  { value: 'yellow', label: 'Sunflower' }, { value: 'green', label: 'Sage' }, { value: 'blue', label: 'Blue' },
  { value: 'pink', label: 'Rose' }, { value: 'violet', label: 'Violet' },
]
const textTools: { value: TextTool; label: string; icon: typeof Highlighter }[] = [
  { value: 'highlight', label: 'Highlight selected text', icon: Highlighter },
  { value: 'underline', label: 'Underline selected text', icon: Underline },
  { value: 'strikethrough', label: 'Strike through selected text', icon: Strikethrough },
  { value: 'note', label: 'Comment on selected text', icon: MessageSquareText },
]
const drawTools: { value: DrawingTool; label: string; icon: typeof Pencil }[] = [
  { value: 'freehand', label: 'Freehand drawing', icon: Pencil },
  { value: 'rectangle', label: 'Draw rectangle', icon: Square },
  { value: 'line', label: 'Draw line', icon: Minus },
]

function normalizePoint(clientX: number, clientY: number, bounds: DOMRect): AnnotationPoint {
  return {
    x: Math.max(0, Math.min(1, (clientX - bounds.left) / Math.max(bounds.width, 1))),
    y: Math.max(0, Math.min(1, (clientY - bounds.top) / Math.max(bounds.height, 1))),
  }
}

function annotationPayload(annotation: LocalAnnotation): NewPdfAnnotation {
  return {
    id: annotation.id, page_number: annotation.page_number, kind: annotation.kind, color: annotation.color,
    rects: annotation.rects, points: annotation.points, selected_text: annotation.selected_text, note: annotation.note,
  }
}

function annotationSignature(annotation: NewPdfAnnotation) {
  const rounded = (value: number) => Math.round(value * 10000) / 10000
  return JSON.stringify([
    annotation.page_number, annotation.kind, annotation.color, annotation.selected_text, annotation.note,
    annotation.rects.map(({ x, y, width, height }) => [x, y, width, height].map(rounded)),
    annotation.points.map(({ x, y }) => [rounded(x), rounded(y)]),
  ])
}

export function AnnotationSystem({ documentId, pageNumber, onNavigatePage, children }: AnnotationSystemProps) {
  const pageRef = useRef<HTMLDivElement>(null)
  const shellRef = useRef<HTMLDivElement>(null)
  const drawingRef = useRef<AnnotationPoint[]>([])
  const drawingPointerId = useRef<number | null>(null)
  const signaturesRef = useRef(new Set<string>())
  const [annotations, setAnnotations] = useState<LocalAnnotation[]>([])
  const [tool, setTool] = useState<Tool>('select')
  const [color, setColor] = useState<AnnotationColor>('yellow')
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [focusedId, setFocusedId] = useState('')
  const [drawing, setDrawing] = useState<AnnotationPoint[]>([])
  const [noteDraft, setNoteDraft] = useState<{ id: string; rects: AnnotationRect[]; quote: string } | null>(null)
  const [noteValue, setNoteValue] = useState('')
  const [editing, setEditing] = useState<LocalAnnotation | null>(null)
  const [editColor, setEditColor] = useState<AnnotationColor>('yellow')
  const [editNote, setEditNote] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<LocalAnnotation | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [actionError, setActionError] = useState('')
  const [savingIds, setSavingIds] = useState<string[]>([])

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true); setLoadError(''); setAnnotations([]); setFocusedId(''); signaturesRef.current.clear()
    fetchAnnotations(documentId, controller.signal)
      .then((items) => {
        if (controller.signal.aborted) return
        setAnnotations(items)
        signaturesRef.current = new Set(items.map((item) => annotationSignature({
          id: item.id, page_number: item.page_number, kind: item.kind, color: item.color,
          rects: item.rects, points: item.points, selected_text: item.selected_text, note: item.note,
        })))
      })
      .catch((error: unknown) => { if (!controller.signal.aborted) setLoadError(error instanceof Error ? error.message : 'Could not load PDF annotations.') })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [documentId])

  const pageAnnotations = useMemo(() => annotations.filter((item) => item.page_number === pageNumber), [annotations, pageNumber])

  useEffect(() => {
    if (!focusedId) return
    let attempts = 0
    let frame = 0
    const scrollToMark = () => {
      const target = shellRef.current?.querySelector<HTMLElement>(`[data-annotation-id="${CSS.escape(focusedId)}"]`)
      const stage = shellRef.current?.closest('.pdf-stage')
      const pageBounds = pageRef.current?.getBoundingClientRect()
      if (target && stage && pageBounds && pageBounds.width > 0 && pageBounds.height > 0) {
        const stageBounds = stage.getBoundingClientRect()
        const targetBounds = target.getBoundingClientRect()
        stage.scrollTo({ top: Math.max(0, stage.scrollTop + targetBounds.top - stageBounds.top - stage.clientHeight / 2), behavior: 'smooth' })
        return
      }
      if (attempts++ < 60) frame = requestAnimationFrame(scrollToMark)
    }
    frame = requestAnimationFrame(scrollToMark)
    return () => cancelAnimationFrame(frame)
  }, [focusedId, pageNumber, pageAnnotations])

  async function saveNew(payload: NewPdfAnnotation) {
    const signature = annotationSignature(payload)
    if (signaturesRef.current.has(signature)) {
      setActionError('That selection already has this annotation. Choose a different color or markup style to add another.')
      return
    }
    signaturesRef.current.add(signature)
    const now = new Date().toISOString()
    const temporary: LocalAnnotation = {
      ...payload, document_id: documentId, created_at: now, updated_at: now, saveState: 'saving',
    }
    setAnnotations((current) => current.some((item) => item.id === payload.id) ? current : [...current, temporary])
    setSavingIds((current) => current.includes(payload.id) ? current : [...current, payload.id])
    setActionError('')
    try {
      const saved = await createAnnotation(documentId, payload)
      setAnnotations((current) => current.map((item) => item.id === payload.id ? saved : item))
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not save this annotation.'
      setAnnotations((current) => current.map((item) => item.id === payload.id ? { ...item, saveState: 'failed', saveError: message } : item))
    } finally { setSavingIds((current) => current.filter((id) => id !== payload.id)) }
  }

  async function retrySave(annotation: LocalAnnotation) {
    if (savingIds.includes(annotation.id)) return
    setSavingIds((current) => [...current, annotation.id])
    setAnnotations((current) => current.map((item) => item.id === annotation.id ? { ...item, saveState: 'saving', saveError: undefined } : item))
    try {
      const saved = await createAnnotation(documentId, annotationPayload(annotation))
      setAnnotations((current) => current.map((item) => item.id === annotation.id ? saved : item))
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not save this annotation.'
      setAnnotations((current) => current.map((item) => item.id === annotation.id ? { ...item, saveState: 'failed', saveError: message } : item))
    } finally { setSavingIds((current) => current.filter((id) => id !== annotation.id)) }
  }

  function selectedRects(): { rects: AnnotationRect[]; quote: string } | null {
    const page = pageRef.current
    const selection = window.getSelection()
    if (!page || !selection || selection.isCollapsed || !selection.rangeCount) return null
    const range = selection.getRangeAt(0)
    if (!page.contains(range.commonAncestorContainer)) return null
    const bounds = page.getBoundingClientRect()
    if (!bounds.width || !bounds.height) return null
    const rects = Array.from(range.getClientRects()).map((rect) => {
      const x = Math.max(0, Math.min(1, (rect.left - bounds.left) / bounds.width))
      const y = Math.max(0, Math.min(1, (rect.top - bounds.top) / bounds.height))
      const right = Math.max(x, Math.min(1, (rect.right - bounds.left) / bounds.width))
      const bottom = Math.max(y, Math.min(1, (rect.bottom - bounds.top) / bounds.height))
      return { x, y, width: right - x, height: bottom - y }
    }).filter((rect) => rect.width > 0.0005 && rect.height > 0.0005)
    const quote = selection.toString().replace(/\s+/g, ' ').trim().slice(0, 1000)
    return quote && rects.length ? { rects: rects.slice(0, 120), quote } : null
  }

  function onSelectionEnd() {
    if (tool === 'select' || drawTools.some((item) => item.value === tool)) return
    const selection = selectedRects()
    if (!selection) return
    if (tool === 'note') {
      setNoteDraft({ id: crypto.randomUUID(), rects: selection.rects, quote: selection.quote })
      setNoteValue('')
      return
    }
    void saveNew({
      id: crypto.randomUUID(), page_number: pageNumber, kind: tool, color,
      rects: selection.rects, points: [], selected_text: selection.quote, note: null,
    })
    window.getSelection()?.removeAllRanges()
  }

  function saveNote() {
    if (!noteDraft || !noteValue.trim()) return
    void saveNew({
      id: noteDraft.id, page_number: pageNumber, kind: 'note', color,
      rects: noteDraft.rects, points: [], selected_text: noteDraft.quote, note: noteValue.trim(),
    })
    setNoteDraft(null); setNoteValue(''); window.getSelection()?.removeAllRanges()
  }

  function drawingPoint(event: ReactPointerEvent<SVGSVGElement>) {
    const bounds = pageRef.current?.getBoundingClientRect()
    return bounds ? normalizePoint(event.clientX, event.clientY, bounds) : null
  }

  function onDrawStart(event: ReactPointerEvent<SVGSVGElement>) {
    if (!drawTools.some((item) => item.value === tool)) return
    const point = drawingPoint(event)
    if (!point) return
    event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId)
    drawingPointerId.current = event.pointerId; drawingRef.current = [point]; setDrawing([point])
  }

  function onDrawMove(event: ReactPointerEvent<SVGSVGElement>) {
    if (drawingPointerId.current !== event.pointerId) return
    const point = drawingPoint(event)
    if (!point) return
    const points = drawingRef.current
    const previous = points[points.length - 1]
    if (tool !== 'freehand' || !previous || Math.hypot(previous.x - point.x, previous.y - point.y) > 0.0025) {
      drawingRef.current = [...points.slice(-498), point]
      setDrawing(drawingRef.current)
    }
  }

  function onDrawEnd(event: ReactPointerEvent<SVGSVGElement>) {
    if (drawingPointerId.current !== event.pointerId) return
    const point = drawingPoint(event)
    const points = point ? [...drawingRef.current, point] : drawingRef.current
    drawingPointerId.current = null; drawingRef.current = []; setDrawing([])
    if (points.length < 2) return
    void saveNew({ id: crypto.randomUUID(), page_number: pageNumber, kind: tool as DrawingTool, color, rects: [], points: points.slice(0, 500), selected_text: null, note: null })
  }

  async function saveEdit() {
    if (!editing) return
    try {
      setActionError('')
      const patch: { color?: AnnotationColor; note?: string | null } = { color: editColor }
      if (editing.kind === 'note') patch.note = editNote.trim()
      const updated = await updateAnnotation(documentId, editing.id, patch)
      signaturesRef.current.delete(annotationSignature(annotationPayload(editing)))
      signaturesRef.current.add(annotationSignature({
        id: updated.id, page_number: updated.page_number, kind: updated.kind, color: updated.color,
        rects: updated.rects, points: updated.points, selected_text: updated.selected_text, note: updated.note,
      }))
      setAnnotations((current) => current.map((item) => item.id === updated.id ? updated : item))
      setEditing(null)
    } catch (error) { setActionError(error instanceof Error ? error.message : 'Could not update this annotation.') }
  }

  async function confirmDelete() {
    if (!deleteTarget) return
    setDeleting(true); setActionError('')
    try {
      await deleteAnnotation(documentId, deleteTarget.id)
      signaturesRef.current.delete(annotationSignature(annotationPayload(deleteTarget)))
      setAnnotations((current) => current.filter((item) => item.id !== deleteTarget.id))
      if (focusedId === deleteTarget.id) setFocusedId('')
      setDeleteTarget(null)
    } catch (error) { setActionError(error instanceof Error ? error.message : 'Could not delete this annotation.') }
    finally { setDeleting(false) }
  }

  function focusAnnotation(annotation: LocalAnnotation) {
    setFocusedId(annotation.id)
    if (annotation.page_number !== pageNumber) onNavigatePage(annotation.page_number)
  }

  const toolbar = <div className="annotation-toolbar" aria-label="PDF annotation tools">
    <span className="annotation-toolbar-label">ANNOTATE</span>
    <div className="annotation-tool-group" role="toolbar" aria-label="Select annotation tool">
      {textTools.map(({ value, label, icon: Icon }) => <Button key={value} variant={tool === value ? 'soft' : 'ghost'} size="sm" aria-label={label} aria-pressed={tool === value} title={`${label}. Select text on the page to apply.`} onMouseDown={(event) => event.preventDefault()} onClick={() => setTool(value)}><Icon size={15} /></Button>)}
      <span className="annotation-tool-divider" />
      {drawTools.map(({ value, label, icon: Icon }) => <Button key={value} variant={tool === value ? 'soft' : 'ghost'} size="sm" aria-label={label} aria-pressed={tool === value} title={label} onMouseDown={(event) => event.preventDefault()} onClick={() => setTool(value)}><Icon size={15} /></Button>)}
      <Button variant={tool === 'select' ? 'soft' : 'ghost'} size="sm" aria-label="Text selection mode" aria-pressed={tool === 'select'} onMouseDown={(event) => event.preventDefault()} onClick={() => setTool('select')}><FileText size={15} /></Button>
    </div>
    <div className="annotation-colors" role="radiogroup" aria-label="Annotation color">
      {palette.map((item) => <button key={item.value} type="button" className={`annotation-color-swatch swatch-${item.value} ${color === item.value ? 'selected' : ''}`} role="radio" aria-checked={color === item.value} aria-label={`${item.label} annotation color`} title={`${item.label} color`} onMouseDown={(event) => event.preventDefault()} onClick={() => setColor(item.value)} />)}
    </div>
    <span className="annotation-save-status">{savingIds.length ? <><LoaderCircle size={12} className="spin" /> Saving</> : annotations.some((item) => item.saveState === 'failed') ? 'Save retry needed' : <><Check size={12} /> Autosaved</>}</span>
  </div>

  const sidebar = <div className="annotation-sidebar-content">
    <div className="annotation-sidebar-head"><div><span className="section-overline">YOUR MARKUP</span><h2>Annotations <span>{annotations.length}</span></h2></div><Button variant="ghost" size="icon" aria-label="Annotation help" title="Select text after choosing a markup tool. Drawing tools work directly on the page."><CircleHelp size={16} /></Button></div>
    {actionError && <div className="annotation-error" role="alert">{actionError}</div>}
    {loading ? <div className="annotation-state"><LoaderCircle size={16} className="spin" /> Loading annotations…</div>
      : loadError ? <div className="annotation-state annotation-state-error"><p>{loadError}</p><Button size="sm" variant="secondary" onClick={() => { setLoading(true); setLoadError(''); void fetchAnnotations(documentId).then((items) => { setAnnotations(items); signaturesRef.current = new Set(items.map((item) => annotationSignature(annotationPayload(item)))) }).catch((error: unknown) => setLoadError(error instanceof Error ? error.message : 'Could not load PDF annotations.')).finally(() => setLoading(false)) }}>Try again</Button></div>
        : annotations.length === 0 ? <div className="annotation-state annotation-empty"><div><Highlighter size={20} /></div><strong>Nothing marked yet</strong><p>Select text and choose a highlight, underline, or note tool. Draw directly on the page with the pen and shape tools.</p></div>
          : <div className="annotation-list">{annotations.map((item) => <article className={`annotation-list-item ${focusedId === item.id ? 'focused' : ''}`} key={item.id}>
            <button type="button" className="annotation-list-main" onClick={() => focusAnnotation(item)}>
              <span className={`annotation-kind-dot swatch-${item.color}`} />
              <span className="annotation-list-copy"><b>{item.note ? item.note : item.selected_text || `${item.kind[0].toUpperCase()}${item.kind.slice(1)} annotation`}</b><span>{item.kind} · page {item.page_number}</span>{item.saveError && <span className="annotation-row-error">{item.saveError}</span>}</span>
            </button>
            <div className="annotation-row-actions">
              {item.saveState === 'failed' ? <Button variant="ghost" size="icon" aria-label="Retry saving annotation" onClick={() => void retrySave(item)}><Save size={14} /></Button> : <Button variant="ghost" size="icon" aria-label={`Edit annotation on page ${item.page_number}`} onClick={() => { setEditing(item); setEditColor(item.color); setEditNote(item.note ?? '') }}><Pencil size={14} /></Button>}
              <Button variant="ghost" size="icon" aria-label={`Delete annotation on page ${item.page_number}`} onClick={() => setDeleteTarget(item)}><Trash2 size={14} /></Button>
            </div>
          </article>)}</div>}
    <div className="annotation-sidebar-foot"><span><Check size={12} /> Private to your account</span><span>{annotations.length} total</span></div>
  </div>

  const overlay = <svg
    className={`annotation-overlay ${drawTools.some((item) => item.value === tool) ? 'drawing-enabled' : ''}`}
    viewBox="0 0 1 1" preserveAspectRatio="none" aria-label="PDF annotations" role="img"
    onPointerDown={onDrawStart} onPointerMove={onDrawMove} onPointerUp={onDrawEnd} onPointerCancel={onDrawEnd}
  >
    {pageAnnotations.map((item) => <g key={item.id} data-annotation-id={item.id} className={`annotation-mark annotation-${item.kind} annotation-${item.color} ${focusedId === item.id ? 'annotation-focused' : ''}`}>
      {item.rects.map((rect, index) => item.kind === 'note'
        ? <g key={index}><rect x={rect.x} y={rect.y} width={rect.width} height={rect.height} className="annotation-note-anchor" /><circle cx={rect.x + rect.width} cy={rect.y} r="0.012" className="annotation-note-pin" /></g>
        : item.kind === 'underline'
          ? <line key={index} x1={rect.x} y1={rect.y + rect.height} x2={rect.x + rect.width} y2={rect.y + rect.height} className="annotation-region annotation-region-underline" />
          : item.kind === 'strikethrough'
            ? <line key={index} x1={rect.x} y1={rect.y + rect.height / 2} x2={rect.x + rect.width} y2={rect.y + rect.height / 2} className="annotation-region annotation-region-strikethrough" />
            : <rect key={index} x={rect.x} y={rect.y} width={rect.width} height={rect.height} className="annotation-region annotation-region-highlight" />)}
      {item.points.length > 1 && (item.kind === 'rectangle'
        ? <rect x={Math.min(item.points[0].x, item.points[1].x)} y={Math.min(item.points[0].y, item.points[1].y)} width={Math.abs(item.points[1].x - item.points[0].x)} height={Math.abs(item.points[1].y - item.points[0].y)} className="annotation-shape" />
        : <polyline points={item.points.map((point) => `${point.x},${point.y}`).join(' ')} className="annotation-shape" />)}
    </g>)}
    {drawing.length > 1 && <g className={`annotation-mark annotation-${color}`}>
      {tool === 'rectangle' && <rect x={Math.min(drawing[0].x, drawing[drawing.length - 1].x)} y={Math.min(drawing[0].y, drawing[drawing.length - 1].y)} width={Math.abs(drawing[drawing.length - 1].x - drawing[0].x)} height={Math.abs(drawing[drawing.length - 1].y - drawing[0].y)} className="annotation-shape annotation-drawing-preview" />}
      {tool === 'line' && <polyline points={`${drawing[0].x},${drawing[0].y} ${drawing[drawing.length - 1].x},${drawing[drawing.length - 1].y}`} className="annotation-shape annotation-drawing-preview" />}
      {tool === 'freehand' && <polyline points={drawing.map((point) => `${point.x},${point.y}`).join(' ')} className="annotation-shape annotation-drawing-preview" />}
    </g>}
  </svg>

  return <>{children({ toolbar, sidebar, overlay, pageRef, shellRef, onSelectionEnd })}
    <Dialog open={noteDraft !== null} onClose={() => setNoteDraft(null)} title="Add a note to selected text">
      {noteDraft && <div className="annotation-dialog-form"><blockquote>{noteDraft.quote}</blockquote><label htmlFor="annotation-note-text">Note</label><textarea id="annotation-note-text" className="annotation-note-input" rows={4} maxLength={4000} value={noteValue} onChange={(event) => setNoteValue(event.target.value)} placeholder="Add context or a comment…" autoFocus /><div className="annotation-dialog-actions"><Button variant="secondary" onClick={() => setNoteDraft(null)}>Cancel</Button><Button variant="primary" onClick={saveNote} disabled={!noteValue.trim()}><Save size={14} /> Save note</Button></div></div>}
    </Dialog>
    <Dialog open={editing !== null} onClose={() => { setEditing(null); setActionError('') }} title="Edit annotation">
      {editing && <div className="annotation-dialog-form">{editing.selected_text && <blockquote>{editing.selected_text}</blockquote>}{editing.kind === 'note' && <><label htmlFor="edit-annotation-note">Comment</label><textarea id="edit-annotation-note" className="annotation-note-input" rows={4} maxLength={4000} value={editNote} onChange={(event) => setEditNote(event.target.value)} /></>}<span className="annotation-dialog-label">Color</span><div className="annotation-colors annotation-edit-colors" role="radiogroup" aria-label="Annotation color">{palette.map((item) => <button key={item.value} type="button" className={`annotation-color-swatch swatch-${item.value} ${editColor === item.value ? 'selected' : ''}`} role="radio" aria-checked={editColor === item.value} aria-label={`${item.label} annotation color`} onClick={() => setEditColor(item.value)} />)}</div>{actionError && <p className="annotation-error" role="alert">{actionError}</p>}<div className="annotation-dialog-actions"><Button variant="secondary" onClick={() => setEditing(null)}>Cancel</Button><Button variant="primary" onClick={() => void saveEdit()} disabled={editing.kind === 'note' && !editNote.trim()}><Save size={14} /> Save changes</Button></div></div>}
    </Dialog>
    <Dialog open={deleteTarget !== null} onClose={() => { if (!deleting) setDeleteTarget(null) }} canClose={!deleting} title="Delete annotation?">
      <div className="annotation-dialog-form"><p>This removes the markup from the page and your saved annotations.</p>{actionError && <p className="annotation-error" role="alert">{actionError}</p>}<div className="annotation-dialog-actions"><Button variant="secondary" onClick={() => setDeleteTarget(null)} disabled={deleting}>Cancel</Button><Button variant="primary" className="annotation-delete-confirm" onClick={() => void confirmDelete()} disabled={deleting}>{deleting ? 'Deleting…' : <><Trash2 size={14} /> Delete annotation</>}</Button></div></div>
    </Dialog>
  </>
}
