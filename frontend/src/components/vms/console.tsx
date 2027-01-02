"use client"

import { useEffect, useRef, useState } from "react"
import { CopyValue } from "@/components/copy"
import { READING } from "@/components/detail-frame"
import { Field } from "@/components/form"
import { DesktopDevice, Terminal } from "@/components/icons"
import { SecretField } from "@/components/secret-field"
import { Segments } from "@/components/segments"
import { EmptyState, Notice } from "@/components/state"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectItem } from "@/components/ui/select"
import { XtermPane } from "@/components/xterm-pane"
import { useAuth } from "@/hooks/use-auth"
import type { VMMachine } from "@/lib/types"
import { cn } from "@/lib/utils"
import { machinePath, nativeVMConsole, providerName } from "@/lib/vms"

import { SecretDocument } from "./cloud-fields"
import { VMDisplay } from "./display"

type Session = { targetToken: string } & (
  | { user: string; address: string; auth?: "key" }
  | { provider: "serial" | "shell" }
  | { display: "vnc"; name: string }
)

export function VMConsole({ machine, active }: { machine: VMMachine; active: boolean }) {
  return (
    <Console key={machinePath(machine.provider, machine.id)} machine={machine} active={active} />
  )
}

type Method = "serial" | "shell" | "ssh" | "vnc"
type SSHChoice = {
  targetToken: string
  method: "ssh"
  address: string
  auth: "key" | "password"
  login: string
}
type Choice = { targetToken: string; method: "serial" | "shell" | "vnc" } | SSHChoice

function sshChoice(machine: VMMachine, address: string): SSHChoice {
  return {
    targetToken: machine.targetToken ?? "",
    method: "ssh",
    address,
    auth: machine.ssh?.includes(address) ? "password" : "key",
    login: "",
  }
}

function connectionIssue(machine: VMMachine, native: VMMachine["console"], hasSSH: boolean) {
  if (!machine.targetToken) return "The provider could not verify this machine’s identity."
  if (machine.consoleDisabled) return "Console access is disabled for this machine."
  if (machine.state !== "running") return "Start the virtual machine to connect."
  if (native || machine.display === "vnc" || hasSSH) return
  if (machine.console)
    return "Opening the Multipass shell requires permission to start this machine."
  if (machine.cloud)
    return "SSH needs a public IP reported by the provider and a supported login method."
  return "No guest console or private SSH address is available. Check the guest agent, serial port and guest network."
}

const CONNECT = "h-auto min-h-(--control-h) w-fit max-w-full py-2 wrap-anywhere whitespace-normal"

function Console({ machine, active }: { machine: VMMachine; active: boolean }) {
  const targetToken = machine.targetToken ?? ""
  // Polling may return a new guest in the same provider slot. Only the
  // original identity and access method can keep a text session alive.
  const identity = machine.consoleIdentity || targetToken
  const [opened, setOpened] = useState<{ session: Session; identity: string }>()
  const session = opened?.session
  const setSession = (session: Session) => setOpened({ session, identity })
  const handshake = useRef<string | null>(null)
  useEffect(() => {
    if (!session) handshake.current = null
  }, [session])
  const disconnect = () => {
    handshake.current = null
    setOpened(undefined)
  }
  const addresses = [...new Set([...(machine.keySSH ?? []), ...(machine.ssh ?? [])])]
  const { can } = useAuth()
  const provider = nativeVMConsole(machine, can)
  const providerMode = provider === "serial" ? "Serial console" : "Guest shell"
  // The first address is a default only on arrival or a deliberate switch.
  // A refresh may reorder addresses, retire an address or change guest access.
  const [choice, choose] = useState<Choice | null>(() =>
    machine.display === "vnc"
      ? { method: "vnc", targetToken }
      : provider
        ? { method: provider, targetToken }
        : addresses.length
          ? sshChoice(machine, addresses[0])
          : null,
  )

  const problem = connectionIssue(machine, provider, addresses.length > 0)
  if (session) {
    const allowed =
      "display" in session
        ? machine.display === "vnc" && session.targetToken === targetToken
        : "address" in session
          ? (session.auth === "key" ? machine.keySSH : machine.ssh)?.includes(session.address)
          : session.provider === provider
    if (problem || !allowed || opened.identity !== identity) {
      setOpened(undefined)
      choose(null)
      return null
    }
  }

  if (session && "display" in session) {
    return (
      <VMDisplay
        path={`${machinePath(machine.provider, machine.id)}/display`}
        name={session.name}
        targetToken={session.targetToken}
        active={active}
        disconnect={disconnect}
      />
    )
  }

  if (session) {
    const remote = "address" in session ? session : undefined
    const label = remote ? `${remote.user}@${remote.address}` : machine.name
    return (
      <XtermPane
        flush
        active={active}
        visible={active}
        path={`${machinePath(machine.provider, machine.id)}/console`}
        query={
          remote ?? {
            targetToken: session.targetToken,
            allowStart:
              machine.provider === "multipass" &&
              "provider" in session &&
              session.provider === "shell"
                ? "1"
                : undefined,
          }
        }
        login={
          remote?.auth === "key"
            ? {
                take: () => {
                  const message = handshake.current
                  handshake.current = null
                  return message ?? undefined
                },
                discard: () => {
                  handshake.current = null
                },
              }
            : undefined
        }
        reconnectLabel={remote?.auth === "key" ? "Enter key again" : "Reconnect"}
        // A snapshot can change the token for the same guest. Changing the
        // query on every poll would tear down a healthy shell. Only an
        // explicit retry should open a socket with the latest token.
        onReconnect={
          remote?.auth === "key"
            ? disconnect
            : session.targetToken !== targetToken
              ? () => setSession({ ...session, targetToken })
              : undefined
        }
        className="min-h-0 flex-1"
        headerContent={
          <>
            <Terminal aria-hidden className="mx-1 size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate font-id text-xs" title={label}>
              {label}
            </span>
            <Button
              size="sm"
              variant="ghost"
              className="h-auto min-h-(--control-h) min-w-0 shrink py-1 wrap-anywhere whitespace-normal"
              onClick={disconnect}
            >
              Disconnect
            </Button>
          </>
        }
      />
    )
  }

  const ssh = choice?.method === "ssh" ? choice : undefined
  const hasPassword = !!ssh && machine.ssh?.includes(ssh.address)
  const hasKey = !!ssh && machine.keySSH?.includes(ssh.address)
  if (
    choice &&
    (problem ||
      choice.targetToken !== targetToken ||
      (ssh
        ? !addresses.length
        : choice.method === "vnc"
          ? machine.display !== "vnc"
          : choice.method !== provider))
  ) {
    choose(null)
    return null
  }
  if (ssh?.address && !(ssh.auth === "key" ? hasKey : hasPassword)) {
    // Even if the address returns later, require an explicit choice. This
    // unmounts the credential form before drawing the changed destination.
    choose(sshChoice(machine, ""))
    return null
  }
  const methods: { value: Method; label: string }[] = []
  if (machine.display === "vnc") methods.push({ value: "vnc", label: "Display" })
  if (provider) methods.push({ value: provider, label: providerMode })
  if (addresses.length) methods.push({ value: "ssh", label: "SSH" })
  return (
    <div
      data-slot="console-setup"
      className={cn(READING, "min-h-0 flex-1 overflow-y-auto pt-1 max-md:px-(--page-inset)")}
    >
      {problem ? (
        <EmptyState icon={Terminal} title="Console unavailable" description={problem} />
      ) : (
        <div className="flex max-w-xl min-w-0 flex-col gap-5">
          {!choice && (
            <Notice
              tone="warning"
              live="alert"
              title="Available connections changed. Choose a connection method."
            />
          )}
          {(!choice || methods.length > 1) && (
            <Segments<Method>
              label="Connection method"
              activation="manual"
              value={choice?.method ?? ""}
              options={methods}
              size="field"
              fill="auto"
              onChange={(method) =>
                choose(
                  method === "ssh" ? sshChoice(machine, addresses[0]) : { method, targetToken },
                )
              }
            />
          )}
          {ssh ? (
            <>
              <Field
                label="Guest address"
                hint="The dashboard connects from this server on port 22."
              >
                <Select
                  className="w-full"
                  value={ssh.address}
                  onValueChange={(address) => choose(sshChoice(machine, address))}
                  placeholder="Choose a guest address"
                >
                  {addresses.map((ip) => (
                    <SelectItem key={ip} value={ip}>
                      {ip}
                    </SelectItem>
                  ))}
                </Select>
              </Field>
              {!ssh.address && (
                <Notice
                  tone="warning"
                  live="alert"
                  title="The selected address or login method changed. Choose an address again."
                />
              )}
              {hasKey && hasPassword && (
                <Segments<"password" | "key">
                  label="SSH authentication"
                  activation="manual"
                  size="field"
                  options={[
                    { value: "password", label: "Password" },
                    { value: "key", label: "Private key" },
                  ]}
                  value={ssh.auth}
                  onChange={(auth) => choose({ ...ssh, auth })}
                  fill="auto"
                />
              )}
              {ssh.address && (
                <SSHLogin
                  key={`${ssh.auth}:${ssh.address}`}
                  choice={ssh}
                  active={active}
                  setLogin={(login) => choose({ ...ssh, login })}
                  connect={(message) => {
                    handshake.current = message
                    setSession({
                      targetToken: ssh.targetToken,
                      user: ssh.login.trim(),
                      address: ssh.address,
                      auth: ssh.auth === "key" ? "key" : undefined,
                    })
                  }}
                />
              )}
            </>
          ) : choice?.method === "vnc" ? (
            <>
              <Notice title="Graphical display" icon={DesktopDevice}>
                See the guest’s screen and control its keyboard and pointer over VNC. Other viewers
                may see your input. Sign out or lock the guest before disconnecting.
              </Notice>
              <Button
                type="button"
                className={CONNECT}
                disabled={!active}
                onClick={() =>
                  setSession({
                    display: "vnc",
                    name: machine.name,
                    targetToken: choice.targetToken,
                  })
                }
              >
                <DesktopDevice aria-hidden />
                Connect to display
              </Button>
            </>
          ) : choice && provider ? (
            <>
              <Notice title={providerMode} icon={Terminal}>
                {provider === "serial"
                  ? "This opens the guest’s serial port. Press Enter for a prompt. Sign out inside the guest before disconnecting so the next person cannot resume your login."
                  : `${providerName(machine.provider)} opens a shell inside the guest${machine.provider === "multipass" ? " as its default account" : " as root"}. Closing the connection ends this shell.`}
                {machine.provider === "multipass" &&
                  provider === "shell" &&
                  " Multipass may start this VM if it stops while connecting."}
              </Notice>
              <Button
                type="button"
                className={CONNECT}
                disabled={!active}
                onClick={() => setSession({ provider, targetToken: choice.targetToken })}
              >
                <Terminal aria-hidden />
                Connect
              </Button>
            </>
          ) : null}
        </div>
      )}
    </div>
  )
}

// Keep secrets inside this keyed form. A late read of a private-key file
// belongs to the old address and cannot repopulate a new login.
function SSHLogin({
  choice,
  active,
  setLogin,
  connect,
}: {
  choice: SSHChoice
  active: boolean
  setLogin: (login: string) => void
  connect: (message: string | null) => void
}) {
  const { address, login } = choice
  const key = choice.auth === "key"
  const [privateKey, setPrivateKey] = useState("")
  const [passphrase, setPassphrase] = useState("")
  const [fingerprint, setFingerprint] = useState("")
  const user = login.trim()
  const validUser = /^[a-zA-Z_][a-zA-Z0-9_.-]{0,63}$/.test(user)
  const validFingerprint = /^SHA256:[0-9a-zA-Z+/]{43}$/.test(fingerprint.trim())
  const tooLong = new TextEncoder().encode(passphrase).length > 1024
  const valid = active && validUser && (!key || (!!privateKey && validFingerprint && !tooLong))
  return (
    <form
      className="flex min-w-0 flex-col gap-5"
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault()
        if (!valid) return
        connect(
          key
            ? JSON.stringify({
                type: "vm-login-key",
                key: { privateKey, passphrase, fingerprint: fingerprint.trim() },
              })
            : null,
        )
      }}
    >
      <Field
        label="SSH username"
        error={login && !validUser ? "Enter a valid guest account name." : undefined}
      >
        <Input
          required
          value={login}
          onChange={(event) => setLogin(event.target.value)}
          autoCapitalize="none"
          autoComplete="off"
          spellCheck={false}
          maxLength={64}
          placeholder="ubuntu"
        />
      </Field>
      {key ? (
        <>
          <Notice title="Use a dedicated guest key">
            The dashboard server receives this key for one connection. It is never saved. Only
            continue if you trust this server.
          </Notice>
          <Field
            label="Guest host fingerprint"
            hint="Obtain the SHA256 fingerprint from a trusted console. Use the guest’s Ed25519 host key when available."
            error={
              fingerprint && !validFingerprint
                ? "Enter SHA256 followed by a colon and 43 base64 characters."
                : undefined
            }
          >
            <Input
              required
              value={fingerprint}
              onChange={(event) => setFingerprint(event.target.value)}
              placeholder="SHA256:…"
              autoCapitalize="none"
              spellCheck={false}
              autoComplete="off"
            />
          </Field>
          <SecretDocument
            label="SSH private key"
            value={privateKey}
            change={setPrivateKey}
            limit={8192}
          />
          {tooLong && (
            <Notice tone="danger" live="alert" title="The passphrase exceeds 1,024 bytes." />
          )}
          <SecretField
            id="vm-key-passphrase"
            label="Passphrase (optional)"
            shown={false}
            generate={false}
            copy={false}
            value={passphrase}
            onChange={setPassphrase}
          />
        </>
      ) : (
        <Notice title="Verify the guest fingerprint before signing in">
          Check it against a trusted copy on every connection. Enter a password or one-time code
          only at the SSH prompt.
        </Notice>
      )}

      {validUser && (
        <div className="space-y-1.5 text-hint text-muted-foreground">
          <p>To keep your private key on your device, run this in your own terminal.</p>
          <CopyValue label="SSH command" value={`ssh ${user}@${address}`} framed />
        </div>
      )}

      <Button type="submit" className={CONNECT} disabled={!valid}>
        <Terminal aria-hidden />
        Connect with SSH
      </Button>
    </form>
  )
}
