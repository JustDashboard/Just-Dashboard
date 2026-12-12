import type { SSHDConfig } from "@/lib/types"
import type { Tone } from "@/components/tone"

/**
 * sshd's defaults for the directives the reading turns on, used where the
 * server does not send one: the values OpenSSH resolves when nothing sets
 * them, the same ones the SSH page reads by (`ssh-model`).
 */
const DEFAULTS: Record<string, string> = {
  passwordauthentication: "yes",
  permitrootlogin: "prohibit-password",
  permitemptypasswords: "no",
  kbdinteractiveauthentication: "yes",
}

/** A directive's value as sshd runs it: what the server sent, else sshd's default. */
export function sshSettingValue(config: SSHDConfig, key: string): string | undefined {
  const sent = config.settings.find((setting) => setting.key === key)?.value
  if (sent !== undefined && sent !== "") return sent.toLowerCase()
  // OpenSSH 8.7 renamed ChallengeResponseAuthentication; an older server
  // sends the old name for the same switch.
  if (key === "kbdinteractiveauthentication") {
    const old = config.settings.find((s) => s.key === "challengeresponseauthentication")?.value
    if (old) return old.toLowerCase()
  }
  return DEFAULTS[key]
}

/**
 * The SSH server in one line, for the Security overview's SSH row and the SSH
 * page: the riskiest fact about how a login reaches a shell, and where sshd
 * listens.
 *
 * Whether a password alone gets in, and whether root's does: root signing in
 * with a password is the red one; passwords at all are amber; keys only is the
 * expected answer and is plain. A password gets in through either door sshd
 * has for one: `PasswordAuthentication`, and keyboard-interactive through PAM,
 * which asks for the same password and is on by default where a distribution
 * leaves the directive commented out (Fedora). Whether PAM is behind it is the
 * server's own fact (`facts.usePam`, from `sshd -T`), as on the SSH page: the
 * two pages say the same word about the same server. A directive the server
 * does not send is sshd's own default.
 */
export function sshReading(
  config: SSHDConfig | undefined,
): { value: string; tone: Tone; hint: string } | undefined {
  if (!config) return undefined
  if (!config.available)
    return {
      value: "No SSH server",
      tone: "default",
      hint: config.error ?? "neither sshd nor its configuration was found",
    }
  const value = (key: string) => sshSettingValue(config, key)
  const pam = (config.facts?.usePam ?? value("usepam"))?.toLowerCase()
  const keyboard = value("kbdinteractiveauthentication") !== "no" && pam === "yes"
  const passwords = value("passwordauthentication") !== "no" || keyboard
  const rootByPassword = passwords && value("permitrootlogin") === "yes"
  const ports = config.ports.length > 0 ? config.ports : ["22"]
  const hint = `${ports.length === 1 ? "port" : "ports"} ${ports.join(", ")}`
  if (rootByPassword) return { value: "Root can sign in", tone: "danger", hint }
  if (passwords) return { value: "Passwords allowed", tone: "warning", hint }
  return { value: "Keys only", tone: "default", hint }
}
