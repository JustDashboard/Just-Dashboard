# Workspace

A real terminal, files, Git on the server and on GitHub, drawings and your own computers, all in the same browser tab.

<a href="../readme/terminal.png"><img src="../readme/terminal.png" alt="Two terminal panes side by side showing the state of a Compose stack"></a>

<p align="center"><sub><b>Terminal</b> — persistent sessions and split panes</sub></p>

## Terminal

- A real terminal whose sessions survive the tab closing and dashboard restarts
- Split panes and drag-and-drop docking. On a narrow terminal, open **Terminal actions** to run Codex or Claude.
- In fullscreen on a phone, tap **Terminal** from Sessions, Files or Git to return to the shell and its fullscreen exit.
  The pane shortcuts still work after tapping **Fullscreen**. By default, use Ctrl+Alt+J for
  Files or Git and Ctrl+Alt+B for Sessions.
- Switch from **Files** to **Git** or **Terminal** and return to your draft. Closing an edited file asks before discarding unsaved changes.
- If switching branches changes or removes the file, **Save** keeps your draft and warns you. Switch back to the original version to retry, or copy your edits before reopening the file.
- In **Git** → **Pull requests**, a request says **checked out** only when its source repository, branch and commit match the checkout. Other forks with the same branch name still offer **Check out**.
- In **Files** on phones that support device Back, go back once to leave **Diff** and again to close the file. If you have unsaved edits, choose **Cancel** to keep editing.
- Use **Terminal actions** to copy the selection, save scrollback or clear the active pane. **Open working folder** takes you to Files when the shell reports its directory.

## Files and Git

- A file manager with search, previews, Monaco and image editors
- In the full file editor, opening **History** for the same file keeps your edits. If you
  follow a link or use **Search** to leave with changes, **Cancel** keeps the file open.
- Every file keeps its earlier versions: each save through the dashboard, and each backup that holds it, with a diff and a restore; an edit made in a shell between two saves is caught and labelled at the next one
- Folders and files that know the server: a container's volume, a site's root, a Git checkout with its uncommitted changes, a deployment's source, a database's data, and whether a backup covers it, each linked to its page
- Markdown shown rendered, CSV as a table; quick thumbnails for every photo, a gallery with a slideshow, and audio that plays as a queue while you browse
- Folders that follow the disk as other programs change them, uploads of any size that pause and carry on after a dropped connection, and links fetched straight onto the server
- On a phone, tap a folder to open it or check an item to start selecting. In the editor, tap the file name to see and copy its full path. **Find** searches the open file.
- In Git or Terminal, Ctrl-click or ⌘-click **Open in Files** in the file tree menu to open that folder in another tab.
- **Open full editor** carries your image edits over. If the original changes on the server, use **Save as** to keep both versions. On a phone, tap the format for export settings and **Save as**.
- Trash keeps recoverable items for 30 days. On a phone, **Restore** on the list shows the original path before you confirm. Open **Details** to delete one item permanently.
- **Empty Trash** waits for the current list. If items change, review the list again, even if the
  count stays the same. After a partial deletion, check the refreshed list for what remains.
- Use **Undo** (or Ctrl+Z) after moving an item to Trash, moving it to another folder, renaming it or copying it.
- Find that answers from an index of every name on the server, however big the tree
- A full Git workspace: staging by line, history, branches, conflicts, PR reviews
- Use **Stage** or **Unstage** beside a file. In its menu, **Discard** removes only unstaged edits and **Delete** removes an untracked file. Both ask first.
- **Discard all** shows the branch, commit and **Affected files**. Discard and Commit check the checkout again before acting. If the branch or changes moved on, review the new status. Select **Amend** again to amend a different commit.
- **Stage**, **Unstage**, **Push** and **Continue** check the checkout again when you press them. **Abort** shows the operation, branch and commit. If the operation changes while the question is open, read the new details before confirming.
- Open a stash to see its changes and commit ID. **Apply**, **Pop** and **Drop** follow that same stash when a newer one moves it down the list. If it disappears, the action stops.
- GitHub, GitLab and Gitea pull requests and Actions logs, with the screenshots and videos a pull request embeds drawn in place
- Review a file draft and return to the same place in the editor. Save with Ctrl+S or ⌘S. The file menu holds History, Blame and Discard draft.
- Keep editing while Git saves a file. If you reopen the draft before the save finishes, your later edits stay ready for the next save.
- If you edit or reopen a draft while **Review current file** reads the disk, the earlier review stops. Choose it again to compare your latest edits.
- Back keeps your conflict result in this tab. Reopen the same version of the conflict to continue editing or choose **Discard draft** to restore the original text. Reloading the tab or signing out clears the draft.
- GitHub, GitLab and Gitea keep your review draft while you switch between the conversation and changed files. The merge dialog shows the source, target and commit.
- On GitLab and Gitea, a new commit keeps your draft and asks you to choose again before approving, requesting changes or merging. **Change account** and **Disconnect** check the saved connection again before acting.
- In Local Git, you can start your next review while a GitHub comment is sending. Your new text and verdict stay in the form.
- Local Git uses the GitHub CLI's default repository, which can be the parent of your fork. If the repository, target branch or commit changes, review the request again before merging. **Test this pull request** checks that the project lists the same repository and request.
- **Push and open** compares the checked-out branch with its GitHub target. If a local revision or the push destination changes, check the branches again without losing your draft. The request keeps that target even if the GitHub CLI default changes during the push. Use separate remotes for a fork and its parent. **Yours is #…** follows the repository you push to, even when both branches have the same name.
- If GitHub declines a request after the push, the branch stays published. Check the branches again without losing your draft. In a shallow clone, a new branch can be published even when Git cannot set its upstream. The dashboard warns you when the request opened but tracking still needs attention. For GitLab and Gitea, push the branch before using **Open request**.
- On a phone, the row of names under the title switches between changes, history, branches, GitHub and files. When space is short, scroll past the changed files to reach the commit message and author.

## GitHub

**Local Git** is the checkouts on this server; **GitHub** is the repositories on GitHub, through an
App the dashboard sets up for itself and each person's own GitHub sign-in ([how to connect it](../guides/github.md)).

If you connected several GitHub accounts, tap your login on a phone to open the full-screen
account list. Switching accounts keeps the current view, such as **Pull requests**.

**Merge** shows the repository, branches and commit you reviewed. If the dashboard finds a
different repository, target branch or commit when you confirm, cancel and review the updated
request before merging.

- Your profile, **Recently pushed** repositories, GitHub's green contribution calendar with your streaks, your open pull requests, the reviews asked of you, the issues assigned to you and your public activity
- Every pull request and issue you opened, are assigned, are asked to review or are mentioned in, across every repository, open or closed; one in a repository listed here opens on its page, ready to merge or close
- Every repository your accounts and organisations reach as a card with its language's logo, stars, forks and open issues, what the App was given on each installation, counts of public and private, search, filters by owner, language, visibility and archived, and sorting
- New repositories with a README, a .gitignore template and a licence, under your account or an organisation
- A page per repository: an Overview of its recent commits with how each one's checks stand, open pull requests, README, its checkout on this server and languages in GitHub's colours, branches with their protection and rules, commits, pull requests with reviews and checks (merge, close, reopen), issues with labels, Actions (run a workflow with its inputs, re-run, cancel), its access (your role, what is held from you and why, collaborators and invitations), and its settings (a rename takes this server's checkouts with it), archiving, visibility and deletion
- A settings draft stays available across repository views. If a dashboard link or **Search**
  would leave the repository, choose **Keep editing** to stay. On a small screen you can
  scroll past the repository name and use **Show older** above **Save** and **Discard**.
- Every control checks your role on the repository and what the App was granted, and says which is missing when it is off
- Clone to server copies a repository into a Git root with a read-only token for that repository alone, and opens it in Local Git when it lands

<table>
<tr>
<td width="50%" valign="top">
<a href="../readme/git.png"><img src="../readme/git.png" alt="The Local Git workspace with staged changes and a diff"></a>
<p align="center"><b>Local Git</b><br><sub>Stage, review and ship from the browser</sub></p>
</td>
<td width="50%" valign="top">
<a href="../readme/files.png"><img src="../readme/files.png" alt="The file manager with a Markdown file previewed beside the listing"></a>
<p align="center"><b>Files</b><br><sub>Browse, preview and edit anywhere you allow</sub></p>
</td>
</tr>
</table>

## Drawings and computers

- In Excalidraw, edit drawings together, use the shared shape library from libraries.excalidraw.com and make diagrams from a description. Each drawing has a thumbnail.
- Choose **Add server item** to place a live card for the host, a project or a database. On a phone, **Add from this server** fills the screen in either orientation. **Back** returns to the drawing without adding a card.
- In Remote Desktop, pick a Windows PC, Mac or Linux desktop on your tailnet, or choose **Enter address** for another computer the server can reach.
- In the session tools, choose **Remote Desktop**, **Screen Sharing** or **VNC**, depending on the computer, for control and clipboard access. Remote Desktop (RDP) also supports file transfers. Choose **Stream** for video from Sunshine. Both modes list live performance readings as they arrive. If a stream has no picture after 30 seconds, choose **Use Control** to switch back.

<table>
<tr>
<td width="50%" valign="top">
<a href="../readme/excalidraw.png"><img src="../readme/excalidraw.png" alt="An Excalidraw drawing of a release path from the internet through Caddy to an app, its database and a backup"></a>
<p align="center"><b>Excalidraw</b><br><sub>Drawings kept on the server and edited together live</sub></p>
</td>
<td width="50%" valign="top">
<a href="../readme/remote-desktop.png"><img src="../readme/remote-desktop.png" alt="The Remote Desktop overview with four computers as cards and a desktop on the tailnet to add"></a>
<p align="center"><b>Remote Desktop</b><br><sub>Your own PCs and Macs in a tab, over Tailscale</sub></p>
</td>
</tr>
</table>

---

<p align="center"><a href="databases.md">← Databases</a> &nbsp;·&nbsp; <a href="../../FEATURES.md"><b>All features</b></a> &nbsp;·&nbsp; <a href="network.md">Network →</a></p>
