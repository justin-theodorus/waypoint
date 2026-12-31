import { type ReactNode, type SyntheticEvent, useId, useState } from 'react'
import { measureMerge, type Timing } from '@/benchmark/measure'
import { DAY_COUNT, makeScenario, MAX_STOPS, MIX, type ScenarioSize } from '@/benchmark/scenario'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { formatMoment } from '@/dates'

const DEFAULTS = { historyCount: 10_000, offlineCount: 1_000, runCount: 5 }
const MAX_OPERATIONS = 50_000
const MAX_RUNS = 50

interface Settings extends ScenarioSize {
  readonly runCount: number
}

interface Result {
  readonly settings: Settings
  readonly stopCount: number
  readonly timings: readonly Timing[]
  readonly measuredAt: number
}

const STEPS: readonly [keyof Timing, string][] = [
  ['read', 'Read and check the message'],
  ['merge', 'Merge it into the trip'],
  ['show', 'Read the merged trip'],
  ['save', 'Finish saving it in the browser'],
  ['compact', 'Afterwards, compact the saved copy'],
]

/** Measures how long a large offline session takes to merge, in this browser and on this device. */
export function Benchmark() {
  const [progress, setProgress] = useState<string | null>(null)
  const [result, setResult] = useState<Result | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function measure(settings: Settings) {
    setResult(null)
    setError(null)
    try {
      setResult(await run(settings, setProgress))
    } catch (cause) {
      console.error('The benchmark failed', cause)
      setError(String(cause))
    } finally {
      setProgress(null)
    }
  }

  return (
    <main className="mx-auto flex min-h-svh w-full max-w-2xl flex-col gap-6 px-4 py-8">
      <h1 className="text-2xl font-semibold tracking-tight">Merge benchmark</h1>
      <p className="text-sm text-muted-foreground">
        One person plans offline while three others go on planning. This measures how long their
        operations take to merge into a copy of the trip that has everything else, from the message
        with them until the merged trip can be shown and is saved. It leaves out the network and
        drawing the page. Your own trips are not touched.
      </p>
      <SettingsForm isBusy={progress !== null} onStart={(settings) => void measure(settings)} />
      <output className="text-sm empty:hidden">{progress}</output>
      {error && (
        <Alert variant="destructive">
          <AlertTitle>The benchmark failed</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {result && (
        <>
          <ResultCard timings={result.timings} />
          <SettingsCard {...result} />
        </>
      )}
    </main>
  )
}

async function run(settings: Settings, onProgress: (progress: string) => void): Promise<Result> {
  onProgress('Making the trip')
  await nextPaint()
  const scenario = makeScenario(settings)
  const timings: Timing[] = []
  for (let number = 1; number <= settings.runCount; number++) {
    onProgress(`Run ${number} of ${settings.runCount}`)
    await nextPaint()
    timings.push(await measureMerge(scenario))
  }
  const { days, ideas } = scenario.merged
  const stopCount = days.reduce((count, day) => count + day.stops.length, ideas.length)
  return { settings, stopCount, timings, measuredAt: Date.now() }
}

/** Otherwise the page would not show what it is doing. */
const nextPaint = () => new Promise((resolve) => setTimeout(resolve, 100))

interface SettingsFormProps {
  isBusy: boolean
  onStart: (settings: Settings) => void
}

function SettingsForm({ isBusy, onStart }: SettingsFormProps) {
  const [historyCount, setHistoryCount] = useState(String(DEFAULTS.historyCount))
  const [offlineCount, setOfflineCount] = useState(String(DEFAULTS.offlineCount))
  const [runCount, setRunCount] = useState(String(DEFAULTS.runCount))
  // So many were made on the trip meanwhile, and at least the days were there before.
  const mostOffline = Math.max(1, Number(historyCount) - DAY_COUNT)

  function onSubmit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault()
    if (isBusy) return
    onStart({
      historyCount: Number(historyCount),
      offlineCount: Number(offlineCount),
      runCount: Number(runCount),
    })
  }

  return (
    <form onSubmit={onSubmit}>
      <FieldGroup>
        <NumberField
          label="Operations on the trip"
          value={historyCount}
          min={DAY_COUNT + 1}
          max={MAX_OPERATIONS}
          onChange={setHistoryCount}
        />
        <NumberField
          label="Offline operations"
          value={offlineCount}
          max={mostOffline}
          onChange={setOfflineCount}
        />
        <NumberField label="Runs" value={runCount} max={MAX_RUNS} onChange={setRunCount} />
        <Button type="submit" disabled={isBusy} className="self-start">
          Start
        </Button>
      </FieldGroup>
    </form>
  )
}

interface NumberFieldProps {
  label: string
  value: string
  min?: number
  max: number
  onChange: (value: string) => void
}

function NumberField({ label, value, min = 1, max, onChange }: NumberFieldProps) {
  const id = useId()
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        id={id}
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        required
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  )
}

function ResultCard({ timings }: { timings: readonly Timing[] }) {
  const totals = timings.map(({ total }) => total)
  return (
    <Section
      title="Result"
      description="The time to merge is the median of all runs, with the fastest and the slowest."
    >
      <p className="text-3xl font-semibold tabular-nums">{inMs(median(totals))}</p>
      <Facts>
        <Fact name="Fastest and slowest">
          {inMs(Math.min(...totals))} to {inMs(Math.max(...totals))}
        </Fact>
        <Fact name="Each run">{totals.map(inMs).join(', ')}</Fact>
        {STEPS.map(([step, name]) => {
          const times = timings.map((timing) => timing[step])
          return (
            <Fact key={step} name={name}>
              {inMs(median(times))} ({inMs(Math.min(...times))} to {inMs(Math.max(...times))})
            </Fact>
          )
        })}
      </Facts>
    </Section>
  )
}

function SettingsCard({ settings, stopCount, measuredAt }: Result) {
  const { historyCount, offlineCount, runCount } = settings
  return (
    <Section title="Settings">
      <Facts>
        <Fact name="Operations on the trip">
          {withCommas(historyCount)}, of which {withCommas(offlineCount)} were made during the
          offline session
        </Fact>
        <Fact name="Offline operations">{withCommas(offlineCount)}, in one message</Fact>
        <Fact name="Merged trip">
          {DAY_COUNT} days and {stopCount} stops. At most {MAX_STOPS} stops for each side
        </Fact>
        <Fact name="Kinds of change">
          {Object.entries(MIX)
            .map(([kind, percent]) => `${percent}% ${kind}`)
            .join(', ')}
        </Fact>
        <Fact name="Runs">
          {runCount}, each with a new copy that was compacted and opened again
        </Fact>
        <Fact name="Processors">{navigator.hardwareConcurrency}</Fact>
        <Fact name="Browser">{navigator.userAgent}</Fact>
        <Fact name="Measured">{formatMoment(measuredAt)}</Fact>
      </Facts>
    </Section>
  )
}

interface SectionProps {
  title: string
  description?: string
  children: ReactNode
}

function Section({ title, description, children }: SectionProps) {
  return (
    <section aria-label={title}>
      <Card>
        <CardHeader>
          <CardTitle>{title}</CardTitle>
          {description && <CardDescription>{description}</CardDescription>}
        </CardHeader>
        <CardContent className="flex flex-col gap-4">{children}</CardContent>
      </Card>
    </section>
  )
}

const Facts = ({ children }: { children: ReactNode }) => (
  <dl className="flex flex-col gap-2">{children}</dl>
)

const Fact = ({ name, children }: { name: string; children: ReactNode }) => (
  <div className="flex flex-col sm:flex-row sm:gap-4">
    <dt className="text-muted-foreground sm:w-56 sm:shrink-0">{name}</dt>
    <dd className="min-w-0 break-words tabular-nums">{children}</dd>
  </div>
)

const inMs = (duration: number) => `${Math.round(duration)} ms`
const withCommas = (count: number) => count.toLocaleString('en')

function median(values: readonly number[]): number {
  const sorted = values.toSorted((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  const [low = 0, high = 0] = sorted.slice(sorted.length % 2 === 0 ? middle - 1 : middle)
  return sorted.length % 2 === 0 ? (low + high) / 2 : low
}
