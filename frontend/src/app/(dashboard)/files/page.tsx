"use client"

import { FileManager } from "@/components/files/file-manager"

// The file manager is a component of its own (`components/files/file-manager.tsx`)
// so another page can hold it inside one place: a container's Storage tab.
export default function FilesPage() {
  return <FileManager />
}
