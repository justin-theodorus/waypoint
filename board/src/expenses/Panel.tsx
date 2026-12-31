import { type ReactNode, useId } from 'react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'

export function Panel({ title, children }: { title: string; children: ReactNode }) {
  const headingId = useId()
  return (
    <section aria-labelledby={headingId}>
      <Card>
        <CardHeader>
          <CardTitle>
            <h3 id={headingId}>{title}</h3>
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">{children}</CardContent>
      </Card>
    </section>
  )
}
