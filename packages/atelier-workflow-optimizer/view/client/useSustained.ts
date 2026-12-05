import { useEffect, useState } from 'react'

let delayScale = 1

/** Test-local timing control; production always uses the unscaled delay. */
export function setSustainedDelayScaleForTests(scale: number): void {
  delayScale = scale
}

/** True only once `value` has stayed true for `ms`. A routine, sub-second
 * revalidation never shows; a real outage or lock still does. */
export function useSustained(value: boolean, ms: number): boolean {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    if (!value) { setShown(false); return }
    const timer = setTimeout(() => setShown(true), ms * delayScale)
    return () => clearTimeout(timer)
  }, [value, ms])
  return value && shown
}

/** A background-read error shown only once it has lasted `ms`; the next
 * successful read clears it. Command errors should be shown immediately. */
export function useSustainedText(text: string | null | undefined, ms = 4000): string {
  const shown = useSustained(!!text, ms)
  return shown ? text ?? '' : ''
}
