import { utilisationTone } from "@/components/meter"
import type { Tone } from "@/components/tone"
import type { Snapshot } from "@/lib/types"

/**
 * One host sample. A missing source cannot report an idle device, and a mount
 * served by another machine has capacity but no local I/O counters.
 */
export function hostResourceValues({ cpu, memory, net, mounts }: Snapshot) {
  const available = memory.total > 0 ? (memory.available / memory.total) * 100 : null
  const memTone: Tone =
    available === null || available > 10 ? "default" : available <= 5 ? "danger" : "warning"
  const network = net.length
    ? net.reduce(
        (sum, n) => ({
          rx: sum.rx + n.recvRate,
          tx: sum.tx + n.sendRate,
          up: sum.up + Number(n.isUp),
        }),
        { rx: 0, tx: 0, up: 0 },
      )
    : null
  const local = mounts.filter((m) => !m.remote)
  const disk = local.length
    ? local.reduce(
        (sum, m) => ({
          read: sum.read + m.readRate,
          write: sum.write + m.writeRate,
          reads: sum.reads + (m.readOps ?? 0),
          writes: sum.writes + (m.writeOps ?? 0),
          // One saturated disk matters even when every other disk is idle.
          busy: Math.max(sum.busy, m.busyPercent ?? 0),
          await: Math.max(sum.await, m.readLatencyMs ?? 0, m.writeLatencyMs ?? 0),
        }),
        { read: 0, write: 0, reads: 0, writes: 0, busy: 0, await: 0 },
      )
    : null

  return {
    cpu: Number.isFinite(cpu.totalPercent)
      ? { value: cpu.totalPercent, tone: utilisationTone(cpu.totalPercent) }
      : null,
    memory: available === null ? null : { ...memory, tone: memTone },
    load:
      cpu.cores > 0 && Number.isFinite(cpu.loadAvg1)
        ? {
            value: cpu.loadAvg1,
            perCore: cpu.loadAvg1 / cpu.cores,
            tone: utilisationTone((cpu.loadAvg5 / cpu.cores) * 100),
          }
        : null,
    network,
    disk: disk && { ...disk, tone: utilisationTone(disk.busy) },
  }
}
