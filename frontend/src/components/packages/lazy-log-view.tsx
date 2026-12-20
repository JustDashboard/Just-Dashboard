"use client"

import dynamic from "next/dynamic"
import { LoadingRows } from "@/components/loading"

// Both the inventory and a single package only need the log reader on its tab.
export const PackageLogView = dynamic(
  () => import("@/components/packages/log-view").then((m) => m.PackageLogView),
  { ssr: false, loading: () => <LoadingRows rows={4} label="Reading package log" /> },
)
