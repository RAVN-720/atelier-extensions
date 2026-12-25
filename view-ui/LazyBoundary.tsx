import { Component, type ReactNode } from 'react'

/** A failed optional chunk keeps its surrounding surface usable. Recovery is
 * explicit in the supplied fallback; rerendering a rejected lazy import alone
 * cannot retry that cached React promise. */
export class LazyBoundary extends Component<{ children: ReactNode; fallback: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() { return this.state.failed ? this.props.fallback : this.props.children }
}
