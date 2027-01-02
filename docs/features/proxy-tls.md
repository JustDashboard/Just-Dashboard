# Proxy & TLS

Every domain nginx or Caddy serves, with the application it reaches, its certificate and its traffic beside it.

<a href="../readme/proxy.png"><img src="../readme/proxy.png" alt="Site cards showing reachability, encryption and traffic this hour above certificates and recent changes"></a>

<p align="center"><sub><b>Proxy overview</b> — sites, certificates and traffic this hour</sub></p>

## What you get

- The overview shows up to eight sites with their reachability, encryption and traffic this hour. Late checks update each card in place. Refresh to bring the most urgent sites to the top, or open **Sites** for the full list.
- Open the overview menu to see how old the readings are. If a source timed out, **Refresh** names it and lets you try again.
- Every site's requests read as one record, and every error log grouped by what went wrong
- Create a site or duplicate one in three steps. Choose what it serves, set up routing and review the configuration before saving
- On a phone, **Pick from running services** opens a search screen. Pick a service to
  fill the upstream, or close it to return to the draft.
- A site's Overview shows whether the proxy is enabled and whether a check reached its upstream.
  A missing local listener alone leaves the upstream status unknown
- Under **Settings**, use **File** to review changes and warnings. When a check names a field,
  **Edit field** takes you to it. Back returns to the checks with your changes intact
- In **Headers & pages**, closing a response editor keeps its draft in memory while you stay in
  the site's settings. Use **Save page** for each response, even if you have saved the site.
  **Reset draft** discards just that response's edits after confirmation
- If you switch views, follow a link or use **Search** with unsaved site or response edits,
  choose **Keep editing** to stay. This also applies when opening **TLS report** or a log file
  from the site's menu. **Rename and reload** asks before discarding drafts and changing
  the name. The same choice protects nginx settings when you leave by keyboard shortcut.
  Back and Forward can ask where your browser supports it. Save before refreshing the browser
- In **Configuration → Settings**, saving an nginx file or restoring a revision refreshes
  the settings automatically. Like **Read again**, this keeps your edits. If a setting you
  edited changed value or moved to another file, choose **Keep my draft** or
  **Use current value** before saving. A failed read leaves the last reading on screen.
- Sites written as ordinary config, with a builder for auth and access rules
- In **Sites**, choose **Review** beside the leftover route count to see which domains and files
  belong to deleted or archived deployments. Administrators confirm **Remove route** or **Remove all**
  separately. **Remove all** covers every leftover, even when Sites is filtered. A new deployment
  of the same domain takes it over automatically
- Choose **Review** beside pending nginx changes to see which files differ from the live configuration.
  Administrators can choose **Test config** or **Reload nginx**. A configuration error blocks reload.
  **Show nginx output** opens the complete, copyable test output when a notification offers it
- Certificates through certbot, including DNS wildcards, with runway at a glance
- Caddy's certificates listed with the projects that serve them. **Delete unused** opens a checklist
  with only unused Caddy certificates selected by default. Review the names, sources, paths and
  fingerprints before confirming. You can retry failed entries that are still unused.
- Before deleting or revoking a certificate, check which sites and streams use it. A change
  requires another review. A certificate renewed or replaced under the same name needs a new
  selection. **Delete** also asks again if the sites using a password file change.
- **Files** groups the public downloads for a certificate. Administrators can choose **Export key…**
  from the certificate's menu when a matching private key is available
- A live TLS report, streams, ports and per-site traffic
- In **Streams**, administrators can choose **Test** on a row. On a narrow list the
  results open separately. **View test result** returns to the last reading without
  repeating the test. A wider list shows the result in the traffic column.
- Alerts on renewals and certificate drift. Open **Rule coverage** under **Rules** to see what the alerts watch

<table>
<tr>
<td width="50%" valign="top">
<a href="../readme/proxy-sites.png"><img src="../readme/proxy-sites.png" alt="The sites page: every site one row with its hour, TLS, certificate and state, the chips counting what needs looking at"></a>
<p align="center"><b>Sites</b><br><sub>Ordinary config, with a builder beside it</sub></p>
</td>
<td width="50%" valign="top">
<a href="../readme/proxy-certificates.png"><img src="../readme/proxy-certificates.png" alt="Certificates one to a row with where each came from, who names it and when it expires, beside the views that issue and renew them"></a>
<p align="center"><b>Certificates</b><br><sub>Every certificate, with its runway</sub></p>
</td>
</tr>
</table>

<a href="../readme/proxy-tls.png"><img src="../readme/proxy-tls.png" alt="A live TLS report: the way the scan reached the name drawn from this server to the root, its findings, the certificate and how the grade was reached"></a>

<p align="center"><sub><b>TLS report</b> — the grade, and exactly how it was reached</sub></p>

---

<p align="center"><a href="network.md">← Network</a> &nbsp;·&nbsp; <a href="../../FEATURES.md"><b>All features</b></a> &nbsp;·&nbsp; <a href="security-backups.md">Security & backups →</a></p>
