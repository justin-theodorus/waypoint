import { cn } from 'cn'
import { useState } from 'react'
import { Button } from '@/components/ui/button'

const SHORT_LENGTH = 240
const SHORT_LINES = 4

/** Text that is cut after four lines until someone asks for the rest. */
export function LongText({ text }: { text: string }) {
  const [isWhole, setIsWhole] = useState(false)
  const isLong = text.length > SHORT_LENGTH || text.split('\n').length > SHORT_LINES
  return (
    <div className="flex flex-col items-start">
      <p
        className={cn(
          'max-w-full break-words whitespace-pre-line',
          isLong && !isWhole && 'line-clamp-4',
        )}
      >
        {text}
      </p>
      {isLong && (
        <Button
          variant="link"
          size="sm"
          className="px-0"
          aria-expanded={isWhole}
          onClick={() => setIsWhole(!isWhole)}
        >
          {isWhole ? 'Show less' : 'Show all'}
        </Button>
      )}
    </div>
  )
}
