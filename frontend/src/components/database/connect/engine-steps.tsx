/**
 * What Add a database says beside the catalogue until an engine is picked:
 * the three steps of what is about to be made, in words. The settings take
 * this place once an engine is picked.
 *
 * Only at the width that draws the two columns: stacked, a promise above the
 * catalogue is a block between the reader and it.
 */
export function EngineSteps({
  way,
  showAddress = false,
}: {
  /** Whether the server is to be started here or is one that already runs. */
  way: "start" | "connect"
  showAddress?: boolean
}) {
  const steps =
    way === "start"
      ? [
          ["Choose an engine", "Review its version, account and limits here."],
          ["Create the database", "Docker starts it on this server with local access by default."],
          showAddress
            ? ["Copy the connection string", "It appears here after the database answers."]
            : ["Open the database", "Its home opens automatically once it answers."],
        ]
      : [
          ["Pick an engine", "Its address opens here."],
          ["Dialled at its address", "On this server or another machine."],
          ["Saved once it has answered", "Nothing is saved until it connects."],
        ]
  return (
    <ol
      aria-label="What happens"
      data-slot="engine-steps"
      className="hidden min-w-0 list-decimal space-y-3 pt-1 pl-5 text-body marker:text-muted-foreground xl:block xl:self-start"
    >
      {steps.map(([title, hint]) => (
        <li key={title}>
          <span className="font-medium">{title}</span>
          <span className="block text-hint text-muted-foreground">{hint}</span>
        </li>
      ))}
    </ol>
  )
}
