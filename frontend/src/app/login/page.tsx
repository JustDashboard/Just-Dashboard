"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { IconAction } from "@/components/icon-action"
import { ArrowRight, Check, Copy, Eye, EyeOff, Fingerprint, ShieldCheck } from "@/components/icons"
import { notify } from "@/lib/toast"
import { ApiError, post } from "@/lib/api"
import { passwordChecks } from "@/lib/password"
import {
  conditionalSignInAvailable,
  PASSKEY_POLICY_REASON,
  refusedByPolicy,
  usePasskeyPlace,
} from "@/lib/passkeys"
import { revealDelta, REVEAL_MARGIN } from "@/lib/scroll-reveal"
import { returnAfterSignIn } from "@/lib/sign-in-return"
import type { AuthStatus } from "@/lib/types"
import { useAuth } from "@/hooks/use-auth"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Notice } from "@/components/state"
import { Logo } from "@/components/logo"
import { useCopy } from "@/hooks/use-copy"
import { Field, FieldCheck, FieldChecks } from "@/components/form"
import { FlowPanel, FlowSteps } from "@/components/flow"
import { OneTimeCodeInput, RecoveryCodes } from "@/components/account/one-time-code"
import { TotpSecret } from "@/components/account/totp-secret"
import { ProductOrbit } from "@/components/onboarding/product-orbit"

type Step = "credentials" | "totp" | "enroll" | "password"

const HEADINGS: Record<Step, string> = {
  credentials: "Sign in",
  totp: "Two-factor code",
  enroll: "Set up two-factor",
  password: "Change your password",
}

/**
 * Signing in.
 *
 * One card: the form, and beside it on a wide screen the picture of what is
 * on the other side of it — this server wired to the products the dashboard
 * drives, on the plain black ground the shell opens onto, as Just Hub's
 * sign-in stands. It was a lone form on a grid of hairlines, which read as
 * graph paper behind a login box, and then on coloured washes the operator
 * asked to take off for the Hub's clean black. The picture is the
 * same drawing the first-run question opens on, so the two screens a new
 * account sees first are one piece. On a phone the picture is a strip across
 * the top of the card, and the form keeps the width.
 *
 * Every step after the first is only as long as the account needs: the spine
 * names the steps this account actually has — a code where it has an
 * authenticator, a new password where it owes one — and is not drawn at all
 * before the server has said which those are. It used to promise "Verify" to
 * every account, two-factor or not.
 */
export default function LoginPage() {
  const router = useRouter()
  const params = useSearchParams()
  const endedInUrl = params.get("reason") === "session"
  // Where the shell sent this browser from: the page a link named, checked again here because
  // `next` is whatever the address bar holds (`lib/sign-in-return.ts`).
  const destination = returnAfterSignIn(params.get("next")) ?? "/"
  const { status, loading, sessionEnded, login, loginWithPasskey, verifyTotp, refresh, logout } =
    useAuth()
  // "auto" defers to whatever the session says; the explicit values are set
  // only once the user has moved the flow forward themselves.
  const [chosenStep, setChosenStep] = useState<Step | "auto">("auto")
  const [username, setUsername] = useState("")
  const [password, setPassword] = useState("")
  const [newPassword, setNewPassword] = useState("")
  const [repeatPassword, setRepeatPassword] = useState("")
  const [code, setCode] = useState("")
  const [recoveryMode, setRecoveryMode] = useState(false)
  const [busy, setBusy] = useState(false)
  const [enrollment, setEnrollment] = useState<{ secret: string; otpauthUrl: string } | null>(null)
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null)
  // Enrolled on this page: the session is complete, so no code step follows.
  const [enrolled, setEnrolled] = useState(false)

  const step: Step =
    chosenStep !== "auto"
      ? chosenStep
      : status?.needsTotp
        ? "totp"
        : status?.needsEnrollment
          ? "enroll"
          : status?.needsPasswordChange
            ? "password"
            : "credentials"
  const setStep = setChosenStep
  const steps = spineFor(step, status, enrolled)
  const here = steps.findIndex((s) => s.key === step)
  const hint = hintFor(step, recoveryMode, Boolean(recoveryCodes))

  useEffect(() => {
    if (!loading && status?.authenticated) router.replace(destination)
  }, [loading, status, router, destination])

  // Where the page is open decides whether a passkey can be offered at all.
  const place = usePasskeyPlace()
  // The quiet offer: the browser lists this dashboard's passkeys in the
  // username field's autofill while the form is shown, and picking one signs
  // in. It is withdrawn for the button's prompt, which asks out loud.
  const conditional = useRef<AbortController | null>(null)
  const advanceRef = useRef<(next: AuthStatus) => void>(() => undefined)
  useEffect(() => {
    if (step !== "credentials" || !place?.usable || loading) return
    const controller = new AbortController()
    conditional.current = controller
    void (async () => {
      if (!(await conditionalSignInAvailable()) || controller.signal.aborted) return
      try {
        advanceRef.current(await loginWithPasskey({ conditional: true, signal: controller.signal }))
      } catch (err) {
        if (controller.signal.aborted) return
        // Nobody asked for this one, so a refusal is nothing to interrupt
        // them with; the button is where one gets its answer.
        if (err instanceof DOMException && err.name === "NotAllowedError") return
        notify.error("Passkey sign-in failed", err instanceof ApiError ? err.message : String(err))
      }
    })()
    return () => controller.abort()
  }, [step, place, loading, loginWithPasskey])

  const advance = (next: AuthStatus) => {
    if (next.authenticated) router.replace(destination)
    else if (next.needsTotp) setStep("totp")
    else if (next.needsEnrollment) setStep("enroll")
    else if (next.needsPasswordChange) setStep("password")
  }

  useEffect(() => {
    advanceRef.current = advance
  })

  const signInWithPasskey = async () => {
    conditional.current?.abort()
    setBusy(true)
    try {
      advance(await loginWithPasskey({}))
    } catch (err) {
      // A browser that cannot read its own policy until asked refuses here.
      if (refusedByPolicy(err)) {
        notify.error("Passkeys are blocked on this page", PASSKEY_POLICY_REASON)
        return
      }
      // Closing the browser's prompt is a choice, not a failure.
      if (err instanceof DOMException && err.name === "NotAllowedError") return
      notify.error("Passkey sign-in failed", err instanceof ApiError ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const submitCredentials = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      advance(await login(username, password))
    } catch (err) {
      notify.error("Sign in failed", err instanceof ApiError ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const beginEnrollment = async () => {
    setBusy(true)
    try {
      setEnrollment(await post<{ secret: string; otpauthUrl: string }>("/auth/2fa/setup"))
    } catch (err) {
      notify.error("Could not start enrolment", err instanceof ApiError ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const submitEnrollment = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      const res = await post<{ recoveryCodes: string[] }>("/auth/2fa/enable", { code })
      setRecoveryCodes(res.recoveryCodes)
      setEnrolled(true)
      setCode("")
    } catch (err) {
      notify.error("Code rejected", err instanceof ApiError ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const submitTotp = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      const next = await verifyTotp(code)
      if (next.authenticated) router.replace(destination)
      else if (next.needsPasswordChange) setStep("password")
    } catch (err) {
      notify.error("Code rejected", err instanceof ApiError ? err.message : String(err))
      setCode("")
    } finally {
      setBusy(false)
    }
  }

  const submitPassword = async (e: React.FormEvent) => {
    e.preventDefault()
    if (newPassword !== repeatPassword) {
      notify.error("Passwords do not match")
      return
    }
    // The server ends every session on a change, this one included. Signing
    // straight back in with the password just chosen is what the reader would
    // do next anyway; asking them to type it a third time was the step that
    // made a forced change feel like a loop.
    const account = status?.user?.username ?? username
    setBusy(true)
    try {
      await post("/account/password", { currentPassword: password, newPassword })
    } catch (err) {
      notify.error("Could not change password", err instanceof ApiError ? err.message : String(err))
      setBusy(false)
      return
    }
    setPassword("")
    setNewPassword("")
    setRepeatPassword("")
    setCode("")
    setRecoveryMode(false)
    setUsername(account)
    notify.success("Password changed")
    try {
      advance(await login(account, newPassword))
    } catch {
      // Whatever stopped it, the new password is set; the reader signs in
      // with it by hand from here.
      await refresh()
      setStep("credentials")
    } finally {
      setBusy(false)
    }
  }

  // Enrollment consumes its proof and completes this session atomically.
  // Only advance after the operator has saved the one-time recovery codes.
  const finishEnrollment = async () => {
    setBusy(true)
    try {
      const next = await refresh()
      setRecoveryCodes(null)
      setEnrollment(null)
      setStep("auto")
      if (!next?.needsPasswordChange) setPassword("")
      notify.success("Two-factor enabled", {
        description: next?.needsPasswordChange
          ? "Set your new password to continue."
          : "Your authenticator is ready.",
      })
    } catch (err) {
      notify.error(
        "Could not refresh your session",
        err instanceof ApiError ? err.message : String(err),
      )
    } finally {
      setBusy(false)
    }
  }

  const startOver = async () => {
    await logout()
    setStep("auto")
    setCode("")
    setPassword("")
    setRecoveryMode(false)
    setEnrollment(null)
    setEnrolled(false)
  }

  return (
    <div ref={fitSignIn} className="flex min-h-svh flex-col bg-ground pt-safe pb-safe">
      <main className="@container/signin mx-auto flex w-full max-w-[60rem] flex-1 flex-col justify-center px-[16px] py-6 sm:px-6 sm:py-10 [@media(max-height:32rem)]:py-3">
        <FlowPanel className="animate-rise lg:grid lg:min-h-[36rem] lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
          <div className="flex min-w-0 flex-col gap-7 p-5 sm:gap-8 sm:p-9 @max-3xs/signin:gap-4 @max-3xs/signin:p-[16px] [@media(max-height:32rem)]:gap-4 pointer-coarse:[@media(max-height:32rem)]:py-4">
            <Logo size="md" />
            {/* Make room for Continue when the keyboard shortens the viewport. */}
            <ProductOrbit
              layout="row"
              className="-mx-1 lg:hidden @max-3xs/signin:hidden [@media(max-height:32rem)]:hidden"
            />

            <div className="flex min-w-0 flex-1 flex-col justify-center gap-6 @max-3xs/signin:[&_button[data-size=lg]]:h-auto @max-3xs/signin:[&_button[data-size=lg]]:min-h-(--control-h) @max-3xs/signin:[&_button[data-size=lg]]:px-2 @max-3xs/signin:[&_button[data-size=lg]]:py-1 @max-3xs/signin:[&_button[data-size=lg]]:wrap-anywhere @max-3xs/signin:[&_button[data-size=lg]]:whitespace-normal">
              <header className="space-y-4">
                <div className="space-y-1.5">
                  <p className="eyebrow">
                    {steps.length > 1 ? `Step ${here + 1} of ${steps.length}` : "Welcome"}
                  </p>
                  <h1 className="text-2xl leading-tight font-semibold tracking-tight text-balance">
                    {recoveryCodes ? "Save your recovery codes" : HEADINGS[step]}
                  </h1>
                  {hint && (
                    <p className="text-body leading-relaxed text-pretty text-muted-foreground">
                      {hint}
                    </p>
                  )}
                </div>
                {steps.length > 1 && <FlowSteps steps={steps} current={here} />}
              </header>

              {(sessionEnded || endedInUrl) && step === "credentials" && (
                <Notice tone="warning" title="Session ended">
                  Your session ended. Sign in again to continue.
                </Notice>
              )}

              {recoveryCodes ? (
                <RecoveryCodes codes={recoveryCodes} onDone={finishEnrollment} busy={busy} />
              ) : (
                <>
                  {step === "credentials" && (
                    <form onSubmit={submitCredentials} className="@container/credentials space-y-4">
                      <CredentialFields
                        username={username}
                        onUsername={setUsername}
                        password={password}
                        onPassword={setPassword}
                      />
                      <Button type="submit" size="lg" className="w-full" pending={busy}>
                        Continue
                        {!busy && <ArrowRight className="size-4" />}
                      </Button>
                      {place?.usable ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="lg"
                          className="w-full"
                          disabled={busy}
                          onClick={() => void signInWithPasskey()}
                        >
                          <Fingerprint className="size-4" />
                          Sign in with a passkey
                        </Button>
                      ) : (
                        place &&
                        place.reason && (
                          <p className="flex items-start gap-2 text-hint text-muted-foreground">
                            <Fingerprint aria-hidden className="mt-px size-3.5 shrink-0" />
                            {place.reason}
                          </p>
                        )
                      )}
                    </form>
                  )}

                  {step === "password" && (
                    <ChangePassword
                      knowsCurrent={password !== ""}
                      current={password}
                      onCurrent={setPassword}
                      next={newPassword}
                      onNext={setNewPassword}
                      repeat={repeatPassword}
                      onRepeat={setRepeatPassword}
                      busy={busy}
                      onSubmit={submitPassword}
                    />
                  )}

                  {step === "totp" && (
                    <form onSubmit={submitTotp} className="space-y-4">
                      <Field
                        label={recoveryMode ? "Recovery code" : "Verification code"}
                        htmlFor="code"
                      >
                        {recoveryMode ? (
                          // A recovery code is letters and a dash, not the six digits.
                          <Input
                            id="code"
                            key="recovery"
                            autoFocus
                            autoComplete="one-time-code"
                            autoCapitalize="none"
                            spellCheck={false}
                            placeholder="xxxx-xxxx"
                            maxLength={32}
                            className="h-14 text-center font-mono text-base sm:h-14 sm:text-base pointer-coarse:h-14"
                            value={code}
                            onChange={(e) => setCode(e.target.value)}
                            required
                          />
                        ) : (
                          <OneTimeCodeInput
                            id="code"
                            key="totp"
                            size="flow"
                            autoFocus
                            required
                            value={code}
                            onChange={setCode}
                          />
                        )}
                      </Field>
                      <Button
                        type="submit"
                        size="lg"
                        className="w-full"
                        disabled={busy || !code}
                        pending={busy}
                      >
                        Verify
                      </Button>
                      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                        <TextButton
                          onClick={() => {
                            setRecoveryMode((v) => !v)
                            setCode("")
                          }}
                        >
                          {recoveryMode
                            ? "Use your authenticator app instead"
                            : "Use a recovery code instead"}
                        </TextButton>
                        <TextButton onClick={() => void startOver()}>Start over</TextButton>
                      </div>
                    </form>
                  )}

                  {step === "enroll" &&
                    (!enrollment ? (
                      <div className="space-y-4">
                        <Notice title="One secret, kept encrypted" icon={ShieldCheck}>
                          The seed is generated on the server and sealed with the dashboard&apos;s
                          master key. It is shown to you exactly once, here.
                        </Notice>
                        <Button
                          size="lg"
                          className="w-full"
                          onClick={beginEnrollment}
                          pending={busy}
                        >
                          Generate a secret
                        </Button>
                      </div>
                    ) : (
                      <form onSubmit={submitEnrollment} className="space-y-4">
                        <TotpSecret secret={enrollment.secret} otpauthUrl={enrollment.otpauthUrl} />
                        <Field label="Code from your app" htmlFor="enroll-code">
                          <OneTimeCodeInput
                            id="enroll-code"
                            size="flow"
                            autoFocus
                            required
                            value={code}
                            onChange={setCode}
                          />
                        </Field>
                        <Button
                          type="submit"
                          size="lg"
                          className="w-full"
                          disabled={busy || code.length < 6}
                          pending={busy}
                        >
                          Enable two-factor
                        </Button>
                      </form>
                    ))}
                </>
              )}
            </div>

            <p className="flex items-start gap-2 text-hint leading-relaxed text-pretty text-muted-foreground">
              <ShieldCheck aria-hidden className="mt-px size-3.5 shrink-0 text-brand" />
              Only addresses on this server&apos;s allowlist reach this page, and every sign-in
              attempt is recorded.
            </p>
          </div>

          <aside
            aria-hidden
            className="auth-art relative hidden min-w-0 flex-col justify-between gap-8 overflow-hidden border-l border-hairline p-9 lg:flex"
          >
            <ProductOrbit className="mx-auto max-w-[22rem]" />
            <div className="space-y-2">
              <p className="eyebrow">Just Dashboard</p>
              <p className="max-w-[22rem] text-2xl leading-tight font-semibold tracking-tight text-balance">
                Apps, databases, containers and the network, on one screen.
              </p>
            </div>
          </aside>
        </FlowPanel>
      </main>
    </div>
  )
}

/**
 * The steps this account has, in the order it meets them. Before the server
 * has answered a sign-in there is only the first, and no spine is drawn: a
 * rail promising a code to an account without an authenticator was a promise
 * the next screen broke.
 */
function spineFor(step: Step, status: AuthStatus | null, enrolled: boolean) {
  const steps: { key: Step; label: string }[] = [{ key: "credentials", label: "Sign in" }]
  if (step === "enroll" || status?.needsEnrollment || enrolled)
    steps.push({ key: "enroll", label: "Authenticator" })
  // An enrolled account is always asked for its code, so the step stays drawn
  // — ticked — once it is behind the reader.
  if (step === "totp" || status?.needsTotp || (status?.user?.totpEnabled && !enrolled))
    steps.push({ key: "totp", label: "Code" })
  if (step === "password" || status?.user?.mustChangePassword)
    steps.push({ key: "password", label: "New password" })
  return steps
}

function hintFor(step: Step, recoveryMode: boolean, savingCodes: boolean) {
  if (savingCodes)
    return "Each one works once, in place of your authenticator. This is the only time they are shown."
  if (step === "totp")
    return recoveryMode
      ? "Enter one of the recovery codes you saved when you set up two-factor."
      : "Enter the six-digit code from your authenticator app."
  if (step === "enroll") return "This dashboard asks every account for an authenticator."
  if (step === "password")
    return "This account was given a password to start with. Choose your own to continue."
  return null
}

// The server renders the form before its scripts arrive. Pick up any typing
// or autofill on attachment, before the first render with the session answer
// can replace it with the empty initial value.
function useExistingValue(setValue: (value: string) => void) {
  return useCallback(
    (input: HTMLInputElement | null) => {
      if (input?.value) setValue(input.value)
    },
    [setValue],
  )
}

// Some touch keyboards shrink only the visual viewport. Leave enough scroll
// room to reach the action and keep it beside the field whenever both fit.
function fitSignIn(page: HTMLDivElement | null) {
  const viewport = window.visualViewport
  if (!page || !viewport || !window.matchMedia("(pointer: coarse)").matches) return
  let frame = 0
  const show = () => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => {
      if (viewport.scale !== 1) return
      const inset = Math.max(0, window.innerHeight - viewport.height)
      page.style.marginBottom = inset ? `${inset}px` : ""
      const input = document.activeElement
      if (!(input instanceof HTMLInputElement) || !page.contains(input)) return
      const field = input.getBoundingClientRect()
      const button = input.form?.querySelector('button[type="submit"]')?.getBoundingClientRect()
      const label = input.labels?.[0]?.getBoundingClientRect()
      const room = viewport.height - 2 * REVEAL_MARGIN
      if (field.height > room) return
      const bottom = button && button.bottom - field.top <= room ? button.bottom : field.bottom
      const top = label && bottom - label.top <= room ? label.top : field.top
      const port = { top: viewport.offsetTop, bottom: viewport.offsetTop + viewport.height }
      const scroll = document.scrollingElement
      if (!scroll) return
      scroll.scrollTop += revealDelta({ top, bottom }, port, {
        up: scroll.scrollTop,
        down: scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop,
      })
    })
  }
  page.addEventListener("focusin", show)
  viewport.addEventListener("resize", show)
  viewport.addEventListener("scroll", show)
  show()
  return () => {
    cancelAnimationFrame(frame)
    page.removeEventListener("focusin", show)
    viewport.removeEventListener("resize", show)
    viewport.removeEventListener("scroll", show)
  }
}

function CredentialFields({
  username,
  onUsername,
  password,
  onPassword,
}: {
  username: string
  onUsername: (value: string) => void
  password: string
  onPassword: (value: string) => void
}) {
  const attachUsername = useExistingValue(onUsername)
  const attachPassword = useExistingValue(onPassword)
  const [showPassword, setShowPassword] = useState(false)
  const [forgot, setForgot] = useState(false)
  return (
    <>
      {/* When the phone turns sideways, fit Continue above the home
          indicator if both fields have room for their own targets. */}
      <div className="grid items-end gap-4 @md/credentials:pointer-coarse:[@media(max-height:32rem)]:grid-cols-2">
        <Field
          label="Username"
          htmlFor="username"
          className="@md/credentials:pointer-coarse:[@media(max-height:32rem)]:space-y-3.5"
        >
          <Input
            id="username"
            ref={attachUsername}
            autoFocus
            // "webauthn" lets the browser list passkeys here.
            autoComplete="username webauthn"
            autoCapitalize="none"
            spellCheck={false}
            value={username}
            onChange={(e) => onUsername(e.target.value)}
            required
          />
        </Field>
        <Field label="Password" htmlFor="password" className="pointer-coarse:space-y-3.5">
          <div className="relative">
            <div className="relative">
              <Input
                id="password"
                ref={attachPassword}
                type={showPassword ? "text" : "password"}
                autoComplete="current-password"
                className="pr-10 @max-3xs/signin:pr-[48px]! pointer-coarse:pr-12"
                value={password}
                onChange={(e) => onPassword(e.target.value)}
                required
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? "Hide password" : "Show password"}
                className="absolute top-1/2 right-1.5 flex size-8 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground focus-ring transition-colors hover:text-foreground @max-3xs/signin:right-0 @max-3xs/signin:[--spacing:4px] pointer-coarse:right-0 pointer-coarse:size-11"
              >
                {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              </button>
            </div>
            {/* Drawn at the label row's right edge, where Field's `trailing` would
              put it, but after the password in the document: in the label row,
              Tab went from Username to "Forgot it?" before the field. bottom-full
              and the field's own gap land it on that row. On touch screens the
              14px leaves 2px between the two 44px targets even when the
              centred form falls between whole pixels. Below 16rem the two
              labels no longer fit side by side, so recovery follows the field. */}
            <div className="absolute right-0 bottom-full mb-1.5 flex h-(--text-body--line-height) items-center @max-3xs/signin:static @max-3xs/signin:mb-0! @max-3xs/signin:h-auto @max-3xs/signin:justify-end @max-3xs/signin:[--spacing:4px] pointer-coarse:mb-3.5">
              <TextButton expanded={forgot} onClick={() => setForgot((v) => !v)}>
                Forgot it?
              </TextButton>
            </div>
          </div>
        </Field>
      </div>
      {forgot && <ForgotPassword username={username} />}
    </>
  )
}

/**
 * A forgotten password is recovered on the server, not here — there is no
 * mail to send a link to. Saying where, with the command filled in, is the
 * difference between a dead end and a thirty-second fix.
 */
function ForgotPassword({ username }: { username: string }) {
  const { copy, copied } = useCopy()
  const command = `sudo ./scripts/reset-password.sh ${username.trim().toLowerCase() || "USER"}`
  return (
    <div className="space-y-2 rounded-lg border border-hairline bg-surface-sunken p-3">
      <p className="text-hint leading-relaxed text-muted-foreground">
        Reset it from a shell on the server, in the dashboard&apos;s folder. The password you set
        there is the one you sign in with.
      </p>
      <div className="flex min-w-0 items-center gap-2 @max-3xs/signin:flex-col @max-3xs/signin:items-start">
        <code className="min-w-0 flex-1 truncate font-mono text-xs @max-3xs/signin:max-w-full @max-3xs/signin:wrap-anywhere @max-3xs/signin:whitespace-normal">
          {command}
        </code>
        <IconAction
          type="button"
          variant="ghost"
          size="icon-sm"
          label={copied ? "Copied" : "Copy command"}
          onClick={() => void copy(command)}
        >
          {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
        </IconAction>
      </div>
    </div>
  )
}

/**
 * The change an account owes. The current password is asked for only when
 * this page does not already hold it: an account that has just typed it on
 * the first step is not asked for it again thirty seconds later.
 */
function ChangePassword({
  knowsCurrent,
  current,
  onCurrent,
  next,
  onNext,
  repeat,
  onRepeat,
  busy,
  onSubmit,
}: {
  knowsCurrent: boolean
  current: string
  onCurrent: (value: string) => void
  next: string
  onNext: (value: string) => void
  repeat: string
  onRepeat: (value: string) => void
  busy: boolean
  onSubmit: (e: React.FormEvent) => void
}) {
  // Decided once, when the step opens; typing into the field must not hide it.
  const [askCurrent] = useState(!knowsCurrent)
  const checks = passwordChecks(next)
  const mismatch = repeat !== "" && next !== repeat
  return (
    <form onSubmit={onSubmit} className="space-y-4">
      {askCurrent && (
        <Field label="Current password" htmlFor="current-password">
          <Input
            id="current-password"
            type="password"
            autoComplete="current-password"
            value={current}
            onChange={(e) => onCurrent(e.target.value)}
            required
          />
        </Field>
      )}
      <Field label="New password" htmlFor="new-password">
        <Input
          id="new-password"
          type="password"
          autoFocus
          autoComplete="new-password"
          value={next}
          onChange={(e) => onNext(e.target.value)}
          required
        />
        <FieldChecks>
          <FieldCheck met={checks.long}>12 characters or more</FieldCheck>
          <FieldCheck met={checks.mixed}>three of upper, lower, digits, symbols</FieldCheck>
        </FieldChecks>
      </Field>
      {/* The mismatch is the field's error, so it is announced and the field
          is described by it, rather than a red line a reader cannot hear. */}
      <Field
        label="Repeat new password"
        htmlFor="repeat-password"
        error={mismatch ? "These do not match yet." : undefined}
      >
        <Input
          id="repeat-password"
          type="password"
          autoComplete="new-password"
          value={repeat}
          onChange={(e) => onRepeat(e.target.value)}
          required
        />
      </Field>
      <Button
        type="submit"
        size="lg"
        className="w-full"
        disabled={busy || !checks.ok || next !== repeat || !current}
        pending={busy}
      >
        Change password
        {!busy && <ArrowRight className="size-4" />}
      </Button>
    </form>
  )
}

function TextButton({
  onClick,
  expanded,
  children,
}: {
  onClick: () => void
  /** For a button that shows or hides a part of the step under it. */
  expanded?: boolean
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      aria-expanded={expanded}
      onClick={onClick}
      className="min-h-6 rounded-sm text-hint text-muted-foreground underline-offset-4 focus-ring transition-colors hover:text-foreground hover:underline pointer-coarse:min-h-11"
    >
      {children}
    </button>
  )
}
