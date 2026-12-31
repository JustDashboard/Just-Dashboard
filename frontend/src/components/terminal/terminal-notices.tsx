import { ShieldOff } from "@/components/icons"
import { Notice } from "@/components/state"
import type { TerminalList } from "@/lib/types"

/** What stops a new shell from opening on this server, above the workbench. */
export function TerminalNotices({
  list: { persistenceError, login, refused },
}: {
  list: Pick<TerminalList, "persistenceError" | "login" | "refused">
}) {
  if (!persistenceError && !login.error && !refused) return null
  return (
    <div className="space-y-1 px-2 pt-2">
      {persistenceError && (
        <Notice icon={ShieldOff} tone="danger" live="alert" title="New terminals are unavailable">
          {persistenceError}. Existing sessions keep running on the server.
        </Notice>
      )}
      {login.error && (
        <Notice icon={ShieldOff} tone="danger" title="No account to log in as">
          {login.error} Set <code className="font-mono">JD_TERMINAL_USER</code> to an account that
          exists.
        </Notice>
      )}
      {refused && (
        <Notice
          icon={ShieldOff}
          tone="danger"
          live="alert"
          title={`The shell for ${refused.user} closed as soon as it opened`}
        >
          {refused.output ? (
            <p className="font-mono whitespace-pre-wrap">{refused.output}</p>
          ) : (
            <p>
              <code className="font-mono">{refused.shell}</code> ended without saying why.
            </p>
          )}
          <p>
            Fix this on the server and open a session again
            {refused.user === login.user && (
              <>
                , or set <code className="font-mono">JD_TERMINAL_USER</code> to an account that can
                log in
              </>
            )}
            .
          </p>
        </Notice>
      )}
    </div>
  )
}
