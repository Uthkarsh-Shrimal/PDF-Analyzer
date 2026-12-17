import type { LucideIcon } from 'lucide-react'

export type NavItem = {
  label: string
  to: string
  icon: LucideIcon
}

export type StoredDocument = {
  id: string
  original_filename: string
  file_size_bytes: number
  page_count: number
  sha256: string
  status: 'uploaded' | 'queued' | 'processing' | 'ready' | 'failed' | 'deleting'
  processing_progress: number
  processing_stage: 'extracting' | 'ocr' | 'complete' | 'failed'
  pages_with_text: number
  ocr_status: 'pending' | 'processing' | 'complete' | 'partial' | 'not_needed' | 'failed'
  ocr_pages_total: number
  ocr_pages_processed: number
  ocr_pages_failed: number
  processing_error: string | null
  created_at: string
  folder_id: string | null
  tags: string[]
  category: string | null
  is_favorite: boolean
  last_viewed_at: string | null
}

export type DocumentStatus = {
  id: string
  status: StoredDocument['status']
  stage: 'stored' | 'queued' | 'extracting' | 'ocr' | 'ready' | 'failed' | 'deleting'
  completed_pages: number
  total_pages: number
  pages_with_text: number
  ocr_status: StoredDocument['ocr_status']
  ocr_pages_total: number
  ocr_pages_processed: number
  ocr_pages_failed: number
  message: string
  error: string | null
}

export type ExtractedPage = {
  document_id: string
  page_number: number
  text: string
  text_source: 'native' | 'ocr' | 'none'
  has_text: boolean
  ocr_attempted: boolean
  ocr_error: string | null
}

export type DocumentList = {
  items: StoredDocument[]
  total: number
  limit: number
  offset: number
}

export type StoredFolder = { id: string; name: string; parent_id: string | null; created_at: string; updated_at: string }

export type ChatTurn = { role: 'user' | 'assistant'; content: string }

export type ChatSource = { page_number: number; excerpt: string; section_title?: string | null }

export type DocumentChatResponse = { answer: string; sources: ChatSource[]; conversation_id: string }
export type CitationText = { text: string; pages: number[] }
export type GeneratedSummary = {
  overview: CitationText
  section_summaries: { title: string; summary: CitationText }[]
  important_points: CitationText[]
  keywords: string[]
  key_takeaways: CitationText[]
  unavailable: string
}
export type GeneratedNotes = {
  topics: {
    title: string
    overview: CitationText
    definitions: { term: string; definition: string; pages: number[] }[]
    key_concepts: CitationText[]
    advantages: CitationText[]
    disadvantages: CitationText[]
    examples: CitationText[]
    exam_explanation: CitationText
  }[]
  unavailable: string
}
export type GeneratedQuestions = {
  multiple_choice: { question: string; options: string[]; correct_option: number; explanation: string; pages: number[] }[]
  short_answer: { question: string; answer: string; pages: number[] }[]
  long_answer: { question: string; answer_outline: string; pages: number[] }[]
  unavailable: string
}
export type ArtifactType = 'summary' | 'notes' | 'questions'
export type GeneratedArtifact<T = GeneratedSummary | GeneratedNotes | GeneratedQuestions> = {
  id: string
  document_id: string
  type: ArtifactType
  config: Record<string, unknown>
  result: T
  created_at: string
  cached: boolean
}
export type GeneratedArtifactList<T = GeneratedSummary | GeneratedNotes | GeneratedQuestions> = {
  items: GeneratedArtifact<T>[]
  total: number
  limit: number
  offset: number
}
