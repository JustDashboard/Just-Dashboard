import { ShieldOff } from "@/components/icons"
import { Notice } from "@/components/state"
import type { TerminalList } from "@/lib/types"

/** Keep the reason inside the fullscreen viewport and leave room to retry below it. */
export function TerminalNotices({
  list: { persistenceError, login, refused },
}: {
  list: Pick<TerminalList, "persistenceError" | "login" | "refused">
}) {
  if (!persistenceError && !login.error && !refused) return null
  return (
    <section
      aria-label="Terminal notices"
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the keyboard needs a stop to scroll through a long login failure
      tabIndex={0}
      className="max-h-1/3 shrink-0 space-y-1 overflow-y-auto overscroll-contain p-2 focus-ring-inset"
    >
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
            <p className="font-mono wrap-anywhere whitespace-pre-wrap">{refused.output}</p>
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
    </section>
  )
}
