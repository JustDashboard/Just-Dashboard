# Proxy & TLS

Every domain nginx or Caddy serves, with the application it reaches, its certificate and its traffic beside it.

<a href="../readme/proxy.png"><img src="../readme/proxy.png" alt="Site cards showing reachability, encryption and traffic this hour above certificates and recent changes"></a>

<p align="center"><sub><b>Proxy overview</b> — sites, certificates and traffic this hour</sub></p>

## What you get

- The overview shows up to eight sites with their reachability, encryption and traffic this hour. Late checks update each card in place. Refresh to bring the most urgent sites to the top, or open **Sites** for the full list.
- Open the overview menu to see how old the readings are. If a source timed out, **Refresh** names it and lets you try again.
- Every site's requests read as one record, and every error log grouped by what went wrong
- Create a site or duplicate one in three steps. Choose what it serves, set up routing and review the configuration before saving
- Sites written as ordinary config, with a builder for auth and access rules
- In **Sites**, choose **Review** beside the leftover route count to see which domains and files
  belong to deleted or archived deployments. Administrators confirm **Remove route** or **Remove all**
  separately. **Remove all** covers every leftover, even when Sites is filtered. A new deployment
  of the same domain takes it over automatically
- Choose **Review** beside pending nginx changes to see which files differ from the live configuration.
  Administrators can choose **Test config** or **Reload nginx**. A configuration error blocks reload
- Certificates through certbot, including DNS wildcards, with runway at a glance
- Caddy's certificates listed with the projects that serve them. **Delete unused** opens a checklist
  with only unused Caddy certificates selected by default
- A live TLS report, streams, ports and per-site traffic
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
