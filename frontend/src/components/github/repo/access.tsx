"use client"

import { useEffect, useRef, useState } from "react"
import { Slash, UserMinus, UserPlus, Users } from "@/components/icons"
import { Explain } from "@/components/explain"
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
import { VerbMenu, type VerbSpec } from "@/components/verbs"
import {
  COLLABORATOR_ROLES as ROLES,
  HUB_DELETE_REASON,
  accessSummary,
  archivedReason,
  collaboratorRole,
  collaboratorRoleWord,
  grantWords,
  installationWords,
  invitationLine,
  peopleReason,
  roleWord,
} from "@/components/github/repo/model"
import { AbilityButton, Blocked, useActReason, useRepo } from "@/components/github/repo/shared"
import { useHubSession } from "@/components/network/hub-session"
import { usePoll } from "@/hooks/use-poll"
import { del, errorMessage, get, put } from "@/lib/api"
import { useNow } from "@/hooks/use-now"
import { plural } from "@/lib/format"
import { notify } from "@/lib/toast"
import type {
  GitHubCollaborator,
  GitHubCollaboratorResult,
  GitHubCollaboratorRole,
  GitHubCollaborators,
  GitHubConnection,
  GitHubInvitation,
} from "@/lib/github-types"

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
  // The same read the danger zone holds Delete on, so the two agree.
  const hub = useHubSession()
  const { sentence, held } = accessSummary(repo.can, {
    controlReason,
    destructiveReason,
    archivedReason: repo.archived ? archivedReason(repo.fullName) : undefined,
    hubReason: hub ? HUB_DELETE_REASON : undefined,
  })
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
                subtitle={<span data-slot="github-ability-reason">{item.reason}</span>}
                // The act and its reason truncate to keep the row one height;
                // the whole of both is one press away, on a touch screen and
                // the keyboard too, which a tooltip on the line was not.
                trailing={
                  <Explain
                    label={`Why not: ${item.words}`}
                    entry={{ title: item.words, body: item.reason }}
                  />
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
 * The GitHub account this page acts as, for the reader's own row among the
 * people. Asked once for the page (the list is the account's connections).
 */
function useConnectedLogin(): string | undefined {
  const { connection } = useRepo()
  const connections = usePoll(
    (signal) => get<GitHubConnection[]>("/github/connections", undefined, signal),
    0,
    [],
    { key: "/github/connections" },
  )
  return connections.data?.find((c) => c.id === connection)?.login
}

const same = (a: string, b: string | undefined) => a.toLowerCase() === b?.toLowerCase()

/**
 * The collaborators and the invitations. Where GitHub would not list them
 * (it needs push access or more), its sentence is the section's whole
 * answer. Roles, removing someone, inviting and cancelling an invitation are
 * offered only where the repository may be administered from here, and held
 * with GitHub's reason on an archived repository, whose people GitHub keeps
 * as they are until it is unarchived.
 *
 * A repository a person owns has no roles: GitHub gives each collaborator
 * write access and takes no `permission` there, so nothing offers one, and
 * its owner is no collaborator to change or remove. Your own row asks first
 * before a role change or a removal takes your own access.
 */
function AccessPeople() {
  const { repo, path, confirm, round, refresh: rereadRepo } = useRepo()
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
  const me = useConnectedLogin()
  const personal = repo.owner.type === "User"
  const data = read.data

  // A change to your own access changes what the page may offer, so the
  // repository is read again with the people.
  const changed = (person: GitHubCollaborator) => {
    read.refresh()
    if (same(person.login, me)) rereadRepo()
  }
  const setRole = async (person: GitHubCollaborator, next: GitHubCollaboratorRole) => {
    try {
      await put<GitHubCollaboratorResult>(
        path(`/collaborators/${encodeURIComponent(person.login)}`),
        { role: next },
      )
      notify.success(`${person.login} now has ${next}`)
      changed(person)
    } catch (err) {
      notify.error(`GitHub did not change ${person.login}'s role`, err)
    }
  }
  const changeRole = (person: GitHubCollaborator, next: GitHubCollaboratorRole) => {
    if (!same(person.login, me)) {
      void setRole(person, next)
      return
    }
    const word = collaboratorRoleWord(next)
    confirm({
      title: `Make your own role ${word}`,
      confirmLabel: `Make it ${word}`,
      description: (
        <p>
          You may lose rights on {repo.fullName} that only another admin can give back. Access
          through an organisation or a team stays.
        </p>
      ),
      action: async () => {
        await put<GitHubCollaboratorResult>(
          path(`/collaborators/${encodeURIComponent(person.login)}`),
          { role: next },
        )
        changed(person)
      },
    })
  }
  const remove = (person: GitHubCollaborator) => {
    const yourself = same(person.login, me)
    confirm({
      title: yourself ? "Remove yourself" : `Remove ${person.login}`,
      confirmLabel: "Remove",
      subject: {
        mark: <ForgeFace login={person.login} provider="github" />,
        name: person.login,
      },
      description: (
        <p>
          {yourself ? "You lose your" : `${person.login} loses their`} access to {repo.fullName}.
          Access through an organisation or a team stays.
        </p>
      ),
      action: async () => {
        await del(path(`/collaborators/${encodeURIComponent(person.login)}`))
        changed(person)
      },
    })
  }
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
                disabledReason={repo.archived ? archivedReason(repo.fullName) : undefined}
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
            <>
              <RowList data-slot="github-collaborators">
                {data.collaborators.map((person) => (
                  <PersonRow
                    key={person.login}
                    person={person}
                    self={same(person.login, me)}
                    owner={personal && same(person.login, repo.owner.login)}
                    personal={personal}
                    onRole={(next) => changeRole(person, next)}
                    onRemove={() => remove(person)}
                  />
                ))}
              </RowList>
              {/* GitHub listed more than it hands out: the list stops short, and says so. */}
              {data.message && (
                <p
                  data-slot="github-collaborators-more"
                  className="pt-3 text-hint text-muted-foreground"
                >
                  {data.message}
                </p>
              )}
            </>
          )}
        </PanelBody>
      </Panel>

      {data?.invitationsReadable && data.invitations.length > 0 && (
        <Invitations invitations={data.invitations} onCancel={cancel} />
      )}

      {inviting && (
        <InviteDialog
          personal={personal}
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

/** Why the people may not be changed from here: `peopleReason` with this page's account. */
function usePeopleReason(destructive = false): string | undefined {
  const { repo, controlReason, destructiveReason } = useRepo()
  return peopleReason(repo, { controlReason, destructiveReason }, { destructive })
}

/**
 * One collaborator at one height: the role as a select where you may
 * administer and the repository has roles, as a word otherwise, and the
 * rest behind the row's `⋯`.
 */
function PersonRow({
  person,
  self,
  owner,
  personal,
  onRole,
  onRemove,
}: {
  person: GitHubCollaborator
  /** The GitHub account this page acts as. */
  self: boolean
  /** The person who owns this repository, who is no collaborator. */
  owner: boolean
  /** A person's repository, where GitHub has no roles. */
  personal: boolean
  onRole: (next: GitHubCollaboratorRole) => void
  onRemove: () => void
}) {
  // Offered at all: GitHub lets you administer, and this account may change things.
  const offered = !useActReason("administer") && !owner
  const roleReason = usePeopleReason()
  const removeReason = usePeopleReason(true)
  const role = collaboratorRole(person.role)
  const verbs: VerbSpec[] = [
    {
      key: "open",
      label: "Open on GitHub",
      icon: Users,
      href: `https://github.com/${encodeURIComponent(person.login)}`,
    },
  ]
  if (offered) {
    verbs.push({
      key: "remove",
      label: self ? "Remove yourself" : "Remove",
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
          {self && <Tag>you</Tag>}
          {person.type === "Bot" && <Tag>bot</Tag>}
        </span>
      }
      trailing={
        <>
          {offered && !roleReason && !personal && role ? (
            <Select value={role} onValueChange={(next) => onRole(next as GitHubCollaboratorRole)}>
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
            // The select's own height, so a row with the word stands as tall as
            // one with the select (40px on a phone) and the rows keep one height.
            <span className="inline-flex h-8 items-center text-hint text-muted-foreground max-sm:h-10">
              {owner ? "Owner" : collaboratorRoleWord(person.role)}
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
  const offered = !useActReason("administer")
  const cancelReason = usePeopleReason(true)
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
              subtitle={invitationLine(invitation, now)}
              trailing={
                offered &&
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

function InviteDialog({
  personal,
  onClose,
  onInvited,
}: {
  /** A person's repository: GitHub gives every collaborator write access, so no role is asked. */
  personal: boolean
  onClose: () => void
  onInvited: () => void
}) {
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
        {!personal && (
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
        )}
      </form>
    </Modal>
  )
}
