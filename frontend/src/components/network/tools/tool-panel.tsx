"use client"

import { useEffect, useRef } from "react"
import { TextLink } from "@/components/inline-link"
import { Play } from "@/components/icons"
import { cn } from "@/lib/utils"
import { Field } from "@/components/form"
import { ErrorState } from "@/components/state"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectItem } from "@/components/ui/select"
import type { ToolDef } from "./tool-defs"
import { useToolRun, type ToolPrefill } from "./use-tool-run"
import { ToolResult } from "./tool-result"
import { SaveDiagnosticRun, SaveHeldResult } from "./save-run"
import { SSHTrustActions } from "./ssh-trust"
import { WakeDevices } from "./wake-devices"
import { WatchProbeButton } from "@/components/network/watched-probes"
import { ToolEmpty, ToolHead } from "./tool-frame"
import { exampleTarget } from "./tool-links"

/** Each tool retains its inputs, result and request while another tool is selected. */
export function ToolPanel({
  def,
  hue,
  prefill,
  active = true,
}: {
  def: ToolDef
  /** The hue of the tool's group in the rail, which its marks wear. */
  hue?: string
  prefill?: ToolPrefill
  /** Hidden tools stay mounted; only the one in view reads its saved references. */
  active?: boolean
}) {
  const t = useToolRun(def, prefill)
  const base = `tool-${def.key}`
  const targetRef = useRef<HTMLInputElement>(null)

  // A block that was arrived at from another page takes the focus, so the
  // press that runs it is the next thing that happens.
  useEffect(() => {
    if (prefill?.target) targetRef.current?.focus()
  }, [prefill?.target])

  return (
    <div className={cn("min-w-0 space-y-5", prefill?.target && "animate-rise")}>
      <ToolHead
        tool={def.key}
        hue={hue}
        label={def.label}
        hint={def.hint}
        outward={def.outward}
        actions={
          (t.result || t.error || t.past.length > 0) && (
            <Button size="sm" variant="ghost" onClick={t.clear} disabled={t.busy}>
              Clear
            </Button>
          )
        }
      />
      <div className="min-w-0 space-y-2.5">
        {/* Only the tool in view has its fields in the page: its inputs live in
            `useToolRun`, so nothing is lost, and twenty-six hidden forms no
            longer answer to "Port" beside the one on screen. */}
        {active && (
          <div className="flex min-w-0 flex-wrap items-end gap-3 @max-3xs/tools:compact-toolbar">
            {def.needsTarget && (
              <Field
                label={def.targetLabel ?? "Target"}
                htmlFor={`${base}-target`}
                className={cn(
                  "min-w-[min(12rem,100%)] flex-1",
                  def.verify && "@max-md/tools:basis-full",
                )}
              >
                <Input
                  ref={targetRef}
                  id={`${base}-target`}
                  aria-label={def.targetLabel ?? "Target"}
                  value={t.target}
                  onChange={(e) => t.setTarget(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && t.canRun && t.run()}
                  placeholder={def.targetPlaceholder ?? "example.com or 203.0.113.9"}
                  className="font-mono"
                />
              </Field>
            )}
            {def.recordOptions && (
              <Field label="Record type">
                <Select
                  value={t.record}
                  onValueChange={t.setRecord}
                  className="w-24"
                  aria-label="Record type"
                >
                  {def.recordOptions.map((r) => (
                    <SelectItem key={r} value={r}>
                      {r}
                    </SelectItem>
                  ))}
                </Select>
              </Field>
            )}
            {def.optionOptions && (
              <Field label={def.optionLabel ?? "Option"}>
                <Select
                  value={t.option}
                  onValueChange={t.setOption}
                  className="w-28"
                  aria-label={def.optionLabel ?? "Option"}
                >
                  {def.optionOptions.map((o) => (
                    <SelectItem key={o.value} value={o.value}>
                      {o.label}
                    </SelectItem>
                  ))}
                </Select>
              </Field>
            )}
            {def.optionPlaceholder && (
              <Field
                label={def.optionLabel ?? "Option"}
                htmlFor={`${base}-option`}
                className="min-w-0 flex-1"
              >
                <Input
                  id={`${base}-option`}
                  value={t.option}
                  onChange={(event) => t.setOption(event.target.value)}
                  onKeyDown={(event) => event.key === "Enter" && t.canRun && t.run()}
                  placeholder={def.optionPlaceholder}
                  className="w-full font-mono"
                />
              </Field>
            )}
            {def.needsPort && (
              <Field label={def.portLabel ?? "Port"} htmlFor={`${base}-port`} error={t.portError}>
                <Input
                  id={`${base}-port`}
                  aria-label="Port"
                  aria-invalid={Boolean(t.portError)}
                  value={t.port}
                  inputMode="numeric"
                  onChange={(e) => t.setPort(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && t.canRun && t.run()}
                  placeholder={def.portOptional ? "optional" : "port"}
                  className="w-24 font-mono"
                />
              </Field>
            )}
            {def.verify && (
              <fieldset className="flex min-w-0 basis-full flex-wrap items-start gap-3 border-t border-hairline pt-2">
                <legend className="pr-2 text-hint text-muted-foreground">
                  Optional wake verification
                </legend>
                <Field
                  label="Verify address"
                  htmlFor={`${base}-verify`}
                  error={t.verifyError}
                  className="min-w-[min(10rem,100%)] flex-1"
                >
                  <Input
                    id={`${base}-verify`}
                    value={t.verify}
                    onChange={(event) => t.setVerify(event.target.value)}
                    onKeyDown={(event) => event.key === "Enter" && t.canRun && t.run()}
                    placeholder="192.168.1.50"
                    aria-invalid={Boolean(t.verifyError)}
                    className="w-full font-mono"
                  />
                </Field>
                <Field label="Verify TCP port" htmlFor={`${base}-verify-port`}>
                  <Input
                    id={`${base}-verify-port`}
                    value={t.verifyPort}
                    inputMode="numeric"
                    onChange={(event) => t.setVerifyPort(event.target.value)}
                    onKeyDown={(event) => event.key === "Enter" && t.canRun && t.run()}
                    placeholder="ICMP"
                    className="w-24 font-mono"
                  />
                </Field>
              </fieldset>
            )}
            {def.verify && t.request.target && t.request.option && (
              <p className="min-w-0 basis-full text-hint wrap-anywhere text-muted-foreground">
                Send one packet to {t.deviceName && <strong>{t.deviceName} </strong>}
                <span className="font-mono">{t.request.target}</span> on this server’s LAN through{" "}
                <span className="font-mono">{t.request.option}</span>.
              </p>
            )}
            {def.key === "capture" && (
              <p className="min-w-0 basis-full text-hint text-muted-foreground">
                Summaries can include sensitive decoded fields. No payload dump or capture file is
                kept. <TextLink href="/network/captures">Retained captures</TextLink>
              </p>
            )}
            <div
              className={cn(
                "flex min-w-0 flex-wrap items-center gap-2",
                def.key === "capture" && "basis-full gap-x-3",
              )}
            >
              {def.key === "capture" && (
                <span className="mr-auto text-hint text-muted-foreground @max-xl/tools:basis-full">
                  Up to 50 packets or 15 seconds · 96 bytes per packet
                </span>
              )}
              <Button onClick={t.run} disabled={t.busy || !t.canRun} pending={t.busy}>
                {/* A glyph for the spinner to stand in for: the button keeps its
                  width while the probe is out, and the row does not move. */}
                <Play />
                Run
              </Button>
              <SaveDiagnosticRun
                request={t.request}
                label={def.label}
                disabled={t.busy || !t.canRun}
              />
            </div>
          </div>
        )}

        {t.error && <ErrorState error={t.error} />}

        {!t.result && (
          <div className="pt-3">
            <ToolEmpty
              tool={def.key}
              hue={hue}
              sentence={`${def.hint}.${def.outward ? " It tests access from this server, not what an outside visitor can reach." : ""}`}
              busy={t.busy}
              example={def.needsTarget ? exampleTarget(def.targetPlaceholder) : undefined}
              onExample={() => {
                t.setTarget(exampleTarget(def.targetPlaceholder) ?? "")
                targetRef.current?.focus()
              }}
            />
          </div>
        )}
        {t.result && (
          <div className="space-y-3 pt-5">
            <ToolResult
              result={t.result}
              successLabel={def.key === "wol" ? "packet sent" : undefined}
            />
            {t.result.resultId && (
              <SaveHeldResult
                key={t.result.resultId}
                resultId={t.result.resultId}
                label={def.label}
                target={t.result.target}
              />
            )}
          </div>
        )}

        {def.key === "ssh" && (
          <SSHTrustActions target={t.target} port={Number(t.port) || 22} scan={t.result} />
        )}
        {def.key === "port" && t.result && Number(t.port) > 0 && (
          <WatchProbeButton target={t.target.trim()} port={Number(t.port)} />
        )}
        {def.key === "wol" && active && <WakeDevices run={t} />}

        {t.past.length > 0 && (
          // Each earlier run is a command — it brings that run back — so it is
          // the shared xs button rather than a chip drawn by hand: 24px under a
          // mouse, 32 drawn and 44 pressed under a finger, with the shared
          // focus ring. Under a finger the wrapped lines stand 12px apart, so
          // no two press boxes overlap.
          <div
            data-slot="tool-earlier"
            className="flex flex-wrap items-center gap-1.5 pointer-coarse:gap-y-3"
          >
            <span className="eyebrow">earlier</span>
            {/* By position: two runs of one target can take the same time. */}
            {t.past.map((p, index) => (
              <Button
                key={index}
                size="xs"
                variant="outline"
                onClick={() => t.restore(p)}
                className="gap-1 font-mono font-normal text-muted-foreground hover:text-foreground"
              >
                <span className={p.ok ? "text-success" : "text-destructive"}>
                  {p.ok ? "✓" : "✗"}
                </span>
                {p.target} · {p.duration}
              </Button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
