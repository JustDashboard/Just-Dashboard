"use client"

import { Panel, PanelBody } from "@/components/panel"
import { INLINE_LINK } from "@/components/inline-link"
import { FormFact, FormFacts } from "@/components/form"
import Link from "@/components/link"
import { FindingList } from "@/components/finding-list"
import { findingNavigation } from "@/lib/finding-destinations"
import { Detail, DetailList } from "@/components/detail-list"
import { StatusDot } from "@/components/status-dot"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import {
  basisLabel,
  formatMetric,
  stageTone,
  type DiagnosticResult,
  type ProbeTable,
} from "@/lib/network/diagnostics"
import { MonoValue } from "@/components/wire/mono-value"

/**
 * The structured half of a diagnostic: the stages it went through, what it
 * found and who acts on it, the facts with what each rests on, its tables and
 * numbers, and where to go next. The same renderer serves a quick run and a
 * saved one, so the two never read differently.
 */
export function ProbeEvidence({ result }: { result: DiagnosticResult }) {
  return (
    <div className="min-w-0 space-y-5">
      {result.summary && <p className="text-body">{result.summary}</p>}

      {Boolean(result.stages?.length) && (
        <section aria-label="Checks" className="space-y-2">
          <h3 className="eyebrow">Checks</h3>
          <ol className="divide-y divide-hairline">
            {result.stages!.map((stage) => (
              <li
                key={stage.id}
                data-status={stage.status}
                className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5 py-1.5"
              >
                <span className="flex min-w-0 flex-wrap items-center gap-2 wrap-anywhere">
                  <StatusDot tone={stageTone(stage.status)} />
                  <span className="text-body font-medium">{stage.label}</span>
                  <span className="text-hint text-muted-foreground">{stage.status}</span>
                </span>
                {stage.detail && (
                  <span className="min-w-0 flex-1 basis-44 text-hint wrap-anywhere text-muted-foreground">
                    {stage.detail}
                  </span>
                )}
                {stage.duration && (
                  <span className="numeric text-hint text-muted-foreground">{stage.duration}</span>
                )}
              </li>
            ))}
          </ol>
        </section>
      )}

      {Boolean(result.findings?.length) && (
        <section aria-label="Findings" className="space-y-2">
          <h3 className="eyebrow">Findings</h3>
          <FindingList
            findings={result.findings!.map((finding) => ({
              id: finding.id,
              level: finding.level,
              title: finding.title,
              detail: finding.detail,
              advice: finding.action,
              meta: finding.owner,
              action: finding.href ? findingNavigation(finding.href) : undefined,
            }))}
          />
        </section>
      )}

      {Boolean(result.metrics?.length) && (
        <FormFacts className="text-xs" aria-label="Measurements">
          {result.metrics!.map((metric) => (
            <FormFact key={metric.key} label={metric.label}>
              <span className="numeric">{formatMetric(metric)}</span>
            </FormFact>
          ))}
        </FormFacts>
      )}

      {Boolean(result.facts?.length) && (
        <DetailList aria-label="Facts">
          {result.facts!.map((fact, index) => (
            <Detail key={`${index}:${fact.label}`} label={fact.label}>
              <span className="break-words">{fact.value}</span>
              {fact.basis && (
                <Tag className="ml-1.5 align-middle" title="How this value was obtained">
                  {basisLabel(fact.basis)}
                </Tag>
              )}
            </Detail>
          ))}
        </DetailList>
      )}

      {result.tables?.map((table) =>
        result.tool === "dnsauth" &&
        ((table.id === "delegation" && table.columns.length === 4) ||
          (table.id === "authorities" && table.columns.length === 6)) &&
        !table.rowLinks?.some(Boolean) ? (
          <AuthorityReadings key={table.id} table={table} />
        ) : (
          <section key={table.id} aria-label={table.title} className="min-w-0 space-y-2">
            <h3 className="eyebrow">{table.title}</h3>
            <Panel framed>
              <PanelBody flush>
                <Table containerClassName="max-h-80">
                  <TableHeader>
                    <TableRow>
                      {table.columns.map((column) => (
                        <TableHead key={column}>{column}</TableHead>
                      ))}
                      {table.rowLinks?.some(Boolean) && (
                        <TableHead>
                          <span className="sr-only">Open</span>
                        </TableHead>
                      )}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {table.rows.map((row, index) => (
                      <TableRow key={index}>
                        {row.map((cell, column) => (
                          <TableCell
                            key={column}
                            className="max-w-[24rem] font-id wrap-anywhere whitespace-normal"
                          >
                            <MonoValue value={cell} />
                          </TableCell>
                        ))}
                        {table.rowLinks?.some(Boolean) && (
                          <TableCell>
                            {table.rowLinks[index] && (
                              <Link
                                href={table.rowLinks[index]}
                                className={INLINE_LINK}
                                aria-label={`Open ${row[0]} ${row[1] ?? ""}`.trim()}
                              >
                                Open
                              </Link>
                            )}
                          </TableCell>
                        )}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </PanelBody>
            </Panel>
            {table.note && <p className="text-hint text-muted-foreground">{table.note}</p>}
          </section>
        ),
      )}

      {Boolean(result.links?.length) && (
        <div className="flex flex-wrap gap-2" aria-label="Next steps">
          {result.links!.map((link) => (
            <Button key={link.href + link.label} asChild size="sm" variant="outline">
              <Link href={link.href}>{link.label}</Link>
            </Button>
          ))}
        </div>
      )}

      {Boolean(result.limitations?.length) && (
        <ul className="space-y-1" aria-label="Limits of this evidence">
          {result.limitations!.map((line) => (
            <li key={line} className="text-hint text-muted-foreground">
              {line}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** The parent reports a delegation and glue independently. A matching NS row alone cannot vouch for either address. */
function AuthorityReadings({ table }: { table: ProbeTable }) {
  const groups =
    table.id === "delegation"
      ? [
          { title: table.title, fields: [2] },
          { title: "Glue records", fields: [3, 1] },
        ]
      : [{ title: table.title, fields: [1, 2, 3, 4, 5] }]
  return (
    <>
      {groups.map((group) => (
        <section key={group.title} aria-label={group.title} className="min-w-0 space-y-2">
          <h3 className="eyebrow">{group.title}</h3>
          {table.rows.length === 0 && (
            <p className="text-hint text-muted-foreground">No observations returned.</p>
          )}
          <ul className="max-h-80 divide-y divide-hairline overflow-y-auto">
            {table.rows.map((row, index) => (
              <li
                key={index}
                className="flex min-w-0 flex-wrap gap-x-4 gap-y-1 py-2 text-hint wrap-anywhere"
              >
                <span className="min-w-0 basis-44 font-id">{row[0]}</span>
                <dl className="flex min-w-0 flex-1 basis-44 flex-wrap gap-x-4 gap-y-1">
                  {group.fields.map((column) => (
                    <div key={column} className="min-w-0">
                      <dt className="text-muted-foreground">{table.columns[column]}</dt>
                      <dd>{row[column] || "Unknown"}</dd>
                    </div>
                  ))}
                </dl>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {table.note && <p className="text-hint text-muted-foreground">{table.note}</p>}
    </>
  )
}
