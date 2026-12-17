import { ShortSha } from "@/components/git/marks"
import { shortDigest } from "@/lib/format"
import { shortRevision } from "@/components/deploy/vocabulary"

/**
 * The source a release was built from, short: a commit as its sha, and an
 * image's digest — which is what an image, Compose or template release records
 * as its revision — as the digest's own short form rather than a commit's
 * seven characters, which would leave only "sha256:".
 */
export function ReleaseRevision({ revision }: { revision?: string }) {
  if (revision?.startsWith("sha256:")) {
    return <span className="shrink-0 font-mono">{shortDigest(revision)}</span>
  }
  return <ShortSha sha={shortRevision(revision)} />
}
