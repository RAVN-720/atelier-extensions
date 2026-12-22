import { Button } from './Controls'

/**
 * Connects an account through Atelier's OAuth broker (host request 'connect-account', API 1.33). Atelier shows its
 * own dialog and opens the provider's consent page; the view gets the grant's handle, account and scopes, never a
 * token. `account` pins the sign-in to that account (重新連接). Closing the dialog changes nothing.
 */
export function ConnectAccountButton({ provider, account, title, disabled, onConnect, onError, children, ...props }) {
  async function connect() {
    try {
      const grant = await globalThis.atelierView.requestHost('connect-account', {
        provider,
        ...(title ? { title } : {}),
        ...(account ? { account } : {}),
      })
      if (grant) await onConnect(grant)
    } catch (error) {
      onError(error?.message || '無法連接帳號。')
    }
  }
  return (
    <Button type="button" disabled={disabled} onClick={connect} {...props}>
      {children}
    </Button>
  )
}
