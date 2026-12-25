import { register } from './transport.mjs'

// Keep the bundled Firebase SDK dormant until a host actually sends.
export function activate(context) {
  register(context, () => Promise.all([import('firebase-admin/app'), import('firebase-admin/messaging')]))
}
