"use client"

import { useRef } from "react"
import type { SiteSpec } from "@/lib/types"
import { ArrowRight, Code, FolderOpen, Globe } from "@/components/icons"
import { ChoiceCard, ChoiceGrid, ChoiceMark, ProductCard } from "@/components/choice-card"
import { FormNote } from "@/components/form"
import { PRESETS, presetById } from "@/components/proxy/site-presets"
import { Part } from "./fields"

type Kind = SiteSpec["kind"]
const kinds = ["proxy", "static", "php", "redirect"] as const
export const KIND = { proxy: "An app", static: "Files", php: "PHP", redirect: "A redirect" }
const MARK = { proxy: Globe, static: FolderOpen, redirect: ArrowRight, php: Code }

export function KindChoice({ kind, onChoose }: { kind: Kind; onChoose: (kind: Kind) => void }) {
  return (
    <div className="@container/kind">
      <ChoiceGrid
        mode="single"
        label="Site type"
        columns={2}
        className="sm:grid-cols-1 @3xs/kind:grid-cols-2 @xl/kind:grid-cols-4"
      >
        {kinds.map((option) => {
          const Mark = MARK[option]
          return (
            <ChoiceCard
              key={option}
              selected={kind === option}
              onClick={() => onChoose(option)}
              className="min-h-20 justify-center"
            >
              <span className="flex w-full items-center justify-between gap-2">
                <Mark aria-hidden className="size-4 text-muted-foreground" />
                {kind === option && <ChoiceMark />}
              </span>
              <span className="text-body font-medium wrap-anywhere">{KIND[option]}</span>
            </ChoiceCard>
          )
        })}
      </ChoiceGrid>
    </div>
  )
}

/** A starter is optional and can replace the type. Show the matching ones first. */
export function Starters({
  kind,
  preset,
  onChoose,
}: {
  kind: Kind
  preset: string | null
  onChoose: (id: string) => void
}) {
  const note = useRef<HTMLParagraphElement>(null)
  const chosen = presetById(preset)
  const choices = [...PRESETS].sort(
    (a, b) => Number(b.spec.kind === kind) - Number(a.spec.kind === kind),
  )
  return (
    <Part title="Start from">
      <FormNote>
        Continue with your own settings or pick a starter. A starter for another type changes your
        selection above.
      </FormNote>
      <div className="@container/starters">
        <ChoiceGrid
          columns={2}
          className="sm:grid-cols-1 @xl/starters:grid-cols-2 [&_.truncate]:wrap-anywhere [&_.truncate]:whitespace-normal"
        >
          {choices.map((p) => (
            <ProductCard
              key={p.id}
              product={p.product}
              fallback={MARK[p.spec.kind ?? "proxy"]}
              label={p.label}
              detail={p.detail}
              selected={preset === p.id}
              onClick={() => {
                onChoose(p.id)
                requestAnimationFrame(() => note.current?.scrollIntoView({ block: "nearest" }))
              }}
            >
              {p.spec.kind && p.spec.kind !== kind && (
                <span className="text-hint text-muted-foreground">
                  Changes type to {KIND[p.spec.kind]}
                </span>
              )}
            </ProductCard>
          ))}
        </ChoiceGrid>
      </div>
      {chosen?.note && <FormNote ref={note}>{chosen.note}</FormNote>}
    </Part>
  )
}
