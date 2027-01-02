"use client"

import Link from "@/components/link"
import { Bone } from "@/components/bone"
import { ProductGlyph, hasProductLogo, processProduct } from "@/components/product-logo"
import { RowList } from "@/components/row-list"
import { Section } from "@/components/section"
import { Stale } from "@/components/stale"
import { Status } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { cn } from "@/lib/utils"
import type { Layer, LayerFact, LayerId, LayerState } from "@/components/security/overview-model"
import { useRetryFocus } from "@/components/security/retry-focus"

/**
 * The layers between the internet and a shell, and the way to the dashboard,
 * as one table read across: the layer's name (the way to its page), its state
 * as a dot and a word in its tone, and its facts in three aligned columns —
 * what does the work, what it holds now, and whom it lets in.
 *
 * It is what the perimeter picture drew, said as something to scan and press:
 * every figure the picture's nodes carried is in a cell here. A layer whose
 * read is out holds its row with bones at the height its words will have; one
 * that failed says so in amber with Retry; one this reader may not read says
 * who may.
 *
 * Framed: a table, whose frame is the edge of its rows (§2). On a phone each
 * layer is a card of its own, its facts down it and nothing cut.
 */
export function OverviewProtection({
  layers,
  onRetry,
}: {
  layers: Layer[]
  /** Asks a layer's read again, after it failed. */
  onRetry: (id: LayerId) => void
}) {
  // Answered, the row's Retry goes away: the focus goes to the row's name.
  const pressed = useRetryFocus<LayerId>(
    (id) => layers.find((layer) => layer.id === id)?.state.kind !== "failed",
    (id) =>
      [
        ...document.querySelectorAll<HTMLElement>(
          `[data-section="overview-protection"] [data-layer="${id}"] a`,
        ),
      ].find((link) => link.getClientRects().length > 0),
  )
  const retry = (id: LayerId) => {
    pressed(id)
    onRetry(id)
  }
  return (
    // Table or cards by the panel's own width, not the window's: at 820px with
    // the sidebar open the column is 500px, and a five-column table there cut
    // its last column off.
    <div data-section="overview-protection" className="@container/protection min-w-0">
      <Section title="Protection" grouped>
        <div className="hidden @3xl/protection:block">
          <Table aria-label="Protection">
            <TableHeader>
              <TableRow>
                <TableHead className="pl-5">Layer</TableHead>
                <TableHead>State</TableHead>
                <TableHead>Through</TableHead>
                <TableHead>Now</TableHead>
                <TableHead className="pr-5">Open to</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {layers.map((layer) => (
                <TableRow key={layer.id} data-layer={layer.id} data-state={layer.state.kind}>
                  <TableCell className="py-2.5 pl-5 whitespace-nowrap pointer-coarse:py-3">
                    <LayerName layer={layer} />
                  </TableCell>
                  <TableCell className="py-2.5 whitespace-nowrap">
                    <LayerStatus layer={layer} onRetry={retry} />
                  </TableCell>
                  <FactCells state={layer.state} />
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        <RowList aria-label="Protection" className="@3xl/protection:hidden">
          {layers.map((layer) => (
            <li
              key={layer.id}
              data-layer={layer.id}
              data-state={layer.state.kind}
              className="flex min-w-0 flex-col gap-1.5 px-5 py-3"
            >
              <span className="flex min-w-0 items-center justify-between gap-3 @max-3xs/protection:flex-wrap @max-3xs/protection:gap-y-1 @max-3xs/protection:[&_[data-slot=status]]:whitespace-normal">
                <LayerName layer={layer} />
                <LayerStatus layer={layer} onRetry={retry} />
              </span>
              <CardFacts layer={layer} />
            </li>
          ))}
        </RowList>
      </Section>
    </div>
  )
}

function LayerName({ layer }: { layer: Layer }) {
  return (
    <Link
      href={layer.href}
      className="hit-area rounded-sm text-body font-medium text-foreground focus-ring hover:underline pointer-coarse:inline-block pointer-coarse:min-w-11"
    >
      {layer.name}
    </Link>
  )
}

const STATE_WORDS: Record<Exclude<LayerState["kind"], "read">, string> = {
  reading: "reading",
  failed: "unreadable",
  closed: "administrators only",
}

function LayerStatus({ layer, onRetry }: { layer: Layer; onRetry: (id: LayerId) => void }) {
  const { state } = layer
  if (state.kind === "reading") return <Bone className="w-24 text-xs" />
  if (state.kind === "failed")
    return (
      <span className="inline-flex items-center gap-2 @max-3xs/protection:flex-wrap">
        <Status tone="warning" label={STATE_WORDS.failed} />
        {/* Held to the line's height, so the row is the height of every other. */}
        <Button
          size="xs"
          variant="outline"
          className="-my-1"
          aria-label={`Retry ${layer.name}`}
          onClick={() => onRetry(layer.id)}
        >
          Retry
        </Button>
      </span>
    )
  if (state.kind === "closed") return <Status tone="unknown" label={STATE_WORDS.closed} />
  if (state.stale)
    // The last reading, kept rather than blanked, and said to be one: the
    // read after it failed (`Stale`'s title carries why).
    return (
      <span className="inline-flex items-center gap-3">
        <Status tone={state.tone} label={state.word} />
        <Stale error={state.stale} />
      </span>
    )
  return <Status tone={state.tone} label={state.word} />
}

/** The three fact columns of a row, or bones while the layer is read. */
function FactCells({ state }: { state: LayerState }) {
  if (state.kind === "reading")
    return (
      <>
        <TableCell className="py-2.5">
          <Bone className="w-20" />
        </TableCell>
        <TableCell className="py-2.5">
          <Bone className="w-28" />
        </TableCell>
        <TableCell className="py-2.5 pr-5">
          <Bone className="w-24" />
        </TableCell>
      </>
    )
  const read = state.kind === "read" ? state : undefined
  return (
    <>
      <TableCell className="w-1/4 max-w-0 py-2.5">
        <Facts facts={read?.through} />
      </TableCell>
      {/* What it holds now is a few short words and is never cut. */}
      <TableCell className="py-2.5 whitespace-nowrap">
        <Facts facts={read?.now} />
      </TableCell>
      <TableCell className="w-1/4 max-w-0 py-2.5 pr-5">
        <Facts facts={read?.open} />
      </TableCell>
    </>
  )
}

type FactColumn = "through" | "now" | "open"

const COLUMN_LABEL: Record<FactColumn, string> = { through: "Through", now: "Now", open: "Open to" }

/**
 * The fact lines each layer can fill on a phone's card. Intrusion prevention
 * opens nothing, so it has no "Open to". A card waiting for its read, or
 * unreadable with Retry, holds these lines, so the cards are a list whose
 * rows keep their height: an answer that lands late, after the wait or a
 * Retry, takes the lines held for it instead of pushing every card below it
 * down. How many lines an answer fills is not known before it comes (a
 * column can be empty, a long one wraps), so the lines held are the most it
 * fills on one line each, the usual answer of a server that has the layer;
 * a sparser answer can only make its card shorter, once.
 */
const CARD_LINES: Record<LayerId, readonly FactColumn[]> = {
  firewall: ["through", "now", "open"],
  intrusion: ["through", "now"],
  ssh: ["through", "now", "open"],
  access: ["through", "now", "open"],
  "signed-in": ["through", "now", "open"],
  connections: ["through", "now", "open"],
}

const CARD_GRID =
  "grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-hint @max-3xs/protection:grid-cols-1 @max-3xs/protection:gap-y-0.5 @max-3xs/protection:[&>div+div>dt]:mt-1"

/** A card's facts on a phone: each column a line, labelled, wrapping rather than cut. */
function CardFacts({ layer }: { layer: Layer }) {
  const { state } = layer
  // "administrators only" is known before anything is asked and never turns
  // into an answer: nothing is held for one.
  if (state.kind === "closed") return null
  const columns = CARD_LINES[layer.id]
  if (state.kind !== "read")
    return (
      <dl
        aria-hidden
        data-slot="held-facts"
        className={cn(CARD_GRID, state.kind === "failed" && "invisible")}
      >
        {columns.map((column) => (
          <div key={column} className="contents">
            <dt className="text-faint">{COLUMN_LABEL[column]}</dt>
            <dd className="min-w-0">
              {state.kind === "reading" ? <Bone className="w-32 max-w-full" /> : "\u00a0"}
            </dd>
          </div>
        ))}
      </dl>
    )
  const lines = columns
    .map((column) => [COLUMN_LABEL[column], state[column]] as const)
    .filter(([, facts]) => facts.length > 0)
  if (lines.length === 0) return null
  return (
    <dl className={CARD_GRID}>
      {lines.map(([label, facts]) => (
        <div key={label} className="contents">
          <dt className="text-faint">{label}</dt>
          <dd className="min-w-0">
            <Facts facts={facts} wrap />
          </dd>
        </div>
      ))}
    </dl>
  )
}

/**
 * A run of facts in one cell: names, ports and addresses in mono, a port after
 * its colon, a fact that asks for something in its tone, a product's mark
 * before its name. In a table cell it is one line cut at the cell's end, the
 * whole of it in the title; on a card it wraps.
 */
function Facts({ facts, wrap }: { facts: LayerFact[] | undefined; wrap?: boolean }) {
  if (!facts || facts.length === 0) return null
  const words = facts.map((fact) => (fact.port ? `:${fact.text}` : fact.text)).join(", ")
  return (
    <span
      title={wrap ? undefined : words}
      className={cn(
        "flex min-w-0 items-center gap-x-2 gap-y-0.5 text-muted-foreground",
        wrap ? "flex-wrap" : "overflow-hidden whitespace-nowrap",
      )}
    >
      {facts.map((fact, index) => (
        <span key={`${fact.text}-${index}`} className="contents">
          {/* Words are told apart by a dot, as on a line of facts; ports and
              addresses by their own space. */}
          {index > 0 && !fact.mono && !facts[index - 1].mono && (
            <span aria-hidden className="-mx-1 text-faint">
              ·
            </span>
          )}
          <FactWords fact={fact} />
        </span>
      ))}
    </span>
  )
}

function FactWords({ fact }: { fact: LayerFact }) {
  const product = fact.product ?? (fact.process ? processProduct(fact.text) : undefined)
  return (
    <span
      className={cn(
        "inline-flex min-w-0 shrink-0 items-center gap-1 @max-3xs/protection:max-w-full @max-3xs/protection:wrap-anywhere",
        fact.mono && "numeric font-id",
        fact.tone === "danger" && "text-destructive",
        fact.tone === "warning" && "text-warning",
      )}
    >
      {product && hasProductLogo(product) && <ProductGlyph id={product} />}
      {fact.port ? (
        <span className="text-foreground">:{fact.text}</span>
      ) : (
        <span className={cn(fact.mono && !fact.tone && "text-foreground")}>{fact.text}</span>
      )}
    </span>
  )
}
