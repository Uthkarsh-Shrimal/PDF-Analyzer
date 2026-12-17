import { useState, type FormEvent } from 'react'
import { ArrowRight, AtSign, BookOpen, BookOpenCheck, Check, Eye, EyeOff, LoaderCircle, LockKeyhole, Sparkles, UserRound } from 'lucide-react'
import { Link, Navigate, useNavigate } from 'react-router-dom'
import { Button } from '../../components/ui/Button'
import { Input } from '../../components/ui/Input'
import { useAuth } from './AuthContext'

export function AuthPage({ mode }: { mode: 'login' | 'register' }) {
  const { user, loading, login, register } = useAuth()
  const navigate = useNavigate()
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const isRegister = mode === 'register'

  if (!loading && user) return <Navigate to="/" replace />

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    setSubmitting(true)
    try {
      if (isRegister) await register(name, email, password)
      else await login(email, password)
      navigate('/', { replace: true })
    } catch (authError) {
      setError(authError instanceof Error ? authError.message : 'Authentication failed. Please try again.')
    } finally {
      setSubmitting(false)
    }
  }

  return <main className="auth-page">
    <div className="auth-shell">
      <aside className="auth-story">
        <Link to="/login" className="auth-brand" aria-label="Pagewise home">
          <span className="brand-mark"><span /><span /><span /></span><span className="brand-name">pagewise</span>
        </Link>
        <div className="auth-story-content">
          <span className="auth-story-kicker"><Sparkles size={14} /> YOUR READING SPACE</span>
          <h1>Make room for<br />better thinking.</h1>
          <p>Turn long documents into clear ideas, useful notes, and answers you can trace back to the page.</p>
          <div className="auth-story-preview" aria-hidden="true">
            <div className="auth-preview-top"><span><BookOpenCheck size={16} /> Reading notes</span><i>READY</i></div>
            <div className="auth-preview-lines"><b /><b /><b /><b /></div>
            <div className="auth-preview-insight"><span><Sparkles size={14} /></span><div><strong>Key idea found</strong><small>Grounded in your document · p. 12</small></div><Check size={15} /></div>
          </div>
        </div>
        <div className="auth-story-foot"><span>Private by design</span><span className="auth-foot-dot" /><span>Built for focused reading</span></div>
      </aside>

      <section className="auth-form-panel" aria-labelledby="auth-heading">
        <div className="auth-mobile-brand"><span className="brand-mark"><span /><span /><span /></span><span className="brand-name">pagewise</span></div>
        <div className="auth-form-heading">
          <div className="auth-icon"><BookOpen size={20} /></div>
          <span className="auth-form-kicker">{isRegister ? 'GET STARTED' : 'WELCOME BACK'}</span>
          <h2 id="auth-heading">{isRegister ? 'Create your account' : 'Sign in to Pagewise'}</h2>
          <p>{isRegister ? 'Your documents and study work, all in one place.' : 'Pick up where you left off in your reading space.'}</p>
        </div>

        <form className="auth-form" onSubmit={(event) => void submit(event)} aria-busy={submitting}>
          {isRegister && <label className="auth-field">
            <span className="auth-label">Your name</span>
            <span className="auth-input-wrap"><UserRound size={17} aria-hidden="true" /><Input className="auth-control" autoComplete="name" placeholder="Jordan Lee" value={name} onChange={(event) => setName(event.target.value)} required maxLength={80} /></span>
          </label>}
          <label className="auth-field">
            <span className="auth-label">Email address</span>
            <span className="auth-input-wrap"><AtSign size={17} aria-hidden="true" /><Input className="auth-control" type="email" autoComplete="email" placeholder="you@example.com" value={email} onChange={(event) => setEmail(event.target.value)} required maxLength={254} /></span>
          </label>
          <label className="auth-field">
            <span className="auth-label">Password</span>
            <span className="auth-input-wrap"><LockKeyhole size={17} aria-hidden="true" /><Input className="auth-control" type={showPassword ? 'text' : 'password'} autoComplete={isRegister ? 'new-password' : 'current-password'} placeholder={isRegister ? 'At least 12 characters' : 'Enter your password'} value={password} onChange={(event) => setPassword(event.target.value)} required minLength={isRegister ? 12 : 1} maxLength={128} aria-describedby={isRegister ? 'password-hint' : undefined} /><button className="auth-password-toggle" type="button" aria-label={showPassword ? 'Hide password' : 'Show password'} aria-pressed={showPassword} onClick={() => setShowPassword((visible) => !visible)}>{showPassword ? <EyeOff size={17} /> : <Eye size={17} />}</button></span>
            {isRegister && <small className="auth-hint" id="password-hint">Use at least 12 characters.</small>}
          </label>
          {error && <div className="auth-error" role="alert"><span className="auth-error-mark">!</span>{error}</div>}
          <Button variant="primary" className="auth-submit" type="submit" disabled={submitting || loading} aria-busy={submitting}>
            {submitting ? <><LoaderCircle size={17} className="spin" /><span>{isRegister ? 'Creating your account…' : 'Signing you in…'}</span></> : <><span>{isRegister ? 'Create account' : 'Sign in'}</span><ArrowRight size={17} /></>}
          </Button>
        </form>

        <div className="auth-switch">{isRegister ? 'Already have an account?' : 'New to Pagewise?'} <Link to={isRegister ? '/login' : '/register'}>{isRegister ? 'Sign in' : 'Create an account'}</Link></div>
        <p className="auth-privacy"><LockKeyhole size={13} /> Your documents stay private to your account.</p>
      </section>
    </div>
  </main>
}
