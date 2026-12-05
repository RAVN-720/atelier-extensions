/** A Chrome login the user can pick for a website sign-in. */
export interface ChromeProfile { email: string; purpose: string; label: string }

/** Who runs this install (`<dataDir>/identity.json`); every part is optional. */
export interface Identity {
  displayName: string | null
  chromeProfiles: ChromeProfile[]
}

/** `system.identity`: what the desktop reads. */
export type DesktopIdentity = Pick<Identity, 'displayName' | 'chromeProfiles'>
/** `system.displayName`: the phone's share of it, without email addresses. */
export type DisplayNameView = Pick<Identity, 'displayName'>
