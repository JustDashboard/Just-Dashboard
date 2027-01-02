import { cakeNumberProblem, type CakeNumbers } from "./cake-profile"
import type { UploadProfile } from "@/lib/network/traffic"

export type UploadDraft = Omit<UploadProfile, "overhead" | "mpu" | "rttMillis"> & CakeNumbers

/** A device's saved upload profile as the form's draft, or CAKE's egress defaults. */
export function uploadDraft(profile?: UploadProfile): UploadDraft {
  return {
    diffserv: profile?.diffserv ?? "besteffort",
    flowMode: profile?.flowMode ?? "dual-srchost",
    nat: profile?.nat ?? false,
    wash: profile?.wash ?? false,
    ackFilter: profile?.ackFilter ?? false,
    linkLayer: profile?.linkLayer ?? "noatm",
    overhead: String(profile?.overhead ?? 0),
    mpu: String(profile?.mpu ?? 0),
    rttMillis: String(profile?.rttMillis ?? 100),
  }
}

export function uploadProblem(draft: UploadDraft): string | undefined {
  const numberProblem = cakeNumberProblem(draft)
  if (numberProblem) return numberProblem
  if (
    !["besteffort", "diffserv3", "diffserv4"].includes(draft.diffserv) ||
    !["dual-srchost", "triple-isolate", "flows"].includes(draft.flowMode) ||
    !["noatm", "atm", "ptm"].includes(draft.linkLayer)
  )
    return "Choose a supported CAKE upload profile."
  return undefined
}

export function uploadProfile(draft: UploadDraft): UploadProfile {
  return {
    diffserv: draft.diffserv,
    flowMode: draft.flowMode,
    nat: draft.nat,
    wash: draft.wash,
    ackFilter: draft.ackFilter,
    linkLayer: draft.linkLayer,
    overhead: Number(draft.overhead),
    mpu: Number(draft.mpu),
    rttMillis: Number(draft.rttMillis),
  }
}
