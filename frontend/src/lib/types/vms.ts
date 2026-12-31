export type VMInventory = {
  providers: VMProvider[]
  machines: VMMachine[]
}

export type VMInstallMedium = { id: string; name: string; network: string; display?: "vnc" }

export type VMProvider = {
  consoleDisabled?: boolean
  installMedia?: VMInstallMedium[]
  mediaMessage?: string
  observations?: boolean
  id: string
  name: string
  tool: string
  scope: string
  status: "ready" | "missing" | "unavailable" | "disconnected"
  cloud?: boolean
  connected?: boolean
  connectionDraft?: string
  revision?: string
  fields?: VMCloudField[]
  setupUrl?: string
  message?: string
  create?: "clone" | "image" | "cloud"
}

export type VMAction =
  | "start"
  | "shutdown"
  | "restart"
  | "pause"
  | "resume"
  | "force-stop"
  | "delete"
  | "undefine"
  | "snapshot"
  | "restore"
  | "delete-snapshot"
  | "resize"
  | "enable-autostart"
  | "disable-autostart"
  | "clone"

export type VMMachine = {
  targetToken?: string
  consoleIdentity?: string
  externalId?: string
  cloud?: boolean
  id: string
  provider: string
  name: string
  project?: string
  state: "running" | "stopped" | "paused" | "suspended" | "template" | "unknown"
  cpus?: number
  memoryMiB?: number
  diskGiB?: number
  os?: string
  addresses?: string[]
  actions: VMAction[]
  display?: "vnc"
  console?: "shell" | "serial"
  ssh?: string[]
  keySSH?: string[]
  consoleDisabled?: boolean
  autostart?: boolean
  note?: string
  disks?: VMDisk[]
  networks?: VMNetwork[]
  snapshots?: VMSnapshot[]
}

export type VMDisk = {
  name: string
  sizeGiB?: number
  format?: string
}

export type VMNetwork = {
  name: string
  mac?: string
  network?: string
  addresses?: string[]
}

export type VMSnapshot = {
  noRestore?: boolean
  noDelete?: boolean
  id: string
  name: string
  created?: string
}

export type VMCreateRequest = {
  sourceToken?: string
  revision?: string
  options?: Record<string, string>
  name: string
  source: string
  cpus?: number
  memoryMiB?: number
  diskGiB?: number
  vmid?: number
}

export type VMChange = {
  action: Exclude<VMAction, "clone">
  snapshot?: string
  cpus?: number
  memoryMiB?: number
}

export type VMCloudField = {
  key: string
  label: string
  help?: string
  placeholder?: string
  secret?: boolean
  multiline?: boolean
  optional?: boolean
  options?: { value: string; label: string }[]
}

export type VMCloudChoices = { revision: string; fields: VMCloudField[] }

export type VMSetup = {
  additions?: { name: string; architecture: string; version: string }[]
  provider: string
  method: "apt" | "snap" | "manual"
  canInstall: boolean
  reason: string
  toolDetected: boolean
  kvm: boolean
  packages: string[]
  requirements: string[]
  nextSteps: string[]
  docsURL: string
  command?: string
  plan?: string
}
