import { useId } from 'react'
import { X } from 'lucide-react'

export default function Modal({ title, onClose, children, footer, size }) {
  const titleId = useId()
  return (
    <div className="modal" onClick={e => e.target === e.currentTarget && onClose()}>
      <div
        className={`modal-content${size === 'lg' ? ' modal-lg' : size === 'xl' ? ' modal-xl' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="modal-header">
          <h3 id={titleId}>{title}</h3>
          <button className="modal-close" onClick={onClose} aria-label="Close">
            <X size={15} strokeWidth={2.5} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-footer">{footer}</div>}
      </div>
    </div>
  )
}
