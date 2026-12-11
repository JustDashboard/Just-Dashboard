"use client"

import { useEffect, useRef, useState } from "react"
import { Slash, UserMinus, UserPlus, Users } from "@/components/icons"
import { Field } from "@/components/form"
import { ForgeFace } from "@/components/git/marks"
import { Modal } from "@/components/modal"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { Row, RowList, RowsSkeleton } from "@/components/row-list"
import { EmptyNote, ErrorState } from "@/components/state"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { VerbMenu, type VerbSpec } from "@/components/verbs"
import {
  accessSummary,
  grantWords,
  installationWords,
  roleWord,
} from "@/components/github/repo/model"
import { AbilityButton, Blocked, useActReason, useRepo } from "@/components/github/repo/shared"
import { usePoll } from "@/hooks/use-poll"
import { del, errorMessage, get, put } from "@/lib/api"
import { useNow } from "@/hooks/use-now"
import { ago, plural } from "@/lib/format"
import { notify } from "@/lib/toast"
import type {
  GitHubCollaborator,
  GitHubCollaboratorResult,
  GitHubCollaboratorRole,
  GitHubCollaborators,
  GitHubInvitation,
} from "@/lib/github-types"

const ROLES: { value: GitHubCollaboratorRole; label: string }[] = [
  { value: "read", label: "Read" },
  { value: "triage", label: "Triage" },
  { value: "write", label: "Write" },
  { value: "maintain", label: "Maintain" },
  { value: "admin", label: "Admin" },
]

/** GitHub says `pull`/`push` in some answers and `read`/`write` in others. */
function roleOf(role: string): GitHubCollaboratorRole | undefined {
  const value = role === "pull" ? "read" : role === "push" ? "write" : role
  return ROLES.find((r) => r.value === value)?.value
}

/**
 * Both columns' heads stand one height, the height of a head with its verb,
 * so the hairlines under You and Collaborators meet whether Invite is drawn.
 */
const HEAD = "group-data-[plain]/panel:min-h-11"

/** A one-line answer in a section's place, on the section's edge rather than centred. */
const NOTE = "px-0 py-3 text-left"

/**
 * Who reaches the repository and how far, you first: your role, what the
 * App lets this dashboard do here, and only the acts held back, each with
 * its reason (the same reasons the controls carry as tooltips, here in one
 * place, on a touch screen too). Then the collaborators and the invitations
 * GitHub shows, beside it on a wide desk.
 */
export function RepoAccess() {
  return (
    <div
      data-slot="github-access"
      className="grid min-w-0 gap-8 pb-6 lg:grid-cols-2 lg:items-start lg:gap-12"
    >
      <AccessYou />
      <AccessPeople />
    </div>
  )
}

function AccessYou() {
  const { repo, controlReason, destructiveReason } = useRepo()
  const { sentence, held } = accessSummary(repo.can, { controlReason, destructiveReason })
  const grant = grantWords(repo.installation.permissions)
  return (
    <Panel plain aria-label="You">
      <PanelHeader title="You" count={roleWord(repo.role)} className={HEAD} />
      <PanelBody flush className="flex min-w-0 flex-col gap-3 pt-3">
        <p className="text-body" data-slot="github-access-allowed">
          {sentence}
        </p>
        <p className="text-hint text-muted-foreground">
          {installationWords(repo.installation)}
          {grant && <> The App may {grant}.</>}{" "}
          {repo.installation.settingsUrl && (
            <a
              href={repo.installation.settingsUrl}
              rel="noopener noreferrer"
              className="font-medium text-brand hover:underline"
            >
              Change what the App reaches on GitHub
            </a>
          )}
        </p>
        {held.length > 0 && (
          <RowList data-slot="github-abilities" aria-label="Held">
            {held.map((item) => (
              <Row
                key={item.key}
                data-ability={item.key}
                leading={
                  <Slash aria-label="not allowed" className="size-4 text-muted-foreground" />
                }
                title={item.words}
                subtitle={
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span data-slot="github-ability-reason">{item.reason}</span>
                    </TooltipTrigger>
                    <TooltipContent className="max-w-xs">{item.reason}</TooltipContent>
                  </Tooltip>
                }
              />
            ))}
          </RowList>
        )}
      </PanelBody>
    </Panel>
  )
}

/**
 * The collaborators and the invitations. Where GitHub would not list them
 * (it needs push access or more), its sentence is the section's whole
 * answer. Roles, removing someone, inviting and cancelling an invitation are
 * offered only where the repository may be administered from here.
 */
function AccessPeople() {
  const { repo, path, confirm, round } = useRepo()
  const read = usePoll(
    (signal) => get<GitHubCollaborators>(path("/collaborators"), undefined, signal),
    0,
    [repo.fullName],
  )
  // The page's Refresh reads the people again, keeping the rows up meanwhile.
  const { refresh } = read
  const seen = useRef(round)
  useEffect(() => {
    if (seen.current === round) return
    seen.current = round
    refresh()
  }, [round, refresh])
  const [inviting, setInviting] = useState(false)
  const data = read.data

  const remove = (person: GitHubCollaborator) =>
    confirm({
      title: `Remove ${person.login}`,
      confirmLabel: "Remove",
      subject: {
        mark: <ForgeFace login={person.login} provider="github" />,
        name: person.login,
      },
      description: (
        <p>
          {person.login} loses their access to {repo.fullName}. Access through an organisation or a
          team stays.
        </p>
      ),
      action: async () => {
        await del(path(`/collaborators/${encodeURIComponent(person.login)}`))
        read.refresh()
      },
    })
  const cancel = (invitation: GitHubInvitation) =>
    confirm({
      title: `Cancel the invitation to ${invitation.invitee}`,
      confirmLabel: "Cancel invitation",
      description: <p>The invitation stops working. They can be invited again.</p>,
      action: async () => {
        await del(path(`/invitations/${invitation.id}`))
        read.refresh()
      },
    })

  const unreadable = data && !data.readable
  return (
    <div className="flex min-w-0 flex-col gap-8">
      <Panel plain aria-label="Collaborators">
        <PanelHeader
          title="Collaborators"
          className={HEAD}
          count={data?.readable ? plural(data.collaborators.length, "person", "people") : undefined}
          actions={
            data?.readable && (
              <AbilityButton
                ability="administer"
                size="sm"
                variant="outline"
                onClick={() => setInviting(true)}
              >
                <UserPlus className="size-3.5" />
                Invite
              </AbilityButton>
            )
          }
        />
        <PanelBody flush>
          {!data ? (
            read.error ? (
              <ErrorState error={read.error} onRetry={read.refresh} retryable />
            ) : (
              <RowsSkeleton rows={2} subtitle={false} />
            )
          ) : unreadable ? (
            <EmptyNote data-slot="github-collaborators-unreadable" className={NOTE}>
              {data.message ??
                "GitHub lists collaborators only to people with push access or more."}
            </EmptyNote>
          ) : data.collaborators.length === 0 ? (
            <EmptyNote className={NOTE}>Nobody besides the owner.</EmptyNote>
          ) : (
            <RowList data-slot="github-collaborators">
              {data.collaborators.map((person) => (
                <PersonRow
                  key={person.login}
                  person={person}
                  onChanged={read.refresh}
                  onRemove={() => remove(person)}
                />
              ))}
            </RowList>
          )}
        </PanelBody>
      </Panel>

      {data?.invitationsReadable && data.invitations.length > 0 && (
        <Invitations invitations={data.invitations} onCancel={cancel} />
      )}

      {inviting && (
        <InviteDialog
          onClose={() => setInviting(false)}
          onInvited={() => {
            setInviting(false)
            read.refresh()
          }}
        />
      )}
    </div>
  )
}

/**
 * One collaborator at one height: the role as a select where you may
 * administer and as a word otherwise, and the rest behind the row's `⋯`.
 */
function PersonRow({
  person,
  onChanged,
  onRemove,
}: {
  person: GitHubCollaborator
  onChanged: () => void
  onRemove: () => void
}) {
  const { path } = useRepo()
  const manage = !useActReason("administer")
  const removeReason = useActReason("administer", { destructive: true })
  const role = roleOf(person.role)
  const setRole = async (next: GitHubCollaboratorRole) => {
    try {
      await put<GitHubCollaboratorResult>(
        path(`/collaborators/${encodeURIComponent(person.login)}`),
        { role: next },
      )
      notify.success(`${person.login} now has ${next}`)
      onChanged()
    } catch (err) {
      notify.error(`GitHub did not change ${person.login}'s role`, err)
    }
  }
  const verbs: VerbSpec[] = [
    {
      key: "open",
      label: "Open on GitHub",
      icon: Users,
      href: `https://github.com/${encodeURIComponent(person.login)}`,
    },
  ]
  if (manage) {
    verbs.push({
      key: "remove",
      label: "Remove",
      icon: UserMinus,
      danger: true,
      run: onRemove,
      disabled: Boolean(removeReason),
      reason: removeReason,
    })
  }
  return (
    <Row
      data-login={person.login}
      leading={<ForgeFace login={person.login} provider="github" />}
      title={
        <span className="inline-flex max-w-full min-w-0 items-center gap-2">
          <span className="truncate">{person.login}</span>
          {person.type === "Bot" && <Tag>bot</Tag>}
        </span>
      }
      trailing={
        <>
          {manage && role ? (
            <Select
              value={role}
              onValueChange={(next) => void setRole(next as GitHubCollaboratorRole)}
            >
              <SelectTrigger aria-label={`Role of ${person.login}`} size="sm" className="w-28">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ROLES.map((r) => (
                  <SelectItem key={r.value} value={r.value}>
                    {r.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <span className="text-hint text-muted-foreground">
              {ROLES.find((r) => r.value === role)?.label ?? person.role}
            </span>
          )}
          <VerbMenu verbs={verbs} label={`More actions for ${person.login}`} />
        </>
      }
    />
  )
}

function Invitations({
  invitations,
  onCancel,
}: {
  invitations: GitHubInvitation[]
  onCancel: (invitation: GitHubInvitation) => void
}) {
  const manage = !useActReason("administer")
  const cancelReason = useActReason("administer", { destructive: true })
  const now = useNow(60_000)
  return (
    <Panel plain aria-label="Invitations">
      <PanelHeader title="Invitations" count={invitations.length} />
      <PanelBody flush>
        <RowList data-slot="github-invitations">
          {invitations.map((invitation) => (
            <Row
              key={invitation.id}
              data-invitee={invitation.invitee}
              leading={<ForgeFace login={invitation.invitee} provider="github" />}
              title={invitation.invitee}
              subtitle={
                <>
                  {ROLES.find((r) => r.value === roleOf(invitation.role))?.label ?? invitation.role}
                  {invitation.inviter && ` · by ${invitation.inviter}`} ·{" "}
                  {invitation.expired ? "expired" : ago(Date.parse(invitation.createdAt), now)}
                </>
              }
              trailing={
                manage &&
                (cancelReason ? (
                  <Blocked reason={cancelReason}>
                    <Button size="xs" variant="outline" disabled>
                      Cancel
                    </Button>
                  </Blocked>
                ) : (
                  <Button
                    size="xs"
                    variant="outline"
                    aria-label={`Cancel the invitation to ${invitation.invitee}`}
                    onClick={() => onCancel(invitation)}
                  >
                    Cancel
                  </Button>
                ))
              }
            />
          ))}
        </RowList>
      </PanelBody>
    </Panel>
  )
}

function InviteDialog({ onClose, onInvited }: { onClose: () => void; onInvited: () => void }) {
  const { repo, path } = useRepo()
  const [login, setLogin] = useState("")
  const [role, setRole] = useState<GitHubCollaboratorRole>("write")
  const [busy, setBusy] = useState(false)
  const [refused, setRefused] = useState<string>()
  const name = login.trim().replace(/^@/, "")
  const valid = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(name)
  const invite = async () => {
    if (!valid || busy) return
    setBusy(true)
    setRefused(undefined)
    try {
      const result = await put<GitHubCollaboratorResult>(
        path(`/collaborators/${encodeURIComponent(name)}`),
        { role },
      )
      notify.success(result.invited ? `Invited ${name}` : `${name} now has ${role}`)
      onInvited()
    } catch (err) {
      setRefused(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      open
      onOpenChange={(open) => !open && !busy && onClose()}
      title={`Invite to ${repo.name}`}
      size="sm"
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={invite} disabled={!valid} pending={busy}>
            Invite
          </Button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault()
          void invite()
        }}
      >
        <Field
          label="GitHub username"
          htmlFor="invite-login"
          error={login && !valid ? "Not a GitHub username." : refused}
        >
          <Input
            id="invite-login"
            className="font-mono"
            autoComplete="off"
            spellCheck={false}
            value={login}
            onChange={(event) => setLogin(event.target.value)}
          />
        </Field>
        <Field label="Role" htmlFor="invite-role">
          <Select value={role} onValueChange={(next) => setRole(next as GitHubCollaboratorRole)}>
            <SelectTrigger id="invite-role" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ROLES.map((r) => (
                <SelectItem key={r.value} value={r.value}>
                  {r.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      </form>
    </Modal>
  )
}
