"use client"

import { useMotionPaused } from "@/components/shell/motion-pause"
import { useFloatingSidebar } from "@/components/shell/flush-sidebar"
import { useSolidGlass } from "@/components/shell/solid-glass"
import { SettingSection } from "@/components/settings/setting-card"
import { SwitchRow, SwitchRows } from "@/components/settings/settings-column"
import { usePhoneScreen } from "@/hooks/use-mobile"

/**
 * How the product looks in this browser. Each switch acts as it is pressed and
 * is kept by the browser, so none of them waits for the page's Save. The last
 * two are in the account menu as well, where a reader in a hurry looks.
 */
export function Appearance() {
  const phone = usePhoneScreen()
  const [floating, setFloating] = useFloatingSidebar()
  const [solid, setSolid] = useSolidGlass()
  const [paused, setPaused] = useMotionPaused()
  return (
    <SettingSection title="Appearance" state="In this browser, as soon as you change it">
      <SwitchRows>
        {/* A phone has tabs along its foot in place of a sidebar. */}
        {!phone && (
          <SwitchRow
            title="Floating sidebar"
            info="On, the sidebar stands a little away from the window's edge. Off, it runs along the edge from top to bottom, and side panels do the same."
            checked={floating}
            onCheckedChange={setFloating}
          />
        )}
        <SwitchRow
          title="Reduce transparency"
          info="Draws the sidebar, menus and dialogs in solid colours."
          checked={solid}
          onCheckedChange={setSolid}
        />
        <SwitchRow
          title="Pause animations"
          info="Stops everything that moves on its own."
          checked={paused}
          onCheckedChange={setPaused}
        />
      </SwitchRows>
    </SettingSection>
  )
}
