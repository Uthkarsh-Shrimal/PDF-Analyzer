import { useEffect, useMemo, useRef, useState } from 'react'
import { Document, Page, pdfjs } from 'react-pdf'
import 'react-pdf/dist/Page/TextLayer.css'
import { ArrowLeft, Check, ChevronLeft, ChevronRight, ExternalLink, FileText, LoaderCircle, Minus, Plus, RefreshCw, Sparkles } from 'lucide-react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { Button } from '../../components/ui/Button'
import { Card } from '../../components/ui/Card'
import { fetchDocument, fetchPageText, getDocumentFileUrl, markDocumentViewed } from '../../lib/documentsApi'
import type { ExtractedPage, StoredDocument } from '../../types'
import { AnnotationSystem } from './AnnotationSystem'

pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString()

export function DocumentViewerPage() {
  const { documentId = '' } = useParams()
  const [searchParams, setSearchParams] = useSearchParams()
  const requestedPage = Math.max(1, Number(searchParams.get('page')) || 1)
  const [document, setDocument] = useState<StoredDocument | null>(null)
  const [loadError, setLoadError] = useState('')
  const [pageNumber, setPageNumber] = useState(requestedPage)
  const pageNumberRef = useRef(requestedPage)
  const pageTextRequestRef = useRef(0)
  const [pdfPageCount, setPdfPageCount] = useState(0)
  const [pageText, setPageText] = useState<ExtractedPage | null>(null)
  const [textLoading, setTextLoading] = useState(false)
  const [viewerError, setViewerError] = useState('')
  const [pageWidth, setPageWidth] = useState(0)
  const [zoom, setZoom] = useState(1)
  const stageRef = useRef<HTMLDivElement>(null)
  const pdfFile = useMemo(() => document ? { url: getDocumentFileUrl(document.id), withCredentials: true } : null, [document?.id])

  useEffect(() => {
    const controller = new AbortController()
    let timer = 0

    async function refreshDocument() {
      try {
        const current = await fetchDocument(documentId, controller.signal)
        setDocument(current)
        setLoadError('')
        if (current.status === 'queued' || current.status === 'processing') {
          timer = window.setTimeout(() => void refreshDocument(), 900)
        }
      } catch (error) {
        if (!controller.signal.aborted) setLoadError(error instanceof Error ? error.message : 'Could not open this document.')
      }
    }

    void refreshDocument()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [documentId])

  useEffect(() => { void markDocumentViewed(documentId).catch(() => undefined) }, [documentId])

  useEffect(() => {
    pageNumberRef.current = requestedPage
    setPageNumber(requestedPage)
    setPdfPageCount(0)
  }, [documentId, requestedPage])

  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    if (typeof ResizeObserver === 'undefined') {
      setPageWidth(Math.max(0, stage.clientWidth - 40))
      return
    }
    const observer = new ResizeObserver(([entry]) => setPageWidth(Math.max(0, Math.floor(entry.contentRect.width - 40))))
    observer.observe(stage)
    return () => observer.disconnect()
  }, [document])

  useEffect(() => {
    if (!document || document.status !== 'ready') {
      setPageText(null)
      return
    }
    const controller = new AbortController()
    const requestId = ++pageTextRequestRef.current
    setTextLoading(true)
    setPageText(null)
    fetchPageText(document.id, pageNumber, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted && requestId === pageTextRequestRef.current && result.page_number === pageNumber) {
          setPageText(result)
        }
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setViewerError(error instanceof Error ? error.message : 'Could not load extracted page text.')
      })
      .finally(() => {
        if (!controller.signal.aborted && requestId === pageTextRequestRef.current) setTextLoading(false)
      })
    return () => controller.abort()
  }, [document?.id, document?.status, pageNumber])

  function movePage(nextPage: number | ((current: number) => number)) {
    const pageCount = pdfPageCount || document?.page_count || 1
    const target = typeof nextPage === 'function' ? nextPage(pageNumberRef.current) : nextPage
    const clampedPage = Math.min(pageCount, Math.max(1, target))
    pageNumberRef.current = clampedPage
    setPageNumber(clampedPage)
    setSearchParams((current) => {
      const next = new URLSearchParams(current)
      next.set('page', String(clampedPage))
      return next
    }, { replace: true })
    setViewerError('')
  }

  const totalPages = pdfPageCount || document?.page_count || 0
  const fileUrl = document ? getDocumentFileUrl(document.id) : ''
  const pageSourceLabel = pageText?.ocr_error
    ? 'OCR issue'
    : pageText?.text_source === 'ocr'
      ? 'OCR extracted'
      : pageText?.text_source === 'native'
        ? 'Native text'
        : pageText?.text_source === 'none'
          ? 'No text found'
          : document?.status === 'processing' ? 'Processing' : 'Text unavailable'

  if (loadError) return <div className="page-enter"><div className="viewer-back-row"><Link to="/documents"><ArrowLeft size={15} /> My documents</Link></div><Card className="viewer-error-card"><FileText size={24} /><h1>We couldn’t open this document</h1><p>{loadError}</p><Link to="/documents" className="button button-secondary button-md">Back to documents</Link></Card></div>
  if (!document) return <div className="documents-loading viewer-page-loading"><LoaderCircle size={18} className="spin" /> Opening your document…</div>

  return <AnnotationSystem key={document.id} documentId={document.id} pageNumber={pageNumber} onNavigatePage={movePage}>{({ toolbar, sidebar, overlay, pageRef, shellRef, onSelectionEnd }) => <div className="page-enter document-viewer-page">
    <div className="viewer-titlebar"><Link to="/documents" className="viewer-back-link"><ArrowLeft size={15} /> <span>My documents</span></Link><span className="viewer-title-divider" /><div className="viewer-document-name"><FileText size={16} /><strong title={document.original_filename}>{document.original_filename}</strong></div><StatusLabel document={document} /><a className="viewer-open-original" href={fileUrl} target="_blank" rel="noreferrer" aria-label="Open original PDF in a new tab"><ExternalLink size={15} /></a></div>
    <div className="viewer-columns">
      <Card className="pdf-viewer-card">
        <div className="pdf-toolbar"><span className="viewer-toolbar-title">PDF VIEWER</span><div className="pdf-zoom-controls"><Button variant="ghost" size="icon" aria-label="Zoom out" disabled={zoom <= 0.75} onClick={() => setZoom((current) => Math.max(0.75, Math.round((current - 0.25) * 100) / 100))}><Minus size={15} /></Button><button type="button" className="pdf-zoom-reset" aria-label="Reset zoom to fit width" onClick={() => setZoom(1)}>{zoom === 1 ? 'Fit' : `${Math.round(zoom * 100)}%`}</button><Button variant="ghost" size="icon" aria-label="Zoom in" disabled={zoom >= 2} onClick={() => setZoom((current) => Math.min(2, Math.round((current + 0.25) * 100) / 100))}><Plus size={15} /></Button></div><div className="page-controls"><Button variant="ghost" size="icon" aria-label="Previous page" disabled={pageNumber <= 1} onClick={() => movePage((current) => current - 1)}><ChevronLeft size={18} /></Button><label className="page-number-input"><input aria-label="Current page" type="number" min={1} max={totalPages || 1} value={pageNumber} onChange={(event) => movePage(Number(event.target.value) || 1)} /><span>of {totalPages || '—'}</span></label><Button variant="ghost" size="icon" aria-label="Next page" disabled={pageNumber >= totalPages} onClick={() => movePage((current) => current + 1)}><ChevronRight size={18} /></Button></div><a className="pdf-download-link" href={fileUrl} target="_blank" rel="noreferrer"><ExternalLink size={14} /> Open PDF</a></div>
        {toolbar}
        <div className="pdf-stage" ref={stageRef}>
          <Document
            file={pdfFile as ({ url: string } & { withCredentials: boolean }) | null}
            onLoadSuccess={({ numPages }) => {
              setPdfPageCount(numPages)
              const currentPage = pageNumberRef.current
              if (currentPage > numPages) movePage(numPages)
              setViewerError('')
            }}
            onLoadError={(error) => setViewerError(error.message || 'The PDF could not be rendered.')}
            loading={<div className="pdf-state"><LoaderCircle size={20} className="spin" /><span>Loading PDF pages…</span></div>}
            error={<div className="pdf-state"><FileText size={21} /><span>The PDF could not be rendered.</span></div>}
          >
            <div className="annotation-page-shell" ref={shellRef} onMouseUp={onSelectionEnd}>
              <Page inputRef={pageRef} key={`${document.id}:${pageNumber}`} pageNumber={pageNumber} width={pageWidth || undefined} scale={zoom} renderAnnotationLayer={false} renderTextLayer loading={<div className="pdf-state"><LoaderCircle size={18} className="spin" /><span>Rendering page {pageNumber}…</span></div>} />
              {overlay}
            </div>
          </Document>
        </div>
      </Card>
      <Card className="page-text-card">
        {sidebar}
        <div className="document-text-panel">
        <div className="page-text-head"><div><div className="section-overline">DOCUMENT TEXT</div><h2>Page {pageNumber}</h2></div><span className={`text-source-pill ${pageText?.ocr_error ? 'source-error' : pageText?.text_source === 'ocr' ? 'source-ocr' : pageText?.text_source === 'none' ? 'source-none' : ''}`}><Check size={12} /> {pageSourceLabel}</span></div>
        {document.status === 'queued' || document.status === 'processing' ? <div className="text-processing"><LoaderCircle size={18} className="spin" /><strong>{document.status === 'queued' ? 'Waiting for extraction' : document.processing_stage === 'ocr' ? 'Recognizing scanned text' : 'Reading your PDF'}</strong><span>{document.processing_progress} of {document.page_count} pages processed</span>{document.ocr_status === 'processing' && <span>OCR pages processed: {document.ocr_pages_processed} of {document.ocr_pages_total}</span>}<div className="progress-track"><span style={{ width: `${Math.min(100, (document.processing_progress / document.page_count) * 100)}%` }} /></div></div>
          : document.status === 'failed' ? <div className="text-unavailable"><FileText size={19} /><strong>Text extraction stopped</strong><span>{document.processing_error || 'Try uploading the PDF again.'}</span></div>
            : document.status === 'uploaded' ? <div className="text-unavailable"><LoaderCircle size={18} className="spin" /><span>Text extraction has not started.</span></div>
              : textLoading ? <div className="text-loading"><LoaderCircle size={17} className="spin" /> Loading page text…</div>
                : pageText?.has_text ? <article className="extracted-page-text">{pageText.text}</article>
                  : pageText?.ocr_error ? <div className="text-unavailable" role="status"><Sparkles size={18} /><strong>OCR could not read this page</strong><span>{pageText.ocr_error}</span></div>
                    : pageText ? <div className="text-unavailable"><Sparkles size={18} /><strong>No readable text found</strong><span>This page may be blank or the scan quality may be too low for recognition.</span></div>
                    : <div className="text-loading">Choose a page to view its extracted text.</div>}
        {document.status === 'ready' && pageText?.has_text && <div className="text-panel-footer"><span>{pageText.text.length.toLocaleString()} characters</span><span>Page {pageText.page_number} of {totalPages}</span></div>}
        </div>
      </Card>
    </div>
    {viewerError && <div className="viewer-toast" role="alert"><span>{viewerError}</span><Button variant="ghost" size="icon" aria-label="Dismiss error" onClick={() => setViewerError('')}><RefreshCw size={15} /></Button></div>}
  </div>}</AnnotationSystem>
}

function StatusLabel({ document }: { document: StoredDocument }) {
  const label = document.status === 'ready' ? 'Text ready' : document.status === 'processing' ? 'Extracting text' : document.status === 'queued' ? 'Queued' : document.status === 'failed' ? 'Extraction failed' : document.status === 'deleting' ? 'Deleting' : 'Stored'
  return <span className={`viewer-status status-${document.status}`}><i />{label}</span>
}
