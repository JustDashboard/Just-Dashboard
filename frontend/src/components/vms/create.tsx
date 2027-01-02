"use client"

import { useRouter, useSearchParams } from "next/navigation"
import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState } from "react"
import {
  FlowActions,
  FlowHeader,
  FlowPanel,
  FlowPanelBody,
  FlowPanelHeader,
  FlowSteps,
  StickyFlowFooter,
} from "@/components/flow"
import { Layers } from "@/components/icons"
import { LoadingRows } from "@/components/loading"
import { Page } from "@/components/page"
import { ProductLogo } from "@/components/product-logo"
import { Stale } from "@/components/stale"
import { ErrorState, NeedsAdmin, Notice } from "@/components/state"
import { Button } from "@/components/ui/button"
import { Workspace, WorkspaceHelp } from "@/components/workspace/workspace"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import { errorMessage, get, post } from "@/lib/api"
import type { Job, VMCloudChoices, VMInventory, VMProvider } from "@/lib/types"
import { cn } from "@/lib/utils"
import {
  forgetMemoryState,
  forgetSessionState,
  useMemoryState,
  useSessionState,
} from "@/lib/view-state"
import { canCreateVM, creationJobs, matchesVMTarget, providerHref } from "@/lib/vms"
import { creationPlan, newDraft, VM_STEPS, type VMDraft } from "@/lib/vms-create"
import { CloudFields } from "./cloud-fields"
import {
  CloneChoices,
  ImageSource,
  ProviderChoices,
  ProviderLink,
  VMReview,
  VMSettings,
} from "./create-fields"
import { CreationInProgress } from "./creation-jobs"
import { providerLogo, readVMTarget, useVMInventory, useVMJobs } from "./shared"

const BACK = { href: "/vms", label: "Virtual machines" }

export function CreatePage() {
  const { can } = useAuth()
  const admin = can("system.admin")
  const inventory = useVMInventory(admin)
  const jobs = useVMJobs(admin)
  const search = useSearchParams()
  const provider = inventory.data?.providers.find((item) => item.id === search.get("provider"))
  // Libvirt and VirtualBox can still read an individual guest when the
  // bulk state lookup failed. Resolve only the linked, listed source here.
  // Review will independently read it again and bind the resulting token.
  const linked =
    admin &&
    provider?.create === "clone" &&
    (provider.id === "libvirt" || provider.id === "virtualbox") &&
    canCreateVM(provider)
      ? inventory.data?.machines.find(
          (vm) =>
            vm.provider === provider.id && vm.id === search.get("source") && vm.state === "unknown",
        )
      : undefined
  const resolved = usePoll(
    async (signal) => {
      if (!linked) throw new Error("Choose a machine to clone.")
      return readVMTarget({ ...linked, state: "stopped" }, "clone", signal)
    },
    0,
    [linked?.provider, linked?.id, linked?.name, linked?.externalId, linked?.project],
    { enabled: !!linked },
  )
  const refresh = () => {
    inventory.refresh()
    jobs.refresh()
    if (linked) resolved.refresh()
  }
  if (!admin || !inventory.data || (linked && !resolved.data && !resolved.error)) {
    return (
      <Page rise register="flow">
        <FlowHeader back={BACK} question="Create a virtual machine" />
        {!admin ? (
          <NeedsAdmin what="Creating virtual machines" />
        ) : inventory.error ? (
          <ErrorState retryable error={inventory.error} onRetry={refresh} />
        ) : (
          <LoadingRows rows={5} />
        )}
      </Page>
    )
  }
  const source = linked && !resolved.error ? resolved.data : undefined
  const data = inventory.data
  return (
    <CreateFlow
      key={`${provider?.id ?? "providers"}:${provider?.revision ?? ""}`}
      inventory={
        source
          ? { ...data, machines: data.machines.map((vm) => (vm === linked ? source : vm)) }
          : data
      }
      error={inventory.error}
      provider={provider}
      refresh={refresh}
      jobs={jobs}
    />
  )
}

function question(at: number, provider?: VMProvider, installing = false) {
  if (at === 0) return "Which provider should run the VM?"
  if (at === 1) {
    if (provider?.id === "libvirt") return "Which installer or machine should it use?"
    if (provider?.create === "clone") return "Which machine should be cloned?"
    if (provider?.create === "cloud") return "Which cloud resources should it use?"
    return "Which image should it use?"
  }
  if (at === 2)
    return provider?.create === "image" || installing
      ? "How should the machine run?"
      : "What should the machine be called?"
  return "Create this virtual machine?"
}

function stepURL(at: number, provider?: string, source?: string) {
  if (!at || !provider) return "/vms/new"
  const query = new URLSearchParams({ provider, step: VM_STEPS[at].key })
  if (source && at >= 2) query.set("source", source)
  return `/vms/new?${query}`
}

function CreateFlow({
  inventory,
  error,
  provider,
  refresh,
  jobs,
}: {
  inventory: VMInventory
  error?: Error
  provider?: VMProvider
  refresh: () => void
  jobs: ReturnType<typeof useVMJobs>
}) {
  const router = useRouter()
  const search = useSearchParams()
  const id = provider?.id ?? ""
  const key = `vms.new.${id}.${provider?.revision ?? ""}.`
  const [saved, setDraft] = useSessionState(key, newDraft(id))
  // Account-specific selections can include free-form values. Keep them in
  // memory, scoped to this connection, and out of both storage and the URL.
  const [values, setValues] = useMemoryState<Record<string, string>>(key, {})
  const clone = provider?.create === "clone"
  const cloud = provider?.create === "cloud"
  const offered = !!provider && canCreateVM(provider)
  const active = creationJobs(jobs.data, id).find((job) => job.status === "running")
  const choices = usePoll(
    async (signal) => {
      const result = await get<VMCloudChoices>(`${providerHref(id)}/choices`, undefined, signal)
      if (
        !result?.revision ||
        provider?.revision !== result.revision ||
        !Array.isArray(result.fields)
      ) {
        throw new Error("Cloud choices changed. Check the connection and reload them.")
      }
      return result
    },
    0,
    [id, provider?.revision],
    { enabled: offered && cloud && !active },
  )
  const draft = { ...newDraft(id), ...saved }
  if (clone && search.has("source")) draft.source = search.get("source") ?? ""
  const requested = search.get("step")
  const { at, errors, body, source, media } = creationPlan(
    provider,
    inventory.machines,
    draft,
    requested,
    choices.data,
    values,
  )
  // Fetch the clone source once on entry to Review, including a deep link.
  // Inventory polls must never replace the source or token behind that review.
  const checkingSource = at === 3 && !!source && !active
  const checked = usePoll(
    async (signal) => {
      if (!source) throw new Error("Choose a machine to clone.")
      return readVMTarget(source, "clone", signal)
    },
    0,
    [checkingSource, source?.id],
    { enabled: checkingSource },
  )
  const changedSource =
    !!source && !!checked.data && !matchesVMTarget(source, checked.data, "clone")
  const request = source
    ? body && checked.data && !checked.error && !changedSource
      ? { ...body, sourceToken: checked.data.targetToken }
      : undefined
    : body
  const step = VM_STEPS[at]
  const name = question(at, provider, !!media)
  const [attempted, setAttempted] = useState("")
  const [failure, setFailure] = useState("")
  const [pending, setPending] = useState(false)
  const submitting = useRef(false)
  const formId = useId()
  const form = useRef<HTMLFormElement>(null)
  const mounted = useRef(false)
  const heading = useRef<HTMLSpanElement>(null)
  // A step changes in place. After a tall settings form the browser can
  // otherwise keep the scroll position and land below the review summary.
  useLayoutEffect(() => {
    if (at === 0 || history.state?.vmPrevious !== at - 1) return
    const shell = heading.current?.closest<HTMLElement>("[data-workspace-shell-scroll]")
    if (shell) shell.scrollTop = 0
    heading.current?.focus({ preventScroll: true })
  }, [at])
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const refreshAll = () => {
    refresh()
    if (cloud) choices.refresh()
  }

  // A stale deep link can ask for Review after the source has vanished.
  // Stay on the first incomplete step until the operator advances it.
  useEffect(() => {
    if (
      pending ||
      !offered ||
      !requested ||
      requested === step.key ||
      (cloud && !choices.data) ||
      active
    )
      return
    window.history.replaceState(null, "", stepURL(at, id, clone ? draft.source : undefined))
  }, [
    pending,
    offered,
    requested,
    step.key,
    cloud,
    choices.data,
    active,
    at,
    id,
    clone,
    draft.source,
  ])
  const advance = (
    index: number,
    nextProvider = id,
    nextSource = clone ? draft.source : undefined,
  ) => {
    if (pending) return
    setAttempted("")
    setFailure("")
    window.history.pushState({ vmPrevious: at }, "", stepURL(index, nextProvider, nextSource))
  }
  const back = () => {
    if (pending || !at) return
    setAttempted("")
    setFailure("")
    if (window.history.state?.vmPrevious === at - 1) window.history.back()
    else
      window.history.replaceState(null, "", stepURL(at - 1, id, clone ? draft.source : undefined))
  }
  const patch = (next: Partial<VMDraft>) => {
    setDraft({ ...draft, ...next })
    setFailure("")
  }
  const blocked = !!active || (cloud && (!choices.data || !!choices.error))
  const submit = async () => {
    if (submitting.current || !provider || !at || blocked) return
    if (at === 1 && clone) return
    if (at < 3) {
      if (at === 1 ? errors.source : !body) {
        setAttempted(step.key)
        requestAnimationFrame(() =>
          form.current
            ?.querySelector<HTMLElement>('[aria-invalid="true"], [role="alert"]')
            ?.focus(),
        )
      } else advance(at + 1)
      return
    }
    if (!request || !jobs.data || jobs.error || error) return
    const location = window.location.href
    submitting.current = true
    setPending(true)
    setFailure("")
    try {
      const job = await post<Job>(providerHref(provider.id), request)
      if (!job?.id || job.kind !== `vms.create.${provider.id}` || job.target !== request.name)
        throw new Error(
          "Check the provider’s recent jobs before trying again. The server did not return the expected job.",
        )
      forgetSessionState(key)
      forgetMemoryState(key)
      if (mounted.current) {
        refresh()
        if (window.location.href === location)
          router.replace(`${providerHref(provider.id)}?job=${encodeURIComponent(job.id)}`)
        else {
          submitting.current = false
          setPending(false)
        }
      }
    } catch (cause) {
      submitting.current = false
      setPending(false)
      setFailure(errorMessage(cause))
      refresh()
    }
  }

  const fields = provider
    ? { provider, draft, patch, errors: attempted === step.key ? errors : undefined }
    : undefined
  const pickingSource = clone && at === 1
  const canAdvance = at > 0 && !pickingSource && !blocked
  const reviewing = at === 3
  // In landscape a pinned bar can intercept taps on Image alias or Name before the first scroll.
  const imageForm = provider?.create === "image" && (at === 1 || at === 2) && !active
  const Footer = imageForm ? Fragment : StickyFlowFooter
  const direct = search.has("provider") && !offered
  return (
    <Workspace
      key={step.key}
      name="New virtual machine"
      stateKey={`${key}${step.key}`}
      refresh={refreshAll}
      escape={() => {
        if (!at || pending) return false
        back()
        return true
      }}
    >
      <Page rise register="flow" fill="xl" className="max-w-5xl">
        <FlowHeader
          back={BACK}
          question={
            <span ref={heading} tabIndex={-1} className="outline-none">
              {name}
            </span>
          }
          steps={<FlowSteps steps={VM_STEPS} current={at} />}
          actions={<WorkspaceHelp />}
        />
        <FlowPanel
          className={cn(
            "max-sm:-mx-(--page-inset) max-sm:rounded-none max-sm:border-0 max-sm:bg-background max-sm:shadow-none xl:max-h-full xl:min-h-0",
          )}
        >
          {provider && at > 0 && (
            <FlowPanelHeader
              title={
                <span className="flex min-w-0 items-center gap-2">
                  <ProductLogo id={providerLogo(id)} fallback={Layers} size="sm" />
                  {provider.name}
                </span>
              }
              actions={
                pickingSource || (cloud && at === 1) ? (
                  <Button size="sm" variant="outline" onClick={refreshAll}>
                    Refresh
                  </Button>
                ) : undefined
              }
            />
          )}
          <FlowPanelBody className="min-h-0 space-y-4 max-sm:px-(--page-inset) xl:overflow-y-auto">
            {error && (
              <Stale
                form="strip"
                subject="virtual machine inventory"
                error={error}
                onRetry={refresh}
              />
            )}
            {direct && (
              <Notice
                tone="warning"
                title="This provider is unavailable for creation"
                action={provider && <ProviderLink provider={provider} />}
              >
                Check its setup or choose another provider.
              </Notice>
            )}
            {!at ? (
              <ProviderChoices providers={inventory.providers} pick={(id) => advance(1, id)} />
            ) : active && !pending ? (
              <CreationInProgress jobs={[active]} />
            ) : cloud && choices.error ? (
              <ErrorState retryable error={choices.error} onRetry={refreshAll} />
            ) : cloud && !choices.data ? (
              <LoadingRows rows={4} />
            ) : (
              fields &&
              provider && (
                <form
                  key={step.key}
                  id={formId}
                  ref={form}
                  noValidate
                  className="flex min-w-0 flex-col gap-4"
                  onSubmit={(event) => {
                    event.preventDefault()
                    void submit()
                  }}
                >
                  {at === 1 &&
                    (pickingSource ? (
                      <CloneChoices
                        provider={provider}
                        machines={inventory.machines}
                        pick={(source) => {
                          patch({ source })
                          advance(2, id, source)
                        }}
                        refresh={refresh}
                        missing={!!draft.source && !!errors.source}
                      />
                    ) : cloud && choices.data ? (
                      <>
                        <Notice tone="warning" title="This provider charges for cloud resources">
                          {provider.scope}
                        </Notice>
                        <CloudFields
                          fields={choices.data.fields}
                          values={values}
                          onChange={(key, value) =>
                            setValues((prev) => ({ ...prev, [key]: value }))
                          }
                        />
                        {attempted === step.key && errors.source && (
                          <Notice tabIndex={-1} tone="danger" live="alert" title={errors.source} />
                        )}
                      </>
                    ) : (
                      <ImageSource {...fields} />
                    ))}
                  {at === 2 && <VMSettings {...fields} source={source} media={media} />}
                  {checkingSource &&
                    (checked.error ? (
                      <ErrorState
                        retryable
                        what="the source machine"
                        error={checked.error}
                        onRetry={() => {
                          refresh()
                          checked.refresh()
                        }}
                      />
                    ) : changedSource ? (
                      <Notice tone="warning" live="alert" title="The source machine changed">
                        Go back and review the source again before cloning it.
                      </Notice>
                    ) : !checked.data ? (
                      <LoadingRows rows={4} />
                    ) : null)}
                  {reviewing && request && (
                    <VMReview
                      provider={provider}
                      request={request}
                      source={checked.data}
                      media={media}
                      choices={choices.data}
                    />
                  )}
                  {reviewing && jobs.error && (
                    <ErrorState
                      retryable
                      error={jobs.error}
                      what="active creation jobs"
                      onRetry={jobs.refresh}
                    />
                  )}
                  {failure && (
                    <Notice tone="danger" live="alert" title="Could not start creation">
                      {failure}
                    </Notice>
                  )}
                </form>
              )
            )}
          </FlowPanelBody>
          {at > 0 && (
            <Footer>
              <FlowActions
                className="max-sm:px-(--page-inset)"
                secondary={
                  <Button type="button" variant="ghost" onClick={back} disabled={pending}>
                    Back
                  </Button>
                }
                note={reviewing && cloud ? "Charges may begin immediately." : undefined}
              >
                {canAdvance && (
                  <Button
                    type="submit"
                    form={formId}
                    pending={pending || (reviewing && !jobs.data && !jobs.error)}
                    disabled={reviewing && (!request || !!error || !!jobs.error)}
                  >
                    {at === 1 ? "Continue" : at === 2 ? "Review" : "Create VM"}
                  </Button>
                )}
              </FlowActions>
            </Footer>
          )}
        </FlowPanel>
      </Page>
    </Workspace>
  )
}
