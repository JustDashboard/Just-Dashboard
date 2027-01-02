# Virtual machines

The reader can arrive through **Apps & code**, a local machine result in command search or a saved
machine link. `SIGNED_IN_SECTIONS` in `src/lib/sign-in-return.ts` preserves the path and selected
tab through sign-in. Creation inputs and console actions never carry over in a return link.
See [provider behavior and setup](../../../guides/vms.md), the [backend](../../backend/vms.md)
and the [registers](../patterns/registers.md).

| Entry point under `src/app/(dashboard)` | Task | Implementation in `src/components/vms` |
| --- | --- | --- |
| `/vms` | Read the fleet and find a machine or provider | `fleet.tsx`, `machine-list.tsx`, `provider-directory.tsx` |
| `/vms/[provider]` | Inspect one manager, install it or connect an account | `fleet.tsx` with scoped inventory, `provider-setup.tsx` and `cloud-fields.tsx` |
| `/vms/new` | Choose a source, configure a machine and review creation | `create.tsx`, `create-fields.tsx` and `creation-jobs.tsx` |
| `/vms/[provider]/[id]` | Read a guest, manage snapshots or use its console | `machine.tsx`, `overview.tsx`, `resources.tsx`, `console.tsx` and `display.tsx` |

## Implementation

- Fleet, provider and machine pages use the reading register. The provider directory and per-provider
  setup share the same reported readiness. Keep an unavailable source visible alongside healthy
  results. Guest Overview and Snapshots use `READING_SCROLL` on their tab panels so rows stay
  inside the scrolling area on rotation and at 200% text.
  A readable Incus or LXD service can lack a VM driver. Show the provider warning and
  use the reported creation mode to decide whether to offer **New VM**. The process observer
  has its own view, separate from the managed count. Machine rows
  expose the state and identity before secondary facts and keep actions in the row menu on phones.
  Both search fields commit their pending filters on blur. A later history write can cancel navigation
  when a reader opens a machine or provider while the search is still settling.
- Creation uses the flow register. The provider, current step and optional clone source can be linked.
  On the local image path, put the commands after the fields on both Source and Settings. A
  pinned bar can intercept a tap on **Image alias** or **Name** on a landscape phone. Check both
  edges of each field before the first swipe and after going back. Long source lists keep their
  sticky commands.
  Review uses a ruled `DetailList` so long values can wrap or stack below their labels.
  Back from Review keeps the draft and brings the restored field fully into view.
  Check the full height of Name in landscape, including its lower edge.
  The shared file `Input` in `SecretDocument` gives account and SSH key files a 44px touch target.
  Keep credentials, login material and configuration drafts out of URLs. `src/lib/vms-create.ts` owns
  validation and the shape sent to the server. Bind choices to the account that returned them. A
  change of source or account invalidates dependent selections. A linked Libvirt or VirtualBox
  source with unknown fleet state needs a detail read before selection. Review reads it again.
  Keep the submission guard and draft mounted through inventory refreshes while creation is
  pending. Follow accepted jobs by ID. Confirm a request to stop creation and explain what can
  keep running.
- `src/lib/types/vms.ts` describes the API. `src/lib/vms.ts` holds route construction, provider names,
  filtering, capability checks and action comparisons. Keep route IDs opaque. Use `displayID` when
  showing a provider's native ID. `actions.tsx` handles both row and header actions. Read the guest
  before showing a confirmation and preserve that review token on submit. Never silently retry a
  refused destructive action with the next poll's token. Distinguish snapshots sharing a name by
  ID and creation time and respect each snapshot's restore and deletion flags.
- `Console` is an explicit-connection workbench. In **Connection method** and **SSH authentication**,
  the arrow keys move focus without clearing a draft. A click, Space or Enter selects the method.
  Switching away from key authentication clears the key fields. The text client uses `xterm-pane.tsx`. The SSH
  key challenge consumes a one-use message before enabling terminal input. Recheck each open
  text session against the guest identity, running state and permitted access methods on refresh,
  even while hidden. A changed SSH address, withdrawn login method or identity conflict closes
  the socket. A new snapshot can change the target token on an otherwise identical guest. Keep
  the text session alive and use the new token only when the reader asks to reconnect. Key login
  always requires a fresh submission.
- `SecretDocument` accepts a complete paste or file for cloud credentials and SSH keys.
  Editing the mask discards the previous document and invalidates pending file reads.
- The display client dynamically imports the local noVNC package. `display-client.tsx` owns connection events and
  disposal. `src/lib/vms-display.ts` handles display input. The graphical surface receives keyboard
  events only when focused. The phone keyboard sends committed text once. Keep composition drafts
  and the keys that select a candidate in the browser. Keep view-only, disconnect and focus release
  accessible from the keyboard.
  Third-party notices and source information live under `public/licenses/novnc.txt`.
- Feature key `vms` lives in `src/lib/features.ts` and the signed-in shell nav. Command search only
  requests `/vms?local=1`. Searching for a connected cloud guest is a deliberate visit to this area.

## Verification

Run `bun test src/lib/vms.test.js src/lib/vms-display.test.js` for the pure behavior. Against a
standalone build, `vms.spec.ts`, `vms-access.spec.ts` and `vms-display.spec.ts` cover the routes,
permissions, stale confirmations, account forms, small screens and console protocols. The display
fixture speaks RFB over a test socket. Keep the accessibility, command search and design-system
contracts in the changed-file selection. Review both phone and desktop widths with long guest names,
missing managers, unavailable credentials, modal focus and the virtual keyboard.
