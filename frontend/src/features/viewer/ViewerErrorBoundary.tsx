import { Component, type ErrorInfo, type ReactNode } from 'react'
import { FileText } from 'lucide-react'
import { Link } from 'react-router-dom'
import { Card } from '../../components/ui/Card'

type Props = { children: ReactNode }
type State = { hasError: boolean }

export class ViewerErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false }

  static getDerivedStateFromError(): State {
    return { hasError: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('PDF viewer failed to render.', error, info.componentStack)
  }

  render() {
    if (this.state.hasError) {
      return (
        <Card className="viewer-error-card" role="alert">
          <FileText size={24} />
          <h1>We couldn’t open the PDF viewer</h1>
          <p>The document is still available in your library. Return to your documents and try opening it again.</p>
          <Link to="/documents" className="button button-secondary button-md">Back to documents</Link>
        </Card>
      )
    }

    return this.props.children
  }
}
