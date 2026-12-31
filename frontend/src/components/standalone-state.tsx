import { RotateClockwise } from "@/components/icons"
import { Logo } from "@/components/logo"
import { Panel, PanelBody, PanelHeader, Well } from "@/components/panel"
import { Button } from "@/components/ui/button"

/**
 * A whole window with no shell to stand in: the address or the error is above
 * the dashboard's layout, so there is no rail to name the page or to leave by.
 * It says what happened and carries its own way back, as the one group on the
 * window's ground that sign-in is. Nothing in it reads a provider, because `global-error` has none.
 */
export function StandaloneState({
  title,
  children,
  actions,
}: {
  title: string
  children?: React.ReactNode
  actions: React.ReactNode
}) {
  return (
    <div data-slot="standalone-state" className="flex min-h-svh flex-col glass-ground">
      <main className="mx-auto flex w-full max-w-xl flex-1 flex-col justify-center px-[16px] py-6 sm:px-6 sm:py-10">
        <div className="flex min-w-0 flex-col gap-6 rounded-group bg-card p-5 sm:p-8">
          <Logo size="md" />
          <h1 className="text-page font-bold text-balance">{title}</h1>
          {children}
          <div className="flex flex-wrap items-center gap-2">{actions}</div>
        </div>
      </main>
    </div>
  )
}

/**
 * All render boundaries keep the diagnostic and retry. When the shell is
 * gone, offer a full navigation too: a router link could reuse the layout
 * that failed.
 */
export function RenderFailure({
  error,
  reset,
  inShell = false,
}: {
  error: Error & { digest?: string }
  reset: () => void
  inShell?: boolean
}) {
  const title = "The dashboard couldn’t display this page"
  const retry = (
    <Button size="sm" onClick={reset}>
      <RotateClockwise className="size-3.5" />
      Try again
    </Button>
  )
  const diagnostic = (
    <Well className="wrap-anywhere whitespace-pre-wrap">
      {error.message}
      {error.digest ? `\n\ndigest: ${error.digest}` : ""}
    </Well>
  )
  if (inShell) {
    return (
      <Panel>
        <PanelHeader title={<span className="whitespace-normal">{title}</span>} actions={retry} />
        <PanelBody>{diagnostic}</PanelBody>
      </Panel>
    )
  }
  return (
    <>
      <title>Something went wrong · Just Dashboard</title>
      <StandaloneState
        title={title}
        actions={
          <>
            {retry}
            <Button size="sm" variant="outline" asChild>
              {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- see above */}
              <a href="/">Back to the Overview</a>
            </Button>
          </>
        }
      >
        {diagnostic}
      </StandaloneState>
    </>
  )
}
