import { t as uiText, useLocale as useUiLocale } from './messages'
import { Button } from './Controls'

/**
 * Asks for one vault item through Atelier's own picker (host request 'pick-credential', API 1.29).
 * The view gets the item's handle and name, never its value. Closing the picker changes nothing.
 */
export function CredentialButton({ title, disabled, onPick, onError, children, ...props }) {
  useUiLocale()
  async function pick() {
    try {
      const item = await globalThis.atelierView.requestHost('pick-credential', { title })
      if (item) await onPick(item)
    } catch (error) {
      onError(error?.message || uiText('無法開啟保管庫。'))
    }
  }
  return (
    <Button type="button" disabled={disabled} onClick={pick} {...props}>
      {children}
    </Button>
  )
}

/** Where a vault item lives, as the vault lists it. */
export const credentialLabel = (item) => (item ? item.name + ' · ' + (item.projectName || uiText('全域')) : '')
