"use client"

import { useRef, useState } from "react"
import { Box } from "@/components/icons"
import type { ContainerDetail } from "@/lib/types"
import { cn } from "@/lib/utils"
import { ProductGlyph, containerProduct, hasProductLogo } from "@/components/product-logo"
import { XtermPane, type XtermActions } from "@/components/xterm-pane"
import { Button } from "@/components/ui/button"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { execQuery, runsAsRoot } from "@/components/deploy/console-session"

/**
 * The first things anybody types in a container they did not build: who am I,
 * what is here, what is running, how full is it, what is it built on. Each is
 * read-only, and each is typed into the shell as though from the keyboard, so
 * its output stays in the scrollback with the rest of the session.
 *
 * `env` is deliberately not one of them. The Environment tab keeps
 * credential-shaped values behind a Reveal, and a button that printed every
 * one of them into a terminal — and into its saved scrollback — would undo
 * that with one press.
 */
const LOOK_AROUND = [
  { command: "id", hint: "Which account the shell runs as, and its groups" },
  { command: "ls -la", hint: "What is in the working directory" },
  { command: "ps aux", hint: "What is running inside the container" },
  { command: "df -h", hint: "How full each filesystem it sees is" },
  { command: "cat /etc/os-release", hint: "What the image is built on" },
] as const

/**
 * A shell *inside* the container, as a workbench: the terminal runs to the
 * sheet's edges (the sheet is the frame, `recipes/workbench.md`), under one
 * 40px strip — the logs' strip is the same height, so the hairline under the
 * page's views reads the same on both tabs — and over one strip of keys.
 *
 * The strip says where you are: the container as its product,
 * `account@container` with root in the warning hue (root inside the box is the
 * one identity worth noticing), the working directory, and the run-as choice
 * where the image has a second account to offer. Docker already honours the
 * image's USER, so "default" sends no user at all rather than guessing one.
 *
 * The foot is the control keys with the first commands after them. It used to
 * be two strips, the second ending "Inside X, not the host · Terminal →": the
 * strip's `account@container` already says inside what, and its tooltip says
 * the rest.
 */
export function ContainerShellTab({
  detail,
  className,
}: {
  detail: ContainerDetail
  className?: string
}) {
  const [asRoot, setAsRoot] = useState(false)
  const actions = useRef<XtermActions | null>(null)

  // Most images declare no USER, so the container already runs as root and
  // there is no second account to offer: two buttons both reading "root"
  // switched between the same thing twice.
  const imageUser = detail.user.trim()
  const imageRoot = runsAsRoot("default", imageUser)
  const root = asRoot || imageRoot
  const account = root ? "root" : imageUser.split(":")[0]
  const product = containerProduct(detail)

  return (
    <div
      data-slot="shell-workbench"
      className={cn("flex min-h-0 min-w-0 flex-1 flex-col bg-card", className)}
    >
      <XtermPane
        // Keyed on the account, so switching it opens a new exec rather than
        // leaving you in the previous one with a stale label above it.
        key={account}
        reconnectLabel="Open new shell"
        flush
        path={`/docker/containers/${detail.id}/exec`}
        // No user at all when the image's own is wanted: naming it would
        // override a `user:group` form with just the user half.
        query={execQuery({ shell: "auto", runAs: asRoot && !imageRoot ? "root" : "default" })}
        className="min-h-0 flex-1"
        actionsRef={actions}
        headerContent={
          <>
            {hasProductLogo(product) ? (
              <ProductGlyph id={product} className="mx-1" />
            ) : (
              <Box aria-hidden className="mx-1 size-3.5 shrink-0 text-muted-foreground" />
            )}
            {/* On a phone the run-as choice already names the account, and
                the two squeezed each other to a letter. */}
            <span
              className={cn("min-w-0 truncate font-mono text-xs", !imageRoot && "max-sm:hidden")}
              title={`${account} inside ${detail.name}, not the host`}
            >
              <span className={cn("font-medium", root ? "text-warning" : "text-foreground")}>
                {account}
              </span>
              <span className="text-muted-foreground">@{detail.name}</span>
            </span>
            <span
              className="min-w-0 truncate font-mono text-xs text-muted-foreground max-sm:hidden"
              title="Where the shell starts"
            >
              {detail.workingDir || "/"}
            </span>
            {!imageRoot && (
              <ToggleGroup
                type="single"
                size="sm"
                variant="outline"
                aria-label="Run as"
                className="mr-1 ml-auto shrink-0"
                value={asRoot ? "root" : "default"}
                onValueChange={(value) => value && setAsRoot(value === "root")}
              >
                <ToggleGroupItem
                  value="default"
                  className="h-5 px-2 font-mono text-hint pointer-coarse:h-5"
                >
                  {imageUser.split(":")[0]}
                </ToggleGroupItem>
                <ToggleGroupItem
                  value="root"
                  className="h-5 px-2 font-mono text-hint pointer-coarse:h-5"
                >
                  root
                </ToggleGroupItem>
              </ToggleGroup>
            )}
          </>
        }
        keysAside={LOOK_AROUND.map(({ command, hint }) => (
          // The command is its own label, so what a press types is read
          // before it is pressed.
          <Tooltip key={command}>
            <TooltipTrigger asChild>
              <Button
                size="xs"
                variant="ghost"
                aria-label={`Run ${command}`}
                className="h-6 shrink-0 rounded-sm px-1.5 font-mono text-hint font-normal text-muted-foreground hover:text-foreground"
                onClick={() => actions.current?.run(command)}
              >
                {command}
              </Button>
            </TooltipTrigger>
            <TooltipContent>{hint}</TooltipContent>
          </Tooltip>
        ))}
      />
    </div>
  )
}
