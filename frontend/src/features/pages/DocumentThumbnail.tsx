import { useEffect, useMemo, useRef, useState } from 'react'
import { Document, Page, pdfjs } from 'react-pdf'
import { FileText } from 'lucide-react'
import { getDocumentFileUrl } from '../../lib/documentsApi'

pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString()

export default function DocumentThumbnail({ documentId }: { documentId: string }) {
  const previewRef = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)
  const [failed, setFailed] = useState(false)
  const file = useMemo(() => ({ url: getDocumentFileUrl(documentId), withCredentials: true }), [documentId])

  useEffect(() => {
    const node = previewRef.current
    if (!node || typeof IntersectionObserver === 'undefined') { setVisible(true); return }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) { setVisible(true); observer.disconnect() }
    }, { rootMargin: '160px' })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  return <div ref={previewRef} className={`document-thumbnail ${failed ? 'thumbnail-failed' : ''}`} aria-hidden="true">
    {visible && !failed ? <Document file={file} onLoadError={() => setFailed(true)} loading={<span className="thumbnail-skeleton" />}><Page pageNumber={1} width={174} renderTextLayer={false} renderAnnotationLayer={false} onLoadError={() => setFailed(true)} /></Document> : <div className="thumbnail-placeholder"><FileText size={27} /><span>PDF</span></div>}
  </div>
}
