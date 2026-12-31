"use client"

import { Explain } from "@/components/explain"
import { useLayoutEffect, useRef, useState } from "react"
import Link from "next/link"
import { ArrowRight } from "@/components/icons"
import { notify } from "@/lib/toast"
import { errorMessage, post } from "@/lib/api"
import { plural } from "@/lib/format"
import { describeClient } from "@/lib/clients"
import { passwordChecks } from "@/lib/password"
import { cn } from "@/lib/utils"
import { useBelow } from "@/lib/breakpoints"
import { useAuth } from "@/hooks/use-auth"
import { Disclosure, Field, FieldCheck, FieldChecks, FieldRow } from "@/components/form"
import { useSaveBarEntry } from "@/components/settings/save-bar"
import { SettingSection } from "@/components/settings/setting-card"
import { ClientMark, NetworkFact } from "@/components/client-mark"
import { Row, RowList } from "@/components/row-list"
import { Notice } from "@/components/state"
import { Status } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { OneTimeCodeInput, RecoveryCodes } from "@/components/account/one-time-code"
import { TotpSecret } from "@/components/account/totp-secret"
import type { useSessions } from "@/components/account/sessions"
import { GUARD_WORDS, sessionGuard } from "@/components/account/access"

/**
 * The password, as a section of the account's settings column.
 *
 * Changing it is the page's one write that is typed rather than pressed, so it
 * is the floating bar's: the bar comes up once a new password is being typed,
 * its command is *Change password*, and its line says what is still missing or
 * that every session is signed out. The current password alone does not raise
 * it — a password manager fills that field in on its own, and a bar on every
 * visit would be about nothing the reader did. Nothing here is prefilled or
 * shown: the three fields start empty, are `type="password"`, and what is
 * typed leaves in the one request the button always sent.
 */
export function PasswordSection() {
  const { logout } = useAuth()
  const [current, setCurrent] = useState("")
  const [next, setNext] = useState("")
  const [confirmPw, setConfirmPw] = useState("")
  const [busy, setBusy] = useState(false)

  const mismatch = confirmPw.length > 0 && next !== confirmPw
  const checks = passwordChecks(next)
  const dirty = next.length > 0 || confirmPw.length > 0
  const missing = !current
    ? "Type your current password"
    : !checks.ok
      ? "The new password does not meet the rule yet"
      : next !== confirmPw
        ? "The new passwords do not match yet"
        : undefined

  const change = async () => {
    setBusy(true)
    try {
      await post("/account/password", { currentPassword: current, newPassword: next })
      notify.success("Password changed", { description: "All sessions were signed out." })
      // The server drops every session on a password change, so the only
      // correct next step is back to the login screen.
      await logout()
      return true
    } catch (err) {
      notify.error("Could not change password", err)
      return false
    } finally {
      setBusy(false)
    }
  }

  const saveAll = useSaveBarEntry(
    true,
    {
      name: "Password",
      dirty,
      changes: 1,
      saving: busy,
      invalid: Boolean(missing),
      applies: "immediately",
      verb: "Change password",
      note: missing ?? "Signs out every session, this one included",
    },
    {
      save: change,
      discard: () => {
        setCurrent("")
        setNext("")
        setConfirmPw("")
      },
    },
  )

  return (
    <SettingSection title="Password" state="Signs out all sessions, including this one">
      {/* A form, so Enter in a field is the bar's command. */}
      <form
        aria-label="Password"
        className="space-y-5"
        onSubmit={(event) => {
          event.preventDefault()
          void saveAll?.()
        }}
      >
        <div className="space-y-2">
          <FieldRow columns={3}>
            <Field label="Current password" htmlFor="cur-pw">
              <Input
                id="cur-pw"
                type="password"
                autoComplete="current-password"
                value={current}
                onChange={(e) => setCurrent(e.target.value)}
              />
            </Field>
            <Field label="New password" htmlFor="new-pw">
              <Input
                id="new-pw"
                type="password"
                autoComplete="new-password"
                value={next}
                onChange={(e) => setNext(e.target.value)}
              />
            </Field>
            <Field
              label="Confirm new password"
              htmlFor="conf-pw"
              error={mismatch ? "These do not match yet." : undefined}
            >
              <Input
                id="conf-pw"
                type="password"
                autoComplete="new-password"
                value={confirmPw}
                onChange={(e) => setConfirmPw(e.target.value)}
              />
            </Field>
          </FieldRow>
          <FieldChecks>
            <FieldCheck met={checks.long}>12 characters or more</FieldCheck>
            <FieldCheck met={checks.mixed}>
              three of upper case, lower case, digits, symbols
              {next && !checks.mixed && ` · ${checks.classes} so far`}
            </FieldCheck>
          </FieldChecks>
        </div>
        {/* Enter submits a form only where it has a submit control. This
            one is never drawn or reached: the floating bar is the control. */}
        <button type="submit" hidden tabIndex={-1} aria-label="Save" />
      </form>
    </SettingSection>
  )
}

/**
 * Two-factor, as something you turn on rather than something you are handed.
 *
 * It used to be neither: enrolment happened once, during a sign-in nobody
 * could get past without it, and this panel existed only to reissue recovery
 * codes. Now that an install can leave it optional, the account page is where
 * enrolling and un-enrolling actually belong — and the section has to make the
 * state obvious, because "am I protected by this" is the whole question.
 *
 * The three states are: not enrolled, enrolled, and enrolled on an install
 * that requires it — where the off switch is absent rather than disabled,
 * since a control that cannot be used is a question the operator has to answer
 * for themselves. The state is the head's one line of facts, in the colour of
 * what it means for a password or passkey sign-in and whether this install
 * requires a code. The controls alongside
 * the reading give way to one short form at a time.
 */
export function TwoFactorSection() {
  const { status, refresh } = useAuth()
  const [enrollment, setEnrollment] = useState<{ secret: string; otpauthUrl: string } | null>(null)
  const [code, setCode] = useState("")
  const [codes, setCodes] = useState<string[] | null>(null)
  const [password, setPassword] = useState("")
  const [challenge, setChallenge] = useState<"disable" | "regenerate">()
  const [refused, setRefused] = useState<string>()
  const primary = useRef<HTMLButtonElement>(null)
  const turnOff = useRef<HTMLButtonElement>(null)
  const returnTo = useRef<"primary" | "disable" | null>(null)
  const [busy, setBusy] = useState(false)

  const enrolled = Boolean(status?.user?.totpEnabled)
  const required = Boolean(status?.require2fa)

  // The prompt replaces its launcher. Restore focus only when it returns,
  // never on an unrelated account refresh or the initial page load.
  useLayoutEffect(() => {
    if (!returnTo.current || busy || challenge || enrollment || codes) return
    const target = returnTo.current === "disable" ? turnOff.current : primary.current
    const launcher = target ?? primary.current
    launcher?.focus()
    returnTo.current = null
  }, [busy, challenge, enrollment, codes])

  const cancel = () => {
    returnTo.current = challenge === "disable" ? "disable" : "primary"
    setChallenge(undefined)
    setEnrollment(null)
    setPassword("")
    setCode("")
    setRefused(undefined)
  }

  const begin = async () => {
    setBusy(true)
    try {
      setEnrollment(await post<{ secret: string; otpauthUrl: string }>("/auth/2fa/setup"))
    } catch (err) {
      notify.error("Could not start enrolment", err)
    } finally {
      setBusy(false)
    }
  }

  const enable = async () => {
    setRefused(undefined)
    setBusy(true)
    try {
      const res = await post<{ recoveryCodes: string[] }>("/auth/2fa/enable", { code })
      setCodes(res.recoveryCodes)
      setEnrollment(null)
      setCode("")
      await refresh().catch(() => undefined)
      notify.success("Two-factor enabled", {
        description: "You will be asked for a code the next time you sign in.",
      })
    } catch (err) {
      setRefused(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const disable = async () => {
    setRefused(undefined)
    setBusy(true)
    try {
      await post("/account/2fa/disable", { password })
      setPassword("")
      returnTo.current = "primary"
      setChallenge(undefined)
      setCodes(null)
      await refresh().catch(() => undefined)
      notify.success("Two-factor turned off", {
        description: "Anyone with your password can now sign in without an authenticator code.",
      })
    } catch (err) {
      setRefused(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const regenerate = async () => {
    setRefused(undefined)
    setBusy(true)
    try {
      const res = await post<{ recoveryCodes: string[] }>("/account/recovery-codes", { password })
      setCodes(res.recoveryCodes)
      setPassword("")
      setChallenge(undefined)
      notify.success("Recovery codes regenerated", {
        description: "The previous set no longer works.",
      })
    } catch (err) {
      setRefused(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const recoveryButton =
    "h-auto min-h-(--control-h) max-w-full shrink py-1 text-balance whitespace-normal"
  const actions = enrolled ? (
    <>
      <div className="flex max-w-full items-center gap-1 @max-3xs/factor:compact-toolbar">
        <Button
          size="sm"
          variant="outline"
          className={recoveryButton}
          disabled={busy}
          ref={primary}
          onClick={() => setChallenge("regenerate")}
        >
          Regenerate recovery codes
        </Button>
        <Explain label="What recovery codes are for" layout="control">
          Recovery codes are the way back in if you lose the authenticator. Regenerating them issues
          a fresh set and ends the old one at once.
        </Explain>
      </div>
      {!required && (
        <Button
          ref={turnOff}
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => setChallenge("disable")}
        >
          Turn off
        </Button>
      )}
    </>
  ) : (
    <>
      <Button ref={primary} size="sm" onClick={begin} pending={busy}>
        Enable two-factor
      </Button>
      <Explain label="Why enable two-factor" layout="control">
        {required
          ? "This install requires an authenticator. Enrol one now — until you do, your session can reach nothing but this page."
          : "Not required on this install, and worth having anyway: a password alone is one stolen credential away from root on this server."}
      </Explain>
    </>
  )

  return (
    <SettingSection
      title="Two-factor"
      className="@container/factor"
      actions={!codes && !enrollment && !challenge && actions}
      state={
        <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <Status
            verdict={enrolled ? "ok" : required ? "warning" : "notice"}
            label={enrolled ? "on" : required ? "required — not yet enrolled" : "off"}
          />
          <span className="text-pretty">
            {enrolled
              ? "code after password or passkey"
              : required
                ? "set up an authenticator to finish signing in"
                : "your password alone is enough"}
            {" · "}
            {required ? "required on this install" : "optional on this install"}
          </span>
        </span>
      }
    >
      {codes ? (
        <RecoveryCodes
          framed
          codes={codes}
          onDone={() => {
            returnTo.current = "primary"
            setCodes(null)
          }}
        />
      ) : enrollment ? (
        <>
          <TotpSecret secret={enrollment.secret} otpauthUrl={enrollment.otpauthUrl} />
          <Field
            label="Code from your app"
            htmlFor="enrol-code"
            error={refused}
            info="The seed is sealed with the dashboard's master key and shown only here."
          >
            <OneTimeCodeInput id="enrol-code" value={code} onChange={setCode} />
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={busy} onClick={cancel}>
              Cancel
            </Button>
            <Button
              size="sm"
              className={recoveryButton}
              disabled={busy || code.length < 6}
              onClick={enable}
              pending={busy}
            >
              Enable two-factor
            </Button>
          </div>
        </>
      ) : challenge ? (
        <>
          {challenge === "disable" ? (
            <Notice id="factor-consequence" tone="warning" title="A password alone will be enough">
              Anyone with your password can sign in without an authenticator code. A passkey will
              also sign you in without a code.
            </Notice>
          ) : (
            <Notice
              id="factor-consequence"
              tone="warning"
              title="The old set stops working at once"
            >
              A recovery code replaces an authenticator code. Confirm your password to issue a new
              set.
            </Notice>
          )}
          <Field
            label="Current password"
            htmlFor={`${challenge}-pw`}
            className="max-w-sm"
            error={refused}
          >
            <Input
              autoFocus
              id={`${challenge}-pw`}
              aria-describedby="factor-consequence"
              type="password"
              autoComplete="current-password"
              disabled={busy}
              value={password}
              onChange={(e) => {
                setPassword(e.target.value)
                setRefused(undefined)
              }}
            />
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={busy} onClick={cancel}>
              Cancel
            </Button>
            <Button
              size="sm"
              variant={challenge === "disable" ? "destructive" : "default"}
              className={recoveryButton}
              disabled={busy || !password}
              onClick={challenge === "disable" ? disable : regenerate}
              pending={busy}
            >
              {challenge === "disable" ? "Turn two-factor off" : "Regenerate recovery codes"}
            </Button>
          </div>
        </>
      ) : null}
    </SettingSection>
  )
}

/**
 * The counts flag incomplete, password-only and unrecorded sign-ins even
 * while the list is closed. Keep the way to sign out a device beside them.
 */
export function SessionsSection({ sessions }: { sessions: ReturnType<typeof useSessions> }) {
  const narrow = useBelow("sm")
  // The sessions page says why they could not be read; here the section is
  // only a way there, and one stuck on "loading" would be a reading that lies.
  if (sessions.error && !sessions.data) return null
  const list = [...(sessions.data ?? [])].sort(
    (a, b) => Number(b.current) - Number(a.current) || b.lastSeenAt.localeCompare(a.lastSeenAt),
  )
  const bare = list.filter((s) => s.authMethod === "password" && s.twoFactorPassed).length
  const pending = list.filter((s) => !s.twoFactorPassed).length
  const unknown = list.filter((s) => !s.authMethod || s.authMethod === "unknown").length
  const shown = list.slice(0, 4)
  return (
    <SettingSection
      title="Sessions"
      state={
        sessions.data
          ? `${plural(list.length, "session")} signed in${bare > 0 ? ` · ${bare} on a password alone` : ""}${pending > 0 ? ` · ${pending} awaiting a second factor` : ""}${unknown > 0 ? ` · ${unknown} authentication method not recorded` : ""}`
          : "loading"
      }
      actions={
        <Button size="sm" variant="outline" asChild>
          <Link href="/account/sessions" aria-label="Review where you are signed in">
            Review
            <ArrowRight className="size-3.5" />
          </Link>
        </Button>
      }
    >
      {shown.length > 0 && (
        <Disclosure quiet summary="Sign-in methods">
          <RowList>
            {shown.map((session) => {
              const guard = sessionGuard(session)
              return (
                <Row
                  key={session.id}
                  className="flex-wrap gap-y-1.5 px-0 @max-3xs/disclosure:[&_.truncate]:whitespace-normal @max-3xs/disclosure:[&>.flex-1]:basis-1/2"
                  leading={<ClientMark userAgent={session.userAgent} />}
                  title={describeClient(session.userAgent)}
                  subtitle={!narrow && <NetworkFact ip={session.ip} />}
                  trailing={
                    <span
                      className={cn(
                        "text-hint",
                        guard === "password" || guard === "pending"
                          ? "text-warning"
                          : "text-muted-foreground",
                      )}
                    >
                      {session.current ? "this device" : GUARD_WORDS[guard]}
                    </span>
                  }
                >
                  {narrow && (
                    <span className="flex min-w-0 basis-full text-hint text-muted-foreground @max-3xs/disclosure:[&>.inline-flex]:flex-wrap">
                      <NetworkFact
                        ip={session.ip}
                        address={
                          <span className="min-w-0 font-id wrap-anywhere text-faint">
                            {session.ip}
                          </span>
                        }
                      />
                    </span>
                  )}
                </Row>
              )
            })}
          </RowList>
        </Disclosure>
      )}
    </SettingSection>
  )
}
