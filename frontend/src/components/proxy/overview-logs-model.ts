import type { ProxyStatus } from "@/components/proxy/proxy-context"

/** The Logs pane's views, in the order its strip draws them. */
export type EdgeLogView = "requests" | "errors" | "files"

/**
 * The views this host's engines can answer. Requests needs an engine that
 * writes a request record the dashboard reads: nginx's sites, or the shared
 * Docker Caddy ingress. Errors is nginx's error logs, which a host with no
 * nginx has none of. Log files needs a file, a journal or a container to
 * read.
 */
export function edgeLogViews(
  status: Pick<ProxyStatus, "nginx" | "ingressContainer">,
  sources: readonly unknown[] | undefined,
): EdgeLogView[] {
  const views: EdgeLogView[] = []
  if (status.nginx || status.ingressContainer) views.push("requests")
  if (status.nginx) views.push("errors")
  if (sources && sources.length > 0) views.push("files")
  return views
}
