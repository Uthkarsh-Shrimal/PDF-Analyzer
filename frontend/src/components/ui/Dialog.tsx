import { X } from 'lucide-react'
import { createPortal } from 'react-dom'
import { useCallback, useEffect, useRef, type ReactNode } from 'react'
import { Button } from './Button'

type DialogProps = { open: boolean; onClose: () => void; title: string; children: ReactNode; canClose?: boolean }

let activeDialog: { element: HTMLDialogElement; close: () => void } | null = null

export function Dialog({ open, onClose, title, children, canClose = true }: DialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const onCloseRef = useRef(onClose)
  const canCloseRef = useRef(canClose)
  const openRef = useRef(open)
  onCloseRef.current = onClose
  canCloseRef.current = canClose
  openRef.current = open

  const requestClose = useCallback(() => {
    if (!openRef.current || !canCloseRef.current) return
    openRef.current = false
    onCloseRef.current()
  }, [])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (!open) {
      if (dialog.open) dialog.close()
      if (activeDialog?.element === dialog) activeDialog = null
      return
    }
    if (activeDialog && activeDialog.element !== dialog) {
      const previous = activeDialog
      activeDialog = null
      if (previous.element.open) previous.element.close()
      previous.close()
    }
    if (!dialog.open) dialog.showModal()
    activeDialog = { element: dialog, close: requestClose }
  }, [open, requestClose])

  useEffect(() => () => {
    const dialog = dialogRef.current
    if (dialog?.open) dialog.close()
    if (activeDialog?.element === dialog) activeDialog = null
  }, [])

  return createPortal(
    <dialog ref={dialogRef} className="dialog" aria-modal="true" onCancel={(event) => {
      event.preventDefault()
      requestClose()
    }} onClick={(event) => {
      event.stopPropagation()
      if (event.target === dialogRef.current) requestClose()
    }}>
      <div className="dialog-head"><h2>{title}</h2><Button variant="ghost" size="icon" aria-label="Close dialog" onClick={requestClose} disabled={!canClose}><X size={18} /></Button></div>
      <div className="dialog-body">{children}</div>
    </dialog>,
    document.body,
  )
}
