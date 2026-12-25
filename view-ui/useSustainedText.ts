import { useEffect, useState } from 'react'

export function useSustainedText(error: string | null): string | null {
  const [shown, setShown] = useState<string | null>(null)
  useEffect(() => {
    if (!error) { setShown(null); return }
    const timer = setTimeout(() => setShown(error), 4000)
    return () => clearTimeout(timer)
  }, [error])
  return shown === error ? shown : null
}
