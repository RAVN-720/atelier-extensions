import { messages, useLocale as useUiLocale } from './i18n'
import { Button } from './Controls'

// Its own catalog, so only the views that connect accounts carry it.
const { t: uiText } = messages({ '無法連接帳號。': 'Couldn’t connect the account.' })

/**
 * Connects an account through Atelier's OAuth broker (host request 'connect-account', API 1.34). Atelier shows its
 * own dialog and opens the provider's consent page; the view gets the grant's handle, account and scopes, never a
 * token. `account` pins the sign-in to that account (重新連接). Closing the dialog changes nothing.
 */
export function ConnectAccountButton({ provider, account, title, disabled, onConnect, onError, children, ...props }) {
  useUiLocale()
  async function connect() {
    try {
      const grant = await globalThis.atelierView.requestHost('connect-account', {
        provider,
        ...(title ? { title } : {}),
        ...(account ? { account } : {}),
      })
      if (grant) await onConnect(grant)
    } catch (error) {
      onError(error?.message || uiText('無法連接帳號。'))
    }
  }
  return (
    <Button type="button" disabled={disabled} onClick={connect} {...props}>
      {children}
    </Button>
  )
}
