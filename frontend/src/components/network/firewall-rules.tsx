"use client"

import { useMemo, useState } from "react"
import { usePhoneScreen } from "@/hooks/use-mobile"
import { useBelow } from "@/lib/breakpoints"
import { cn } from "@/lib/utils"
import type { FirewallRule, FirewallRuleFinding, FirewallStatus } from "@/lib/types"
import { Explain } from "@/components/explain"
import { IconAction, DimActions } from "@/components/icon-action"
import {
  Filter,
  ListOrdered,
  MoreHorizontal,
  NetworkDevice,
  Pencil,
  SecureConnection,
  Shield,
  Trash,
  Warning,
} from "@/components/icons"
import { Modal } from "@/components/modal"
import { GROUP, Panel, PanelBody, PanelHeader, PanelToolbar } from "@/components/panel"
import { ProductLogo, portProduct } from "@/components/product-logo"
import { Row, RowList } from "@/components/row-list"
import { SearchInput } from "@/components/search-input"
import { Address } from "@/components/security/marks"
import { EmptyNote, EmptyState } from "@/components/state"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import { VerbMenu, type Verb } from "@/components/verbs"
import { shortAddress } from "./connections/model"
import { RuleHistory, RuleHistoryPopover } from "./firewall-changes"
import { findingsByRule, ruleEditHold, type StagedChange } from "./firewall-reading"
import { actionWord, ruleDirection } from "./firewall-words"
import {
  stickyTableHeader,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"

/**
 * An action's hue: a kind of rule, named by colour the way a Redis key's type
 * is (§15) — admitted in green, rate-limited in amber, turned away in red,
 * refused with an answer in pink. The three backends spell the same four
 * actions three ways.
 */
const ACTION_HUE = {
  ALLOW: "var(--tag-green)",
  LIMIT: "var(--tag-amber)",
  DENY: "var(--tag-red)",
  REJECT: "var(--tag-pink)",
} as const

function actionHue(action: string) {
  const a = action.toUpperCase()
  if (a === "ALLOW" || a === "ACCEPT") return ACTION_HUE.ALLOW
  if (a === "LIMIT") return ACTION_HUE.LIMIT
  if (a === "DENY" || a === "DROP") return ACTION_HUE.DENY
  if (a === "REJECT") return ACTION_HUE.REJECT
  return "var(--tag-slate)"
}

/** A rule's destination, its port in the port hue: `22/tcp`, `Anywhere`, `10.0.0.5 443`. */
function Destination({ to }: { to: string }) {
  const match = /^(\d+(?::\d+)?)(\/\w+)?$/.exec(to)
  if (!match) return <>{to || "Any destination"}</>
  return (
    <span className="numeric font-id">
      <span>{match[1]}</span>
      {match[2] && <span className="text-muted-foreground">{match[2]}</span>}
    </span>
  )
}

/** One set of eligible actions for the table and the phone's two-line readings. */
export function FirewallRules({
  status,
  rules,
  inbound,
  query,
  setQuery,
  action,
  setAction,
  admin,
  writable,
  mayDestroy,
  staged,
  onStage,
  onEdit,
  onDelete,
}: {
  status: FirewallStatus
  rules: FirewallRule[]
  inbound: string
  query: string
  setQuery: (value: string) => void
  action: string
  setAction: (value: string) => void
  admin: boolean
  writable: boolean
  mayDestroy: boolean
  staged: StagedChange[]
  onStage: (change: StagedChange) => void
  onEdit: (rule: FirewallRule) => void
  onDelete: (rule: FirewallRule) => void
}) {
  const phone = useBelow("md")
  const screen = usePhoneScreen()
  const findings = useMemo(() => findingsByRule(status), [status])
  const actions = [...new Set(rules.map((rule) => rule.action))]
  const filtered = Boolean(query.trim() || action)
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return rules.filter(
      (r) =>
        (!action || r.action === action) &&
        [
          r.action,
          r.to,
          r.from,
          r.port,
          r.protocol,
          r.service,
          r.comment,
          r.direction,
          r.interface,
          r.raw,
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase()
          .includes(q),
    )
  }, [rules, query, action])

  const verbs = (rule: FirewallRule) => {
    const out: Verb[] = []
    if (!writable || rule.number === undefined) return out
    if (!ruleEditHold(rule))
      out.push({ key: "edit", label: "Edit rule", icon: Pencil, run: () => onEdit(rule) })
    if (!mayDestroy) return out
    const ruleId = rule.id
    if (ruleId && !staged.some((c) => c.op === "delete" && c.ruleId === ruleId)) {
      out.push({
        key: "stage",
        label: "Remove in a plan",
        icon: ListOrdered,
        run: () => onStage({ op: "delete", ruleId, label: `#${rule.number} ${rule.raw}` }),
      })
    }
    out.push({
      key: "delete",
      label: "Delete rule",
      icon: Trash,
      danger: true,
      run: () => onDelete(rule),
    })
    return out
  }
  return (
    <section id="rules" className="flex min-w-0 scroll-mt-6 flex-col">
      <PanelHeader
        plain
        title={
          <span className="inline-flex items-center gap-1.5">
            Rules
            {/* The guard, stated once and where it applies. It never
                  changes and it is never the reason somebody opened this
                  page, so it is the note on the list it protects. */}
            {writable && (
              <Explain label="About the lock-out guard">
                Your current address is protected from lockout. Address-specific deny rules take
                priority over allow rules.
              </Explain>
            )}
          </span>
        }
        count={filtered ? `${shown.length} of ${rules.length}` : rules.length}
      />
      <PanelToolbar className="px-0 pt-0 pb-3">
        <SearchInput
          data-workspace-search
          aria-label="Filter rules"
          placeholder="Filter rules"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          containerClassName="min-w-0 max-md:flex-1 md:w-64"
        />
        {(actions.length > 1 || action) && (
          <VerbMenu
            trigger={
              <Button variant="outline" className="max-md:h-11">
                {action ? actionWord(action) : "Filters"}
              </Button>
            }
            verbs={["", ...actions].map((choice) => ({
              key: choice || "all",
              label: choice ? actionWord(choice) : "All actions",
              icon: Filter,
              checked: choice === action,
              run: () => setAction(choice),
            }))}
          />
        )}
      </PanelToolbar>
      {/* With no rules there is no list to stand in a group. */}
      {rules.length === 0 ? (
        <EmptyState
          icon={Shield}
          title="No rules configured"
          description={
            status.enabled
              ? `Everything is answered by the inbound default of ${inbound}.`
              : undefined
          }
          className="mt-4"
        />
      ) : (
        <Panel framed>
          <PanelBody flush>
            {shown.length === 0 ? (
              <EmptyNote>No rules match these filters.</EmptyNote>
            ) : phone ? (
              <RowList reflow aria-label="Firewall rules">
                {shown.map((rule, index) => (
                  <PhoneRule
                    key={rule.id ?? `${rule.number}-${index}-${rule.raw}`}
                    rule={rule}
                    finding={rule.id ? findings.get(rule.id) : undefined}
                    verbs={verbs(rule)}
                    history={admin && Boolean(rule.id)}
                    screen={screen}
                    hold={
                      !admin
                        ? "Only administrators can change rules."
                        : !writable
                          ? status.capabilities?.readOnlyReason || "This firewall is read-only."
                          : ruleEditHold(rule)
                    }
                    limited={writable && !mayDestroy}
                  />
                ))}
                {!filtered && (
                  <Row
                    title="Everything else"
                    subtitle={
                      <span className={inbound === "allow" ? "text-warning" : undefined}>
                        Inbound · Default policy{inbound === "allow" ? " · Open unless denied" : ""}
                      </span>
                    }
                    trailing={
                      <Tag hue={actionHue(inbound)} className="mr-1 max-w-24 truncate">
                        {actionWord(inbound)}
                      </Tag>
                    }
                    className="h-16 @max-3xs/rows:h-auto @max-3xs/rows:min-h-16"
                  />
                )}
              </RowList>
            ) : (
              <Table containerClassName="max-h-[36rem]">
                <TableHeader className={stickyTableHeader}>
                  <TableRow>
                    <TableHead>Rule</TableHead>
                    <TableHead className="w-full">Destination</TableHead>
                    <TableHead>Source</TableHead>
                    <TableHead className="w-px">
                      <span className="sr-only">Actions</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {shown.map((rule, i) => (
                    <TableRow
                      key={`${rule.number}-${i}`}
                      data-workspace-item={String(rule.number)}
                      data-workspace-name={`${rule.to} ${rule.comment}`}
                      tabIndex={0}
                      className="group focus-ring-inset"
                    >
                      <TableCell className="relative py-4">
                        <div className="space-y-1.5">
                          <Tag hue={actionHue(rule.action)}>{actionWord(rule.action)}</Tag>
                          <span className="block font-id text-hint text-muted-foreground">
                            {rule.number !== undefined ? `#${rule.number}` : "configured"} ·{" "}
                            {rule.direction || "IN"}
                            {rule.interface ? ` · on ${rule.interface}` : ""}
                          </span>
                          {rule.id && findings.get(rule.id) && (
                            <Tag
                              tone="warning"
                              title={findings.get(rule.id)!.reason}
                              data-testid="rule-finding"
                            >
                              {findings.get(rule.id)!.kind} by #{findings.get(rule.id)!.byNumber}
                            </Tag>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="min-w-40 whitespace-normal">
                        <div className="flex items-center gap-3">
                          <ProductLogo
                            id={portProduct(Number(rule.port))}
                            fallback={rule.port === "22" ? SecureConnection : NetworkDevice}
                            size="sm"
                            className="hidden sm:flex"
                          />
                          <div className="min-w-0 space-y-1">
                            <span className="block text-body font-medium">
                              {rule.service || <Destination to={rule.to} />}
                            </span>
                            {(rule.service || rule.comment) && (
                              <span className="block font-id text-hint break-words text-muted-foreground">
                                {rule.service ? <Destination to={rule.to} /> : rule.comment}
                              </span>
                            )}
                            {rule.service && rule.comment && (
                              <span className="block text-hint text-muted-foreground">
                                {rule.comment}
                              </span>
                            )}
                            {rule.danger && (
                              <span className="block text-hint wrap-anywhere text-destructive">
                                <Warning aria-hidden className="message-mark" />
                                {rule.danger}
                              </span>
                            )}
                          </div>
                        </div>
                      </TableCell>
                      <TableCell>
                        <Address ip={rule.from || "Anywhere"} />
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        <DimActions className="justify-end">
                          {admin && rule.id && <RuleHistoryPopover rule={rule} />}
                          {verbs(rule).map((verb) => (
                            <IconAction
                              key={verb.key}
                              label={verb.label}
                              onClick={verb.run}
                              className={verb.danger ? "text-destructive" : undefined}
                            >
                              <verb.icon />
                            </IconAction>
                          ))}
                        </DimActions>
                      </TableCell>
                    </TableRow>
                  ))}
                  {/* Where a connection goes that no rule above matched:
                        the end of the list the firewall reads, so it is the
                        list's last row rather than a tile a screen away. */}
                  {!filtered && (
                    <TableRow className="hover:bg-transparent">
                      <TableCell className="relative py-4">
                        <div className="space-y-1.5">
                          <Tag hue={actionHue(inbound)}>{actionWord(inbound)}</Tag>
                          <span className="block font-id text-hint text-muted-foreground">
                            default · IN
                          </span>
                        </div>
                      </TableCell>
                      <TableCell className="whitespace-normal">
                        <div className="flex items-center gap-3">
                          <ProductLogo fallback={Shield} size="sm" className="hidden sm:flex" />
                          <div className="min-w-0 space-y-1">
                            <span className="block text-body font-medium">Everything else</span>
                            <span
                              className={cn(
                                "block text-hint",
                                inbound === "allow" ? "text-warning" : "text-muted-foreground",
                              )}
                            >
                              {inbound === "allow"
                                ? "let in: the deny rules above are a blocklist, not a fence"
                                : "a connection no rule above matched"}
                            </span>
                          </div>
                        </div>
                      </TableCell>
                      <TableCell>
                        <span className="text-muted-foreground">Anyone</span>
                      </TableCell>
                      <TableCell />
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            )}
          </PanelBody>
        </Panel>
      )}
    </section>
  )
}

/** The phone action sheet also keeps the unabridged match, warnings and eligibility in reach. */
function PhoneRule({
  rule,
  finding,
  verbs,
  history,
  screen,
  hold,
  limited,
}: {
  rule: FirewallRule
  finding?: FirewallRuleFinding
  verbs: Verb[]
  history: boolean
  screen: boolean
  hold?: string
  limited: boolean
}) {
  const [open, setOpen] = useState<"actions" | "history" | null>(null)
  const source = rule.from || "Anywhere"
  const direction = ruleDirection(rule)
  const port = rule.port ? [rule.port, rule.protocol].filter(Boolean).join("/") : rule.to
  const name = rule.service || rule.comment
  const label =
    rule.number !== undefined ? `rule ${rule.number}` : `configured rule for ${rule.to || source}`
  const historyOpen = open === "history" && history
  const previous = historyOpen ? () => setOpen("actions") : undefined
  const heading = (
    <span className="flex min-w-0 items-baseline gap-1.5 @max-3xs/rows:flex-wrap @max-3xs/rows:gap-y-0">
      {name && name !== port && (
        <span className="min-w-0 truncate @max-3xs/rows:whitespace-normal">{name} ·</span>
      )}
      <span
        className={cn(
          "max-w-full truncate @max-3xs/rows:whitespace-normal",
          rule.port && "shrink-0",
        )}
      >
        <Destination to={port} />
      </span>
    </span>
  )
  return (
    <Row
      data-workspace-item={String(rule.number ?? rule.raw)}
      data-workspace-name={`${rule.to} ${rule.comment ?? ""}`}
      className="h-16 gap-2 py-2 @max-3xs/rows:h-auto @max-3xs/rows:min-h-16"
      title={heading}
      subtitle={
        <>
          {direction} · <span className="font-id">{shortAddress(source, 19)}</span>
          {rule.interface && ` · on ${rule.interface}`}
        </>
      }
      trailing={
        <>
          <span className="flex flex-col items-end gap-0.5 @max-3xs/rows:items-start">
            <Tag hue={actionHue(rule.action)}>{actionWord(rule.action)}</Tag>
            {(rule.danger || finding) && (
              <span
                className={cn("text-hint", rule.danger ? "text-destructive" : "text-warning")}
                data-testid={finding ? "rule-finding" : undefined}
              >
                {rule.danger ? "Sensitive" : finding?.kind}
              </span>
            )}
          </span>
          <IconAction
            data-workspace-primary
            label={`Actions for ${label}`}
            size="icon"
            className="size-11"
            aria-haspopup="dialog"
            onClick={() => setOpen("actions")}
          >
            <MoreHorizontal />
          </IconAction>
          {open && (
            <Modal
              open
              size="sm"
              initialFocus="body"
              onOpenChange={(next) => {
                if (!next) setOpen(null)
              }}
              onBack={previous}
              title={historyOpen ? "Rule history" : heading}
              bodyClassName="scroll-fade space-y-3 p-4"
              footer={
                previous && screen ? undefined : (
                  <Button
                    variant="outline"
                    className="h-11 w-full"
                    onClick={previous ?? (() => setOpen(null))}
                  >
                    {historyOpen ? "Back" : "Done"}
                  </Button>
                )
              }
            >
              {historyOpen ? (
                <RuleHistory rule={rule} />
              ) : (
                <>
                  <div className="space-y-1 text-body wrap-anywhere">
                    <p>
                      {rule.number !== undefined && `#${rule.number} · `}
                      {direction} ·{" "}
                      <Tag hue={actionHue(rule.action)}>{actionWord(rule.action)}</Tag>
                    </p>
                    <p>
                      From <span className="font-id">{source}</span> to{" "}
                      <span className="font-id">{rule.to || port || "Any destination"}</span>
                    </p>
                    {rule.interface && (
                      <p>
                        Interface <span className="font-id">{rule.interface}</span>
                      </p>
                    )}
                    {rule.zone && (
                      <p>
                        Zone <span className="font-id">{rule.zone}</span>
                      </p>
                    )}
                    {rule.comment && <p>{rule.comment}</p>}
                    <p className="font-mono text-hint text-muted-foreground">{rule.raw}</p>
                  </div>
                  {rule.danger && <p className="text-body text-destructive">{rule.danger}</p>}
                  {finding && (
                    <p className="text-body text-warning">
                      {finding.kind} by #{finding.byNumber} · {finding.reason}
                    </p>
                  )}
                  {hold && <p className="text-body text-muted-foreground">{hold}</p>}
                  {limited && (
                    <p className="text-body text-muted-foreground">
                      Removing a rule requires destructive access.
                    </p>
                  )}
                  {(history || verbs.length > 0) && (
                    <div
                      className={cn(
                        GROUP,
                        "flex flex-col divide-y divide-hairline overflow-hidden",
                      )}
                    >
                      {history && (
                        <Button
                          variant="ghost"
                          className="h-11 justify-start rounded-none px-4"
                          onClick={() => setOpen("history")}
                        >
                          Rule history
                        </Button>
                      )}
                      {verbs.map((verb) => (
                        <Button
                          key={verb.key}
                          variant="ghost"
                          className={cn(
                            "h-11 justify-start rounded-none px-4",
                            verb.danger && "text-destructive hover:text-destructive",
                          )}
                          onClick={() => {
                            setOpen(null)
                            verb.run()
                          }}
                        >
                          {verb.label}
                        </Button>
                      ))}
                    </div>
                  )}
                </>
              )}
            </Modal>
          )}
        </>
      }
    />
  )
}
