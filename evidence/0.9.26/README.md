# Just Dashboard 0.9.26 · Interface review

The screenshots use the browser test fixtures. The baseline is 0.9.24 (`5669d52e2`), the version reviewed on December 17. The updated build includes 0.9.25 and the proposed changes for 0.9.26. All interactions used mocked APIs.

## Five workflows

| Page | Desktop | Desktop | Phone | Phone |
| --- | --- | --- | --- | --- |
| Proxy · New site | [before · 1440](before/site-1440.png) | [after · 1440](after/site-1440.png) | [before · 390](before/site-390.png) | [after · 390](after/site-390.png) |
| Backup import | [before · 1440](before/backup-1440.png) | [after · 1440](after/backup-1440.png) | [before · 390](before/backup-390.png) | [after · 390](after/backup-390.png) |
| Just Hub · Permissions | [before · 1440](before/hub-1440.png) | [after · 1440](after/hub-1440.png) | [before · 390](before/hub-390.png) | [after · 390](after/hub-390.png) |
| Release comparison | [before · 1440](before/compare-1440.png) | [after · 1440](after/compare-1440.png) | [before · 390](before/compare-390.png) | [after · 390](after/compare-390.png) |
| Audit log | [before · 1440](before/audit-1440.png) | [after · 1440](after/audit-1440.png) | [before · 390](before/audit-390.png) | [after · 390](after/audit-390.png) |

- [Watch site creation](after/site.webm) through [routing](after/routing.png) and [review](after/review-site.png).
- [Watch a backup import](after/import.webm) through [archive selection](after/archives.png) and the [copy decision](after/review-import.png).

## Detail pages

Each route was opened at 390, 1279, 1280 and 1440 px. The links show the 1440 px view. At every width the checks found no sibling list or item switching arrows. The shell navigation stays in place. A job still has its runs, and a stack can still choose a media source.

| Example address | 0.9.24 | 0.9.26 |
| --- | --- | --- |
| `/backups/1` | [Before](before/detail-job.png) | [After](after/detail-job.png) |
| `/databases/1/access/app` | [Before](before/detail-account.png) | [After](after/detail-account.png) |
| `/databases/1/performance/sessions/52` | [Before](before/detail-session.png) | [After](after/detail-session.png) |
| `/databases/1/performance/statements/s2` | [Before](before/detail-statement.png) | [After](after/detail-statement.png) |
| `/databases/1/performance/tables/public.orders` | [Before](before/detail-table.png) | [After](after/detail-table.png) |
| `/deploy/7/settings/automation/previews/51` | [Before](before/detail-preview.png) | [After](after/detail-preview.png) |
| `/deploy/7/settings/domains/record/api.example.test` | [Before](before/detail-record.png) | [After](after/detail-record.png) |
| `/network/captures/cccccccccccccccccccccccccccccccc` | [Before](before/detail-capture.png) | [After](after/detail-capture.png) |
| `/network/connections/198.51.100.23` | [Before](before/detail-address.png) | [After](after/detail-address.png) |
| `/network/dns/services/dns-fixture` | [Before](before/detail-dns.png) | [After](after/detail-dns.png) |
| `/network/egress/providers` | [Before](before/detail-egress.png) | [After](after/detail-egress.png) |
| `/network/interfaces/ens3` | [Before](before/detail-interface.png) | [After](after/detail-interface.png) |
| `/network/interfaces/namespaces/named/lab?tab=routes` | [Before](before/detail-namespace.png) | [After](after/detail-namespace.png) |
| `/network/runs/baseline` | [Before](before/detail-run.png) | [After](after/detail-run.png) |
| `/network/traffic/containers/postgres?window=24h` | [Before](before/detail-traffic.png) | [After](after/detail-traffic.png) |
| `/network/traffic/ebpf/9101?type=cgroup_skb` | [Before](before/detail-ebpf.png) | [After](after/detail-ebpf.png) |
| `/network/vpn/wg0/peers/1?tab=history` | [Before](before/detail-peer.png) | [After](after/detail-peer.png) |
| `/network/vpn/wg0` | [Before](before/detail-tunnel.png) | [After](after/detail-tunnel.png) |
| `/packages/nginx` | [Before](before/detail-package.png) | [After](after/detail-package.png) |
| `/processes/4021` | [Before](before/detail-pid.png) | [After](after/detail-pid.png) |
| `/processes/pm2/api` | [Before](before/detail-pm2.png) | [After](after/detail-pm2.png) |
| `/processes/scheduled/cron/root:3` | [Before](before/detail-cron.png) | [After](after/detail-cron.png) |
| `/processes/scheduled/timers/certbot.timer` | [Before](before/detail-timer.png) | [After](after/detail-timer.png) |
| `/processes/services/postgresql.service` | [Before](before/detail-service.png) | [After](after/detail-service.png) |
| `/proxy/certificates/app.example.com` | [Before](before/detail-cert.png) | [After](after/detail-cert.png) |
| `/proxy/ports/tcp-5432` | [Before](before/detail-port.png) | [After](after/detail-port.png) |
| `/proxy/sites/app.example.com` | [Before](before/detail-site.png) | [After](after/detail-site.png) |
| `/proxy/streams/postgres-replica` | [Before](before/detail-stream.png) | [After](after/detail-stream.png) |
| `/system-users/groups/developers` | [Before](before/detail-group.png) | [After](after/detail-group.png) |
| `/system-users/user/ion` | [Before](before/detail-user.png) | [After](after/detail-user.png) |
