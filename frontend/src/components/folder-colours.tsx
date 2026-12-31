"use client"

import { createContext, useContext } from "react"

/**
 * The colours a folder can be labelled in, and the labels this server's folders
 * carry. Apart from the drawings (`file-icon.tsx`) because the shell reads the
 * labels once for every page, and most pages draw no file: with them in one
 * module, the glyph and name of every file format came along to all of them.
 */
export const FOLDER_COLOURS = [
  "blue",
  "teal",
  "green",
  "yellow",
  "orange",
  "red",
  "pink",
  "purple",
  "graphite",
] as const
export type FolderColour = (typeof FOLDER_COLOURS)[number]

export const FOLDER_COLOUR_NAMES: Record<FolderColour, string> = {
  blue: "Blue",
  teal: "Teal",
  green: "Green",
  yellow: "Yellow",
  orange: "Orange",
  red: "Red",
  pink: "Pink",
  purple: "Purple",
  graphite: "Graphite",
}

/**
 * The labels the operator gave folders on this server, by path, and the
 * default colour chosen for all of them.
 *
 * A context rather than a prop because a folder is drawn in seven places —
 * the rows, the tiles, the inspector, the strip, the sidebar, the finder, the
 * viewer — and a label that reached only the ones someone remembered to
 * thread it through is a folder that is red in the listing and blue beside it.
 */
const FolderColours = createContext<{
  colours: Record<string, string>
  defaultColour?: FolderColour
}>({
  colours: {},
})

export function FolderColourProvider({
  colours,
  defaultColour,
  children,
}: {
  colours: Record<string, string>
  defaultColour?: string
  children: React.ReactNode
}) {
  return (
    <FolderColours value={{ colours, defaultColour: validFolderColour(defaultColour) }}>
      {children}
    </FolderColours>
  )
}

export const validFolderColour = (value: string | undefined): FolderColour | undefined =>
  (FOLDER_COLOURS as readonly string[]).includes(value ?? "") ? (value as FolderColour) : undefined

export const useFolderColours = () => useContext(FolderColours)
