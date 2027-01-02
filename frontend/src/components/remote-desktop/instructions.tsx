export type Instruction = { title: React.ReactNode; detail?: React.ReactNode }

/** Show setup and streaming instructions with the same numbered steps on every screen. */
export function Instructions({ steps }: { steps: Instruction[] }) {
  return (
    <ol className="flex min-w-0 flex-col gap-4 text-body">
      {steps.map((item, index) => (
        <li key={index} className="flex min-w-0 gap-3">
          <span className="numeric flex size-6 shrink-0 items-center justify-center rounded-md border border-hairline bg-surface-sunken text-hint font-medium">
            {index + 1}
          </span>
          <div className="min-w-0 space-y-1 pt-0.5">
            <p className="font-medium">{item.title}</p>
            {item.detail && <p className="text-muted-foreground">{item.detail}</p>}
          </div>
        </li>
      ))}
    </ol>
  )
}
