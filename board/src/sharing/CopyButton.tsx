import { useState } from 'react'
import { Button } from '@/components/ui/button'

/** Copies the text, where the browser allows it: only over HTTPS and on localhost. */
export function CopyButton({ text }: { text: string }) {
  const [label, setLabel] = useState('Copy')
  if (!('clipboard' in navigator)) return null

  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setLabel('Copied')
    } catch {
      setLabel('Not copied')
    }
  }

  return (
    <Button type="button" variant="outline" aria-live="polite" onClick={() => void copy()}>
      {label}
    </Button>
  )
}
