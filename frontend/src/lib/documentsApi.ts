import type { ArtifactType, ChatTurn, DocumentChatResponse, DocumentList, DocumentStatus, ExtractedPage, GeneratedArtifact, GeneratedArtifactList, GeneratedNotes, GeneratedQuestions, GeneratedSummary, StoredDocument, StoredFolder } from '../types'

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? `${window.location.protocol}//${window.location.hostname}:8000/api/v1`
export const getDocumentFileUrl = (id: string) => `${API_BASE_URL}/documents/${encodeURIComponent(id)}/file`

async function readError(response: Response, method?: string): Promise<string> {
  if (response.status === 401) window.dispatchEvent(new Event('pagewise:unauthorized'))
  if (response.status === 405 && method) {
    return `The running backend does not support ${method} for this request. Restart it from the backend directory with: python -m uvicorn app.main:app --reload`
  }
  try {
    const payload = await response.json() as { error?: { message?: string }; detail?: string }
    return payload.error?.message ?? payload.detail ?? `Request failed (${response.status}).`
  } catch {
    return `Request failed (${response.status}).`
  }
}

async function postJson<T>(path: string, body: unknown): Promise<T> {
  let response: Response
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  } catch (error) {
    if (error instanceof TypeError) {
      throw new Error('Could not reach the PDF chat API. Check that the backend is running and that its allowed frontend origins include this page.')
    }
    throw error
  }
  if (!response.ok) throw new Error(await readError(response))
  return response.json() as Promise<T>
}

export type DocumentQuery = { q?: string; folder_id?: string; favorite?: boolean; recently_viewed?: boolean; category?: string; sort?: 'newest' | 'oldest' | 'name' | 'recent'; limit?: number; offset?: number }
export async function fetchDocuments(signal?: AbortSignal, query: DocumentQuery = {}): Promise<DocumentList> {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== '') params.set(key, String(value))
  const response = await fetch(`${API_BASE_URL}/documents?${params}`, { signal, credentials: 'include' })
  if (!response.ok) throw new Error(await readError(response))
  return response.json() as Promise<DocumentList>
}

async function checkedJson<T>(response: Response, method?: string): Promise<T> {
  if (!response.ok) throw new Error(await readError(response, method))
  if (response.status === 204) return undefined as T
  return response.json() as Promise<T>
}
export type DocumentMetadata = { folder_id?: string | null; tags?: string[]; category?: string | null; is_favorite?: boolean }
export async function updateDocumentMetadata(id: string, patch: DocumentMetadata): Promise<StoredDocument> {
  const response = await fetch(`${API_BASE_URL}/documents/${encodeURIComponent(id)}/metadata`, { method: 'PATCH', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) })
  return checkedJson<StoredDocument>(response, 'PATCH')
}
export async function bulkUpdateDocuments(documentIds: string[], patch: Omit<DocumentMetadata, 'is_favorite'>): Promise<void> {
  const response = await fetch(`${API_BASE_URL}/documents/bulk-metadata`, { method: 'PATCH', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ document_ids: documentIds, ...patch }) })
  await checkedJson<void>(response, 'PATCH')
}
export async function markDocumentViewed(id: string): Promise<void> {
  const response = await fetch(`${API_BASE_URL}/documents/${encodeURIComponent(id)}/viewed`, { method: 'POST', credentials: 'include' })
  await checkedJson<void>(response, 'POST')
}
export async function fetchFolders(signal?: AbortSignal): Promise<StoredFolder[]> {
  const response = await fetch(`${API_BASE_URL}/folders`, { signal, credentials: 'include' })
  return checkedJson<StoredFolder[]>(response)
}
export async function createFolder(name: string, parentId?: string | null): Promise<StoredFolder> {
  const response = await fetch(`${API_BASE_URL}/folders`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, parent_id: parentId ?? null }) })
  return checkedJson<StoredFolder>(response, 'POST')
}
export async function renameFolder(id: string, name: string): Promise<StoredFolder> {
  const response = await fetch(`${API_BASE_URL}/folders/${encodeURIComponent(id)}`, { method: 'PATCH', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) })
  return checkedJson<StoredFolder>(response, 'PATCH')
}
export async function deleteFolder(id: string): Promise<void> {
  const response = await fetch(`${API_BASE_URL}/folders/${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'include' })
  await checkedJson<void>(response, 'DELETE')
}

export async function fetchDocument(id: string, signal?: AbortSignal): Promise<StoredDocument> {
  const response = await fetch(`${API_BASE_URL}/documents/${encodeURIComponent(id)}`, { signal, credentials: 'include' })
  if (!response.ok) throw new Error(await readError(response))
  return response.json() as Promise<StoredDocument>
}

export async function fetchDocumentStatus(id: string, signal?: AbortSignal): Promise<DocumentStatus> {
  const response = await fetch(`${API_BASE_URL}/documents/${encodeURIComponent(id)}/status`, { signal, credentials: 'include' })
  if (!response.ok) throw new Error(await readError(response))
  return response.json() as Promise<DocumentStatus>
}

export async function fetchPageText(id: string, pageNumber: number, signal?: AbortSignal): Promise<ExtractedPage> {
  const response = await fetch(`${API_BASE_URL}/documents/${encodeURIComponent(id)}/pages/${pageNumber}`, { signal, credentials: 'include' })
  if (!response.ok) throw new Error(await readError(response))
  return response.json() as Promise<ExtractedPage>
}

export type DocumentChatOptions = { mode?: 'answer' | 'compare' | 'explain' | 'summarize'; page_start?: number; page_end?: number; selected_text?: string }
export async function askDocumentQuestion(id: string, question: string, history: ChatTurn[], conversationId?: string, options: DocumentChatOptions = {}): Promise<DocumentChatResponse> {
  return postJson(`/documents/${encodeURIComponent(id)}/chat`, { question, history, conversation_id: conversationId, ...options })
}

export type StoredConversation = { id: string; document_id: string; title: string; preview: string; message_count: number; created_at: string; updated_at: string; archived_at: string | null }
export type StoredConversationDetail = StoredConversation & { messages: (ChatTurn & { sources?: { page_number: number; excerpt: string; section_title?: string | null }[]; created_at: string })[] }
export async function fetchConversations(id: string, signal?: AbortSignal): Promise<StoredConversation[]> {
  const response = await fetch(`${API_BASE_URL}/documents/${encodeURIComponent(id)}/conversations`, { signal, credentials: 'include' })
  if (!response.ok) throw new Error(await readError(response))
  return response.json() as Promise<StoredConversation[]>
}
export async function fetchConversation(id: string, conversationId: string, signal?: AbortSignal): Promise<StoredConversationDetail> {
  const response = await fetch(`${API_BASE_URL}/documents/${encodeURIComponent(id)}/conversations/${encodeURIComponent(conversationId)}`, { signal, credentials: 'include' })
  if (!response.ok) throw new Error(await readError(response))
  return response.json() as Promise<StoredConversationDetail>
}
export async function updateConversation(id: string, conversationId: string, patch: { title?: string; archived?: boolean }): Promise<StoredConversation> {
  const response = await fetch(`${API_BASE_URL}/documents/${encodeURIComponent(id)}/conversations/${encodeURIComponent(conversationId)}`, {
    method: 'PATCH', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
  })
  if (!response.ok) throw new Error(await readError(response, 'PATCH'))
  return response.json() as Promise<StoredConversation>
}
export async function deleteConversation(id: string, conversationId: string): Promise<void> {
  const response = await fetch(`${API_BASE_URL}/documents/${encodeURIComponent(id)}/conversations/${encodeURIComponent(conversationId)}`, { method: 'DELETE', credentials: 'include' })
  if (!response.ok) throw new Error(await readError(response, 'DELETE'))
}
export async function clearConversations(id: string): Promise<void> {
  const response = await fetch(`${API_BASE_URL}/documents/${encodeURIComponent(id)}/conversations`, { method: 'DELETE', credentials: 'include' })
  if (!response.ok) throw new Error(await readError(response, 'DELETE'))
}

export type AnnotationKind = 'highlight' | 'underline' | 'strikethrough' | 'note' | 'freehand' | 'rectangle' | 'line'
export type AnnotationColor = 'yellow' | 'green' | 'blue' | 'pink' | 'violet'
export type AnnotationRect = { x: number; y: number; width: number; height: number }
export type AnnotationPoint = { x: number; y: number }
export type PdfAnnotation = {
  id: string
  document_id: string
  page_number: number
  kind: AnnotationKind
  color: AnnotationColor
  rects: AnnotationRect[]
  points: AnnotationPoint[]
  selected_text: string | null
  note: string | null
  created_at: string
  updated_at: string
}
export type NewPdfAnnotation = Omit<PdfAnnotation, 'document_id' | 'created_at' | 'updated_at'>

export async function fetchAnnotations(id: string, signal?: AbortSignal): Promise<PdfAnnotation[]> {
  const response = await fetch(`${API_BASE_URL}/documents/${encodeURIComponent(id)}/annotations`, { signal, credentials: 'include' })
  if (!response.ok) throw new Error(await readError(response))
  return response.json() as Promise<PdfAnnotation[]>
}
export async function createAnnotation(id: string, annotation: NewPdfAnnotation): Promise<PdfAnnotation> {
  const response = await fetch(`${API_BASE_URL}/documents/${encodeURIComponent(id)}/annotations`, {
    method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(annotation),
  })
  if (!response.ok) throw new Error(await readError(response))
  return response.json() as Promise<PdfAnnotation>
}
export async function updateAnnotation(id: string, annotationId: string, patch: { color?: AnnotationColor; note?: string | null }): Promise<PdfAnnotation> {
  const response = await fetch(`${API_BASE_URL}/documents/${encodeURIComponent(id)}/annotations/${encodeURIComponent(annotationId)}`, {
    method: 'PATCH', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
  })
  if (!response.ok) throw new Error(await readError(response))
  return response.json() as Promise<PdfAnnotation>
}
export async function deleteAnnotation(id: string, annotationId: string): Promise<void> {
  const response = await fetch(`${API_BASE_URL}/documents/${encodeURIComponent(id)}/annotations/${encodeURIComponent(annotationId)}`, { method: 'DELETE', credentials: 'include' })
  if (!response.ok) throw new Error(await readError(response))
}

export async function fetchGeneratedArtifacts<T>(id: string, type: ArtifactType, signal?: AbortSignal): Promise<GeneratedArtifactList<T>> {
  const response = await fetch(`${API_BASE_URL}/documents/${encodeURIComponent(id)}/artifacts?type=${type}&limit=50`, { signal, credentials: 'include' })
  if (!response.ok) throw new Error(await readError(response))
  return response.json() as Promise<GeneratedArtifactList<T>>
}

export async function generateSummary(id: string, config: { summary_type: 'short' | 'detailed' | 'sections'; length: 'concise' | 'balanced' | 'comprehensive' }): Promise<GeneratedArtifact<GeneratedSummary>> {
  return postJson(`/documents/${encodeURIComponent(id)}/summaries`, config)
}

export async function generateNotes(id: string, config: { style: 'study' | 'exam'; length: 'concise' | 'balanced' | 'comprehensive' }): Promise<GeneratedArtifact<GeneratedNotes>> {
  return postJson(`/documents/${encodeURIComponent(id)}/notes`, config)
}

export async function generateQuestions(id: string, config: { count: number; difficulty: 'easy' | 'medium' | 'hard'; question_types: ('multiple_choice' | 'short_answer' | 'long_answer')[] }): Promise<GeneratedArtifact<GeneratedQuestions>> {
  return postJson(`/documents/${encodeURIComponent(id)}/questions`, config)
}

export async function uploadDocument(file: File, onProgress: (percent: number) => void): Promise<StoredDocument> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    request.open('POST', `${API_BASE_URL}/documents`)
    request.withCredentials = true
    request.responseType = 'json'
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100))
    }
    request.onerror = () => reject(new Error('Could not reach the document service. Check that the backend is running.'))
    request.onabort = () => reject(new Error('Upload was cancelled.'))
    request.onload = () => {
      if (request.status >= 200 && request.status < 300) {
        resolve(request.response as StoredDocument)
        return
      }
      if (request.status === 401) window.dispatchEvent(new Event('pagewise:unauthorized'))
      const payload = request.response as { error?: { message?: string }; detail?: string } | null
      reject(new Error(payload?.error?.message ?? payload?.detail ?? `Upload failed (${request.status}).`))
    }
    const body = new FormData()
    body.append('file', file, file.name)
    request.send(body)
  })
}

export async function deleteDocument(id: string): Promise<void> {
  const response = await fetch(`${API_BASE_URL}/documents/${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'include' })
  if (!response.ok) throw new Error(await readError(response))
}
