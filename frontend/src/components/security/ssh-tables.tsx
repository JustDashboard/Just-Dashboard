"use client"

import { useState } from "react"
import { relativeTime, timestamp } from "@/lib/format"
import type { KeyedAccount, LoginSession, SSHDConfig, SSHHostKey } from "@/lib/types"
import { cn } from "@/lib/utils"
import { Panel, PanelHeader } from "@/components/panel"
import { Address } from "@/components/security/marks"
import { Button } from "@/components/ui/button"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import type { SSHWay, WordTone } from "@/components/security/ssh-model"

const WORD_INK: Record<WordTone, string> = {
  default: "text-foreground",
  warning: "text-warning",
  danger: "text-destructive",
}

/** The ink a staged edit is drawn in, as the settings' own rows say it. */
const STAGED = { color: "var(--git-modified)" }

/**
 * How a login gets in, a row per way: its state as a word in its tone, what
 * that means in muted ink, and Change, which opens the directive behind it in
 * Settings. It reads the saved configuration; a row the draft changes says
 * "staged" beside its word, in the line it already has.
 */
export function WaysTable({
  ways,
  staged,
  onChange,
}: {
  ways: SSHWay[]
  /** The directives the draft changes. */
  staged: ReadonlySet<string>
  onChange: (key: string) => void
}) {
  return (
    // Its detail follows the panel's width, not the window's: beside the
    // sidebar on a tablet the panel is a phone's width, and the detail had
    // room for a letter or two.
    <Panel framed data-slot="ssh-ways" className="@container">
      <PanelHeader title="How a login gets in" />
      <Table aria-label="How a login gets in">
        <TableHeader>
          <TableRow>
            <TableHead className="w-44 pl-5">Way</TableHead>
            <TableHead className="w-44">State</TableHead>
            {/* In a narrow panel the detail had room for a letter or two: it is left out. */}
            <TableHead className="hidden @2xl:table-cell">Detail</TableHead>
            <TableHead className="w-24 pr-5">
              <span className="sr-only">Change</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {ways.map((way) => {
            const drafted = way.keys.some((key) => staged.has(key))
            return (
              <TableRow key={way.id} data-way={way.id} data-staged={drafted || undefined}>
                <TableCell className="pl-5 font-medium">{way.way}</TableCell>
                <TableCell>
                  <span className={WORD_INK[way.tone]}>{way.state}</span>
                  {drafted && (
                    <span className="ml-2 text-hint" style={STAGED}>
                      staged
                    </span>
                  )}
                </TableCell>
                <TableCell className="hidden max-w-0 truncate text-muted-foreground @2xl:table-cell">
                  {way.detail}
                </TableCell>
                <TableCell className="pr-5 text-right">
                  {/* A row with nothing to change holds the button's height, so
                      every row is one height. */}
                  {!way.setting && (
                    <span
                      aria-hidden
                      className="inline-block h-6 align-middle pointer-coarse:h-8"
                    />
                  )}
                  {way.setting && (
                    <Button
                      size="xs"
                      variant="ghost"
                      aria-label={`Change ${way.way.toLowerCase()}`}
                      onClick={() => onChange(way.setting!)}
                    >
                      Change
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </Panel>
  )
}

/** Past this many keys the table stops, and one press shows the rest. */
const KEYS_SHOWN = 20

type KeyRow = {
  account: KeyedAccount
  index: number
  key?: NonNullable<KeyedAccount["entries"]>[number]
}

/**
 * Who holds an authorized key, and which: a row per key, its account's name
 * and count on the first. What decides whether passwords can be turned off
 * is which keys exist, so each is named by what a client shows for it: its
 * type and size, its SHA256 fingerprint, its comment and the file it is in.
 * The key itself is never sent.
 */
export function KeysTable({ config }: { config: SSHDConfig }) {
  const [all, setAll] = useState(false)
  const rows: KeyRow[] = config.keyedAccounts.flatMap((account) =>
    account.entries && account.entries.length > 0
      ? account.entries.map((key, index) => ({ account, index, key }))
      : [{ account, index: 0 }],
  )
  const shown = all ? rows : rows.slice(0, KEYS_SHOWN)
  const total = config.keyedAccounts.reduce((n, account) => n + account.keys, 0)
  return (
    <Panel framed data-slot="ssh-keys">
      <PanelHeader
        title="Authorized keys"
        count={total}
        link={{ href: "/system-users", label: "Users" }}
      />
      <Table aria-label="Authorized keys">
        <TableHeader>
          <TableRow>
            <TableHead className="pl-5">Account</TableHead>
            <TableHead>Type</TableHead>
            <TableHead>Fingerprint</TableHead>
            <TableHead className="hidden lg:table-cell">Comment</TableHead>
            <TableHead className="hidden pr-5 xl:table-cell">File</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {shown.map(({ account, index, key }) => (
            <TableRow key={`${account.user}-${index}`} data-account={account.user}>
              <TableCell className="pl-5">
                {index === 0 && (
                  <span className="flex h-4 min-w-0 items-baseline gap-2 leading-4">
                    <span className="truncate font-mono">{account.user}</span>
                    <span className="numeric shrink-0 text-hint text-muted-foreground">
                      {account.keys} {account.keys === 1 ? "key" : "keys"}
                    </span>
                    {account.noShell && (
                      <span className="shrink-0 text-hint text-warning">no shell</span>
                    )}
                  </span>
                )}
              </TableCell>
              <TableCell className="whitespace-nowrap">
                {key ? (
                  <span className="font-mono">
                    {shortType(key.type)}
                    {key.bits ? (
                      <span className="numeric text-muted-foreground"> {key.bits}</span>
                    ) : null}
                  </span>
                ) : null}
              </TableCell>
              <TableCell className="max-w-0 truncate font-mono text-muted-foreground">
                {key?.fingerprint}
              </TableCell>
              <TableCell className="hidden max-w-0 truncate text-muted-foreground lg:table-cell">
                {key?.comment}
              </TableCell>
              <TableCell className="hidden max-w-0 truncate pr-5 font-mono text-hint text-muted-foreground xl:table-cell">
                {key && `${key.file}:${key.line}`}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {rows.length > KEYS_SHOWN && !all && (
        <div className="border-t border-hairline px-5 py-2">
          <Button size="xs" variant="ghost" onClick={() => setAll(true)}>
            Show all {rows.length}
          </Button>
        </div>
      )}
    </Panel>
  )
}

/** ssh-ed25519 → ED25519, as ssh-keygen -l and a client's prompt name it. */
export function shortType(type: string) {
  const t = type.replace(/^ssh-/, "").replace(/-cert-v01@openssh\.com$/, " cert")
  if (t.startsWith("ecdsa-sha2-")) return "ECDSA"
  if (t.startsWith("sk-ssh-ed25519")) return "ED25519-SK"
  if (t.startsWith("sk-ecdsa")) return "ECDSA-SK"
  return t.toUpperCase()
}

/**
 * The server's own keys, as a client is asked to trust them on its first
 * connection: what to compare that prompt with.
 */
export function HostKeysTable({
  keys,
  paired,
}: {
  keys: SSHHostKey[]
  /** Half the column beside another table: the fingerprint keeps the room the file had. */
  paired?: boolean
}) {
  return (
    <Panel framed data-slot="ssh-host-keys">
      <PanelHeader title="Host keys" count={keys.length} />
      <Table aria-label="Host keys">
        <TableHeader>
          <TableRow>
            <TableHead className="w-36 pl-5">Type</TableHead>
            <TableHead>Fingerprint</TableHead>
            <TableHead className={cn("hidden pr-5 lg:table-cell", paired && "xl:hidden")}>
              File
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {keys.map((key) => (
            <TableRow key={key.file}>
              <TableCell className="pl-5 whitespace-nowrap">
                <span className="font-mono">
                  {shortType(key.type)}
                  {key.bits ? (
                    <span className="numeric text-muted-foreground"> {key.bits}</span>
                  ) : null}
                </span>
              </TableCell>
              <TableCell className={cn("max-w-0 truncate font-mono", paired && "xl:pr-5")}>
                {key.fingerprint}
              </TableCell>
              <TableCell
                className={cn(
                  "hidden max-w-0 truncate pr-5 font-mono text-hint text-muted-foreground lg:table-cell",
                  paired && "xl:hidden",
                )}
              >
                {key.file}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Panel>
  )
}

/**
 * Who is signed in over SSH now, with the way to the Logins page that can end
 * a session. `paired` is the table in the Overview's narrow column beside the
 * ways in: from `xl` to `2xl` that column is under 400px, and the terminal is
 * the column it does without so an address is never cut.
 */
export function SessionsTable({
  sessions,
  paired = false,
}: {
  sessions: LoginSession[]
  paired?: boolean
}) {
  return (
    <Panel framed data-slot="ssh-sessions">
      <PanelHeader
        title="Signed in over SSH"
        count={sessions.length}
        link={{ href: "/security/logins", label: "Logins" }}
      />
      <Table aria-label="Signed in over SSH">
        <TableHeader>
          <TableRow>
            <TableHead className="pl-5">Account</TableHead>
            <TableHead>From</TableHead>
            <TableHead className={cn(paired && "xl:pr-5 2xl:pr-4")}>Since</TableHead>
            <TableHead
              className={cn("hidden pr-5 md:table-cell", paired && "xl:hidden 2xl:table-cell")}
            >
              Terminal
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {sessions.map((session) => (
            <TableRow key={`${session.tty}-${session.pid ?? session.user}`}>
              <TableCell className="pl-5 font-mono">{session.user}</TableCell>
              <TableCell>
                <Address ip={session.from} />
              </TableCell>
              <TableCell
                className={cn("text-muted-foreground", paired && "xl:pr-5 2xl:pr-4")}
                title={session.loginTime ? timestamp(session.loginTime) : undefined}
              >
                {session.loginTime ? relativeTime(session.loginTime) : null}
              </TableCell>
              <TableCell
                className={cn(
                  "hidden pr-5 font-mono text-muted-foreground md:table-cell",
                  paired && "xl:hidden 2xl:table-cell",
                )}
              >
                {session.tty}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Panel>
  )
}
