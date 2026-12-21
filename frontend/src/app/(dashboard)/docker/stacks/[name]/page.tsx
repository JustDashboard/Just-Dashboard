import { redirect } from "next/navigation"
import { StackPage } from "@/components/docker/stack-detail"
import { decodeSegment } from "@/lib/route-params"

export default async function DockerStackPage({
  params,
  searchParams,
}: {
  params: Promise<{ name: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  // Accept shared ?tabs= links without leaving a second view in the address
  // that could take over when the reader goes back to the bare Overview.
  const { tabs, ...rest } = await searchParams
  if (tabs !== undefined) {
    const { name } = await params
    const query = new URLSearchParams()
    for (const [key, value] of Object.entries(rest)) {
      if (Array.isArray(value)) value.forEach((v) => query.append(key, v))
      else if (value !== undefined) query.set(key, value)
    }
    if (!query.has("tab")) query.set("tab", Array.isArray(tabs) ? tabs[0] : tabs)
    redirect(`/docker/stacks/${encodeURIComponent(decodeSegment(name))}?${query}`)
  }
  return <StackPage />
}
