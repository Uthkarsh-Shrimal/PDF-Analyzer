import { BookOpen, FileText, FlaskConical } from 'lucide-react'
import type { NavItem } from '../types'

export const navigation: NavItem[] = [
  { label: 'Overview', to: '/', icon: BookOpen },
  { label: 'My documents', to: '/documents', icon: FileText },
  { label: 'AI chat', to: '/chat', icon: FlaskConical },
]

export const libraryNavigation: NavItem[] = [
  { label: 'Summaries', to: '/summaries', icon: FileText },
  { label: 'Smart notes', to: '/notes', icon: BookOpen },
  { label: 'Questions', to: '/questions', icon: FlaskConical },
]

