import { useEffect, useRef } from 'react'
import { X } from 'lucide-react'
import { Button } from '../../view-ui/Controls'
import { compiledMessages, useLocale as useUiLocale } from '../../view-ui/catalog'
import viewCatalog from './messages.compiled.json'

const { t: uiText } = compiledMessages(viewCatalog)

export function Modal({ children, close, label }) {
  useUiLocale()
  const ref = useRef(null)
  useEffect(() => { ref.current.showModal() }, [])
  return <dialog ref={ref} aria-label={label} onCancel={event => { event.preventDefault(); close() }}>
    <header className="line"><h2>{label}</h2><Button className="end" variant="icon" onClick={close} aria-label={uiText("關閉")}><X/></Button></header>
    {children}
  </dialog>
}
