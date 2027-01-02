"use client"

import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { TextLink } from "@/components/inline-link"
import { useRouter, useSearchParams } from "next/navigation"
import { CloudUpload, Download, Layers, Plus, Rocket, Trash } from "@/components/icons"
import { ApiError, del, get, getText, post } from "@/lib/api"
import { asListed } from "@/lib/current-row"
import { useBelow } from "@/lib/breakpoints"
import { plural, relativeTime } from "@/lib/format"
import { notify } from "@/lib/toast"
import { cn } from "@/lib/utils"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import type {
  BlueprintServiceSummary,
  DeploymentSummary,
  TemplatePreview,
  UserTemplate,
  UserTemplateDetail,
} from "@/lib/types"
import { Fact } from "@/components/fact-line"
import { IdentityHeader } from "@/components/identity-header"
import { NAMES_PAGE } from "@/components/names-page"
import { Page, PageContext } from "@/components/page"
import { PaneBack } from "@/components/phone-panes"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { EmptyNote, ErrorState, Notice } from "@/components/state"
import { Stale } from "@/components/stale"
import { SidePanel } from "@/components/side-panel"
import { Tile } from "@/components/tile"
import { Tag } from "@/components/tag"
import { useConfirm } from "@/components/confirm-dialog"
import { ChoiceCard, ChoiceGrid } from "@/components/choice-card"
import { Disclosure, Field, FormNote } from "@/components/form"
import { LogoGlyph } from "@/components/logo"
import { ProductLogo, imageProduct } from "@/components/product-logo"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Textarea } from "@/components/ui/textarea"
import { VerbActions, VerbMenu, type Verb } from "@/components/verbs"
import { Detail, DetailList } from "@/components/detail-list"
import { ProjectMark } from "@/components/project-mark"
import { useFleet } from "@/components/deploy/use-fleet"
import { TemplatePreviewFacts, TemplateService } from "@/components/deploy/template-preview"
import {
  templateDeployHref,
  templateFilename,
  templateId,
  templateOrigin,
  templateRuns,
  templateUse,
} from "@/components/deploy/templates"
import { saveText } from "@/lib/download"

// Reserve room for a stack's full service list and both actions on touch.
const TEMPLATE_GRID =
  "grid-cols-[repeat(auto-fill,minmax(min(100%,19rem),1fr))] @container/templates"

/** On a phone, choosing a template opens a page in the same history as Back. */
function useTemplateViewer(list: UserTemplate[] | undefined) {
  const phone = useBelow("md")
  const requested = useSearchParams().get("template")
  const selected =
    list?.find((template) => template.id === requested) ?? (phone ? undefined : list?.[0])
  const detail = phone && !!selected
  const page = useRef<HTMLDivElement>(null)
  const place = useRef<{ top: number; id: string } | null>(null)
  // Only a press moves the focus. A link that arrives on a template would
  // focus Back under no finger and open its tooltip over the first row.
  const pressed = useRef(false)
  const choose = (id: string) => {
    const url = new URL(window.location.href)
    url.searchParams.set("template", id)
    if (phone) {
      const shell = page.current?.closest("[data-workspace-shell-scroll]")
      // A tap on the card outside its title opens it without focusing the button.
      place.current = { top: shell?.scrollTop ?? 0, id }
      pressed.current = true
      window.history.pushState({ jdWorkspace: "template" }, "", url)
    } else {
      window.history.replaceState(null, "", url)
    }
  }
  const back = () => {
    if (window.history.state?.jdWorkspace === "template") {
      window.history.back()
      return
    }
    // A direct link has no catalogue entry to go back to.
    const url = new URL(window.location.href)
    url.searchParams.delete("template")
    window.history.replaceState(null, "", url)
  }
  useLayoutEffect(() => {
    const shell = page.current?.closest("[data-workspace-shell-scroll]")
    if (detail) {
      shell?.scrollTo({ top: 0 })
      if (pressed.current)
        page.current
          ?.querySelector<HTMLElement>("[data-template-navigation] button")
          ?.focus({ preventScroll: true })
    } else if (place.current) {
      shell?.scrollTo({ top: place.current.top })
      page.current
        ?.querySelector(`[data-template-id="${CSS.escape(place.current.id)}"]`)
        ?.closest("button")
        ?.focus({ preventScroll: true })
    }
  }, [detail])
  return { page, selected, detail, choose, back }
}

/**
 * Templates: the catalogue's own half, the templates added on this dashboard,
 * which the new-project picker offers under Your templates beside the
 * reviewed built-ins. They are drawn as that picker draws them: a card each,
 * with the product its image is, what it runs and how many deployments use
 * it. Choosing a card opens that template's facts beside the grid, or in
 * its place on a phone: what it was made from, by whom, and each service
 * it runs. A card's own verbs deploy
 * it, export its definition as a file and remove it. A template is added
 * from a pasted Compose file here, from a running deployment's Settings →
 * General (Save as template…), or by importing a definition exported from
 * this or another dashboard.
 */
export function TemplatesPage() {
  const router = useRouter()
  const { can } = useAuth()
  const admin = can("system.admin")
  const templates = usePoll(
    (signal) => get<UserTemplate[]>("/deploy/templates", undefined, signal),
    15000,
    [],
  )
  const fleet = useFleet()
  const [composeOpen, setComposeOpen] = useState(false)
  const [importing, setImporting] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const { confirm, dialog } = useConfirm(templates, templates.data)
  const list = templates.data
  const { page, selected, detail, choose, back } = useTemplateViewer(list)

  const exportTemplate = async (template: UserTemplate) => {
    try {
      const text = await getText(`/deploy/templates/${encodeURIComponent(template.id)}/export`)
      saveText(templateFilename(template.id), text, "application/json")
    } catch (err) {
      notify.error(`Could not export ${template.name}`, err)
    }
  }

  const importFile = async (picked: File) => {
    setImporting(true)
    try {
      let definition: unknown
      try {
        definition = JSON.parse(await picked.text())
      } catch {
        throw new Error(`${picked.name} is not a JSON file.`)
      }
      const created = await post<UserTemplateDetail>("/deploy/templates/import", definition)
      notify.success(`${created.name} imported`, { description: `Saved as ${created.id}.` })
      choose(created.id)
      templates.refresh()
    } catch (err) {
      notify.error("Could not import the template", err)
    } finally {
      setImporting(false)
      if (file.current) file.current.value = ""
    }
  }

  const remove = (row: UserTemplate) =>
    confirm((listed) => {
      const template = asListed(listed, row)
      return {
        title: `Remove ${template.name}`,
        confirmLabel: "Remove template",
        description: (
          <p>
            {template.deployments > 0
              ? `${templateUse(template.deployments)}, and each keeps running and redeploying from its own copy.`
              : "No deployment uses it."}{" "}
            Export it first to reuse it later.
          </p>
        ),
        action: async () => {
          await del(`/deploy/templates/${encodeURIComponent(template.id)}`)
        },
        onDone: () => {
          if (detail) back()
          templates.refresh()
        },
      }
    })

  const verbsFor = (template: UserTemplate): Verb[] => {
    const usable = template.summary.deploymentSupported !== false
    const verbs: Verb[] = [
      {
        key: "export",
        label: "Export as JSON",
        icon: Download,
        // The one verb a reader who cannot deploy has, so it needs no menu.
        inline: !admin,
        run: () => void exportTemplate(template),
      },
    ]
    if (admin) {
      // A template this dashboard cannot deploy offers no way to try.
      if (usable)
        verbs.unshift({
          key: "deploy",
          label: `Deploy ${template.name}`,
          icon: Rocket,
          inline: true,
          run: () => router.push(templateDeployHref(template.id)),
        })
      verbs.push({
        key: "remove",
        label: "Remove template",
        icon: Trash,
        danger: true,
        run: () => remove(template),
      })
    }
    return verbs
  }

  const chooseFile = () => file.current?.click()
  const loading = !list && !templates.error
  const canAdd = admin && Boolean(list?.length)
  const inUse = list?.filter((template) => template.deployments > 0).length ?? 0

  return (
    <Page ref={page}>
      <PageContext title={detail ? selected?.name : "Templates"} />
      {!detail && (
        <IdentityHeader
          slot="panel-header"
          label="About templates"
          title="Templates"
          fallback={Layers}
          oneLine
          loading={loading}
          facts={
            list ? (
              <>
                <Fact>{plural(list.length, "template")}</Fact>
                {inUse > 0 && <Fact>{inUse} in use</Fact>}
              </>
            ) : templates.error ? (
              <Fact className="text-warning">Templates unavailable</Fact>
            ) : undefined
          }
          command={
            canAdd ? (
              <Button
                size="sm"
                aria-label="Add from Compose file"
                onClick={() => setComposeOpen(true)}
              >
                <Plus className="size-3.5" /> Add from Compose file
              </Button>
            ) : (
              admin && loading
            )
          }
          menu={
            canAdd && (
              <VerbMenu
                label="More ways to add a template"
                verbs={[
                  {
                    key: "import",
                    label: "Import a template file",
                    icon: CloudUpload,
                    disabled: importing,
                    run: chooseFile,
                  },
                ]}
              />
            )
          }
        />
      )}
      {list && (
        <Stale
          form="strip"
          error={templates.error}
          subject="your templates"
          onRetry={templates.refresh}
        />
      )}
      <input
        ref={file}
        type="file"
        accept="application/json,.json"
        className="hidden"
        aria-label="Template file to import"
        data-testid="template-import-file"
        onChange={(event) => {
          const picked = event.target.files?.[0]
          if (picked) void importFile(picked)
        }}
      />
      {templates.error && !list ? (
        <ErrorState error={templates.error} what="your templates" onRetry={templates.refresh} />
      ) : (
        <div
          className={cn(
            // Reserve the same card tracks while the catalogue is loading.
            (selected || loading) &&
              "md:grid md:grid-cols-[minmax(0,2fr)_minmax(17rem,1fr)] md:items-start md:gap-6",
          )}
        >
          <div className={detail ? "hidden" : "min-w-0"}>
            {!list ? (
              <ChoiceGrid columns="fill" className={TEMPLATE_GRID} aria-hidden>
                {[0, 1, 2].map((card) => (
                  <Skeleton
                    key={card}
                    className="h-[6.625rem] rounded-choice @max-3xs/templates:min-h-[calc(11rem+2px)] pointer-coarse:h-[7.125rem]"
                  />
                ))}
              </ChoiceGrid>
            ) : list.length === 0 ? (
              admin ? (
                // The empty page is the first question: where it comes from.
                <ChoiceGrid columns={3} className="animate-rise">
                  <ChoiceCard
                    index={0}
                    logo={<ProductLogo id="docker-compose" />}
                    verb="Add a template from a Compose file"
                    title="From a Compose file"
                    description="Paste the YAML for your services."
                    onClick={() => setComposeOpen(true)}
                  />
                  <ChoiceCard
                    index={1}
                    logo={
                      // A project of this server where there is one: it is
                      // what would be saved.
                      fleet.projects[0] ? (
                        <ProjectMark deployment={fleet.projects[0]} />
                      ) : (
                        <ProductLogo fallback={Rocket} />
                      )
                    }
                    verb="Save a deployment as a template"
                    title="From a running deployment"
                    description="Settings → General → Save as template"
                    href="/deploy"
                  />
                  <ChoiceCard
                    index={2}
                    logo={
                      <Tile className="text-foreground">
                        <LogoGlyph className="h-5 w-auto" />
                      </Tile>
                    }
                    verb="Import a template file"
                    title="Import a file"
                    description="Choose an exported JSON template."
                    disabled={importing}
                    onClick={chooseFile}
                  />
                </ChoiceGrid>
              ) : (
                <EmptyNote>No templates</EmptyNote>
              )
            ) : (
              <ChoiceGrid
                columns="fill"
                role="group"
                aria-label="Your templates"
                className={cn(TEMPLATE_GRID, "animate-rise")}
              >
                {list.map((template, index) => (
                  <TemplateCard
                    key={template.id}
                    index={index}
                    template={template}
                    selected={template.id === selected?.id}
                    verbs={verbsFor(template)}
                    onSelect={() => choose(template.id)}
                  />
                ))}
              </ChoiceGrid>
            )}
          </div>
          {selected && (
            <TemplateFacts
              template={selected}
              projects={fleet.projects}
              back={detail ? back : undefined}
              actions={
                detail && (
                  <VerbActions
                    verbs={verbsFor(selected)}
                    menuLabel={`Actions for ${selected.name}`}
                  />
                )
              }
            />
          )}
        </div>
      )}

      <ComposeTemplateSheet
        open={composeOpen}
        onOpenChange={setComposeOpen}
        onSaved={(created) => {
          setComposeOpen(false)
          choose(created.id)
          templates.refresh()
          notify.success(`${created.name} added`, {
            description: "Choose it under Your templates when you deploy something new.",
            action: {
              label: "Deploy",
              onClick: () => router.push(templateDeployHref(created.id)),
            },
          })
        }}
      />
      {dialog}
    </Page>
  )
}

/**
 * One template, as the new-project picker draws one: the product its public
 * image is, its name, what it runs, and in the line under them what kind it
 * is and how many deployments use it. Its verbs are at the end of that line,
 * so deploying is one press from the card.
 * Every card is one height, used or not, deployable or not.
 *
 * Cards rather than the `ChoiceRow` list its siblings draw, on purpose: a
 * press here chooses which template the facts are of, and stays chosen
 * (`selected`, with its check), the way the picker's cards do, where a row
 * opens what it names. A row has no chosen state to show that with.
 */
function TemplateCard({
  template,
  index,
  selected,
  verbs,
  onSelect,
}: {
  template: UserTemplate
  index: number
  selected: boolean
  verbs: Verb[]
  onSelect: () => void
}) {
  const { summary } = template
  const usable = summary.deploymentSupported !== false
  // The faint ink of an untinted tag is for the page's ground; on the chosen
  // card's accent it is a step up, or the caps fail contrast.
  const ink = selected ? "text-muted-foreground" : undefined
  return (
    <ChoiceCard
      index={index}
      className="@max-3xs/templates:min-h-44 @max-3xs/templates:flex-col @max-3xs/templates:items-stretch @max-3xs/templates:gap-1"
      logo={<ProductLogo id={imageProduct(summary.image)} />}
      title={<span data-template-id={template.id}>{template.name}</span>}
      verb={`Show ${template.name}`}
      description={
        <span className="block truncate font-id" title={templateRuns(summary)}>
          {templateRuns(summary)}
        </span>
      }
      trailing={
        <span className="mt-auto flex w-full min-w-0 items-center gap-2 @max-3xs/templates:flex-wrap @max-3xs/templates:gap-1">
          <Tag className={ink}>{summary.sourceKind === "compose" ? "Compose stack" : "Image"}</Tag>
          {usable ? (
            template.deployments > 0 && (
              <span className="numeric truncate text-hint text-muted-foreground">
                Used by {template.deployments}
              </span>
            )
          ) : (
            <Tag tone="warning">Preview only</Tag>
          )}
          <span className="ml-auto flex shrink-0">
            <VerbActions verbs={verbs} menuLabel={`Actions for ${template.name}`} />
          </span>
        </span>
      }
      selected={selected}
      onClick={onSelect}
    />
  )
}

const ROLE_WORD: Record<BlueprintServiceSummary["role"], string> = {
  app: "Application",
  worker: "Worker",
  database: "Database",
  cache: "Cache",
}

/**
 * The chosen template's facts: its id and version, what it was made from and
 * by whom, how many deployments use it (or why this dashboard cannot deploy
 * it), and each service it runs with its image, the one the domain goes to
 * said as public. The card already names it and what it runs; this is the
 * rest.
 */
function TemplateFacts({
  template,
  projects,
  back,
  actions,
}: {
  template: UserTemplate
  projects: DeploymentSummary[]
  back?: () => void
  actions?: React.ReactNode
}) {
  const { summary } = template
  const usable = summary.deploymentSupported !== false
  const from = projects.find((project) => project.id === template.fromDeploymentId)
  const services = summary.services ?? []
  return (
    <Panel
      // Keyed by the template, so choosing another one rises in rather than
      // swapping words under the reader.
      key={template.id}
      data-testid="template-facts"
      aria-label={`Details for ${template.name}`}
      className="animate-rise md:sticky md:top-6"
    >
      {/* On a phone these facts are the whole screen, so this line names the
          page and the page draws no title over it. */}
      <div data-template-navigation="" {...(back && NAMES_PAGE)} className="flex items-start gap-2">
        {back && <PaneBack label="Back to templates" until="md" onClick={back} />}
        <PanelHeader
          title={
            back ? (
              <span className="text-name wrap-anywhere whitespace-normal">{template.name}</span>
            ) : (
              template.name
            )
          }
          actions={actions}
          className="min-w-0 flex-1"
        />
      </div>
      <PanelBody className="space-y-5 wrap-anywhere">
        <DetailList size="body">
          <Detail label="ID" mono>
            {template.id} · v{template.version}
          </Detail>
          <Detail label="Source">
            {template.source === "deployment" && from ? (
              <>
                Saved from{" "}
                <TextLink href={`/deploy/${from.id}`} className="font-medium">
                  {from.name}
                </TextLink>
              </>
            ) : (
              templateOrigin(template)
            )}
          </Detail>
          <Detail label="Added">
            {template.createdBy || "this dashboard"} · {relativeTime(template.createdAt)}
          </Detail>
          <Detail label={usable ? "Usage" : "Unavailable"}>
            <span className={cn(!usable && "text-warning")}>
              {usable
                ? templateUse(template.deployments)
                : summary.unavailableReason || "This dashboard cannot deploy it"}
            </span>
          </Detail>
          {services.length === 0 && (
            <Detail label="Image">
              <span className="font-id">{summary.image}</span> · {summary.memoryMb} MB
            </Detail>
          )}
        </DetailList>
        {services.length > 0 && (
          <ul aria-label="Services" className="min-w-0 space-y-3">
            {services.map((service) => (
              <TemplateService
                key={service.name}
                name={service.name}
                image={service.image}
                role={ROLE_WORD[service.role]}
                isPublic={service.public}
              />
            ))}
          </ul>
        )}
      </PanelBody>
    </Panel>
  )
}

/**
 * The Compose file's form: a name, the file, and the two things the file may
 * not make plain — the service the domain goes to, and the path that says it
 * is up. Check shows what the template will ask before it is added; a
 * refusal is said under the form, in the catalogue's own words.
 */
function ComposeTemplateSheet({
  open,
  onOpenChange,
  onSaved,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaved: (created: UserTemplateDetail) => void
}) {
  const [name, setName] = useState("")
  const [compose, setCompose] = useState("")
  const [publicService, setPublicService] = useState("")
  const [healthPath, setHealthPath] = useState("")
  const [preview, setPreview] = useState<TemplatePreview>()
  const [problem, setProblem] = useState<string>()
  const [busy, setBusy] = useState<"check" | "save">()
  const result = useRef<HTMLDivElement>(null)
  const id = templateId(name)
  const ready = Boolean(id) && compose.trim().length > 0

  // Check lives outside the scrolling work area. Even after a long paste,
  // its answer should appear without taking the keyboard off the command.
  useEffect(() => {
    if (preview || problem) result.current?.scrollIntoView({ block: "nearest" })
  }, [preview, problem])

  const body = (dryRun: boolean) => ({
    name: name.trim(),
    compose,
    publicService: publicService.trim() || undefined,
    healthPath: healthPath.trim() || undefined,
    dryRun: dryRun || undefined,
  })
  const failed = (err: unknown, title: string) => {
    if (err instanceof ApiError && err.status < 500) setProblem(err.message)
    else notify.error(title, err)
  }
  const check = async () => {
    setBusy("check")
    setProblem(undefined)
    try {
      setPreview(await post<TemplatePreview>("/deploy/templates", body(true)))
    } catch (err) {
      setPreview(undefined)
      failed(err, "Could not read the Compose file")
    } finally {
      setBusy(undefined)
    }
  }
  const save = async () => {
    setBusy("save")
    setProblem(undefined)
    try {
      const created = await post<UserTemplateDetail>("/deploy/templates", body(false))
      setName("")
      setCompose("")
      setPublicService("")
      setHealthPath("")
      setPreview(undefined)
      onSaved(created)
    } catch (err) {
      failed(err, "Could not add the template")
    } finally {
      setBusy(undefined)
    }
  }
  // An edit makes the last check's answer stale.
  const edit = (apply: () => void) => {
    apply()
    setPreview(undefined)
    setProblem(undefined)
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      title="Add from Compose file"
      description="Check the Compose file or add it to your templates."
      size="md"
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={Boolean(busy)}>
            Cancel
          </Button>
          <Button
            variant="outline"
            pending={busy === "check"}
            disabled={!ready || Boolean(busy)}
            onClick={() => void check()}
          >
            Check
          </Button>
          <Button
            pending={busy === "save"}
            disabled={!ready || Boolean(busy) || preview?.exists}
            onClick={() => void save()}
          >
            Add template
          </Button>
        </>
      }
    >
      <div className="min-w-0 space-y-4 wrap-anywhere">
        <Field
          label="Name"
          htmlFor="template-name"
          hint={id && `Saved as ${id}`}
          error={name && !id && "Include a letter (a–z) or a number."}
        >
          <Input
            id="template-name"
            readOnly={Boolean(busy)}
            required
            value={name}
            onChange={(event) => edit(() => setName(event.target.value))}
            autoComplete="off"
            maxLength={80}
          />
        </Field>
        <Field
          label="Compose file"
          htmlFor="template-compose"
          info="Use published images. For a stack, include a healthcheck on every service. Publish or expose a port for the domain."
        >
          <Textarea
            id="template-compose"
            readOnly={Boolean(busy)}
            required
            value={compose}
            onChange={(event) => edit(() => setCompose(event.target.value))}
            rows={8}
            spellCheck={false}
            className="max-h-64 min-h-40 font-mono text-body"
            placeholder={'services:\n  web:\n    image: nginx:1.27-alpine\n    ports: ["80:80"]'}
          />
        </Field>
        <Disclosure
          quiet
          summary="Public service and health path"
          facts={[publicService, healthPath].filter(Boolean).join(" · ")}
        >
          <div className="grid min-w-0 gap-4 sm:grid-cols-2">
            <Field
              label="Public service"
              htmlFor="template-public"
              hint="Choose which service receives traffic."
            >
              <Input
                id="template-public"
                readOnly={Boolean(busy)}
                placeholder="Auto-detect"
                value={publicService}
                onChange={(event) => edit(() => setPublicService(event.target.value))}
                autoComplete="off"
                spellCheck={false}
                className="font-id"
              />
            </Field>
            <Field
              label="Health path"
              htmlFor="template-health"
              hint="Leave blank to check the port."
            >
              <Input
                id="template-health"
                readOnly={Boolean(busy)}
                value={healthPath}
                onChange={(event) => edit(() => setHealthPath(event.target.value))}
                autoComplete="off"
                spellCheck={false}
                placeholder="/health"
                className="font-id"
              />
            </Field>
          </div>
        </Disclosure>
        {(problem || preview) && (
          <div ref={result} className="min-w-0 scroll-my-4 space-y-4">
            {problem && (
              <Notice tone="danger" live="alert" title="Cannot add this template">
                {problem}
              </Notice>
            )}
            {preview?.exists && (
              <Notice tone="warning" live="alert" title={`${preview.definition.id} already exists`}>
                Choose a different name.
              </Notice>
            )}
            {preview && (
              <div role="status">
                <TemplatePreviewFacts definition={preview.definition} />
              </div>
            )}
          </div>
        )}
        {!preview && !problem && (
          <FormNote>Check previews the template without saving it.</FormNote>
        )}
      </div>
    </SidePanel>
  )
}
