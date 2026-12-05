package backups

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"regexp"
	"strings"
)

// Partner jobs (hub-link-protocol.md 7.9.3). A linked Just Hub may pair this
// server with another on the same tailnet, a keeper, and ask for a copy of
// one of its jobs that writes there over SFTP. The copy is an ordinary job
// with three things it can never lose: it writes to SFTP, it encrypts every
// archive with this server's archive key, and it only ever reaches an
// address on the tailnet. What a hub that was taken over could do with the
// capability on is then to put ciphertext on a machine already inside the
// owner's network.

// ErrPartnerEncryption is an edit that would stop a partner job encrypting.
var ErrPartnerEncryption = errors.New("a partner job always encrypts its archives: they are kept on another server")

// ErrNotTailnet is a partner job's server that is not on the tailnet.
var ErrNotTailnet = errors.New("a partner job only writes to a server on the tailnet")

// ErrPartnerPin is a partner job without its keeper's host key: the key
// comes with the pairing and is never learnt from the first connection.
var ErrPartnerPin = errors.New("a partner job keeps its keeper's host key; it cannot be forgotten or left out")

var (
	// tailnetV4 is where tailnet IPv4 addresses are, and tailnetV6 the IPv6
	// range Tailscale gives the same machines; a MagicDNS name resolves to
	// one of each.
	tailnetV4 = netip.MustParsePrefix("100.64.0.0/10")
	tailnetV6 = netip.MustParsePrefix("fd7a:115c:a1e0::/48")
	// partnerIDRule is a server id as the hub link names one.
	partnerIDRule = regexp.MustCompile(`^[0-9A-Za-z][0-9A-Za-z-]{7,63}$`)
)

// lookupNetIP resolves a partner's name; tests replace it.
var lookupNetIP = func(ctx context.Context, host string) ([]netip.Addr, error) {
	return net.DefaultResolver.LookupNetIP(ctx, "ip", host)
}

// TailnetAddress reports whether a is a tailnet address.
func TailnetAddress(a netip.Addr) bool {
	a = a.Unmap()
	return tailnetV4.Contains(a) || tailnetV6.Contains(a)
}

// PartnerAddress is where a partner job dials host: the address itself when
// it is a tailnet IPv4 address, or, for a name, the first address it
// resolves to when every one of them is on the tailnet (IPv4 first). Anything
// else is ErrNotTailnet. It is asked when the hub's command runs and again
// every time the job connects, and the job dials the address it returns, so
// a name cannot be pointed elsewhere between the check and the dial.
func PartnerAddress(ctx context.Context, host string) (netip.Addr, error) {
	host = strings.Trim(strings.TrimSpace(host), "[]")
	if host == "" {
		return netip.Addr{}, ErrNotTailnet
	}
	if a, err := netip.ParseAddr(host); err == nil {
		a = a.Unmap()
		if !a.Is4() || !tailnetV4.Contains(a) {
			return netip.Addr{}, fmt.Errorf("%w: %s is not a tailnet IPv4 address (100.64.0.0/10)", ErrNotTailnet, host)
		}
		return a, nil
	}
	addrs, err := lookupNetIP(ctx, host)
	if err != nil {
		return netip.Addr{}, fmt.Errorf("%w: %s does not resolve: %v", ErrNotTailnet, host, err)
	}
	if len(addrs) == 0 {
		return netip.Addr{}, fmt.Errorf("%w: %s has no address", ErrNotTailnet, host)
	}
	var v4, v6 netip.Addr
	for _, a := range addrs {
		a = a.Unmap()
		if !TailnetAddress(a) {
			return netip.Addr{}, fmt.Errorf("%w: %s resolves to %s, which is not on the tailnet", ErrNotTailnet, host, a)
		}
		if a.Is4() && !v4.IsValid() {
			v4 = a
		} else if a.Is6() && !v6.IsValid() {
			v6 = a
		}
	}
	if v4.IsValid() {
		return v4, nil
	}
	return v6, nil
}

// checkPartner holds a partner job to what it must stay: SFTP, encrypted, a
// keeper named by a server id, and a host that is a tailnet address when it
// is an address at all (a name is resolved when the job connects).
func checkPartner(j *Job) error {
	if j.Peer == "" {
		return nil
	}
	if !partnerIDRule.MatchString(j.Peer) || j.SourceJobID < 1 {
		return errors.New("a partner job names its keeper and the job it copies")
	}
	if j.TargetKind != TargetSFTP {
		return errors.New("a partner job writes to its keeper over SFTP; its destination cannot be changed to another kind")
	}
	if !j.Encrypt {
		return ErrPartnerEncryption
	}
	if j.ForgetHostKey {
		return ErrPartnerPin
	}
	if a, err := netip.ParseAddr(strings.Trim(j.Target.Host, "[]")); err == nil && !TailnetAddress(a) {
		return fmt.Errorf("%w: %s is not a tailnet address", ErrNotTailnet, j.Target.Host)
	}
	return nil
}

// checkPartnerPin runs once the destination is prepared: a partner job
// always carries its keeper's host key, so it is never trusted on first use.
func checkPartnerPin(j *Job) error {
	if j.Peer != "" && j.Target.HostKey == "" {
		return ErrPartnerPin
	}
	return nil
}

// partnerDialAddress is the address a partner job's SFTP connection dials,
// checked again now; for any other job, its destination as written.
func partnerDialAddress(ctx context.Context, job *Job) (string, error) {
	if job.Peer == "" {
		return job.Target.sftpAddress(), nil
	}
	a, err := PartnerAddress(ctx, job.Target.Host)
	if err != nil {
		return "", err
	}
	t := job.Target
	t.Host = a.String()
	return t.sftpAddress(), nil
}

// PartnerJob is the partner job that copies source to keeper, or ErrNotFound.
func (s *Store) PartnerJob(ctx context.Context, keeper string, source int64) (*Job, error) {
	var id int64
	err := s.st.DB.QueryRowContext(ctx,
		`SELECT id FROM backup_jobs WHERE peer = ? AND source_job_id = ? ORDER BY id LIMIT 1`, keeper, source).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return s.Get(ctx, id)
}

// PartnerJobs are every partner job that writes to keeper, oldest first.
func (s *Store) PartnerJobs(ctx context.Context, keeper string) ([]*Job, error) {
	rows, err := s.st.DB.QueryContext(ctx, `SELECT id FROM backup_jobs WHERE peer = ? ORDER BY id`, keeper)
	if err != nil {
		return nil, err
	}
	var ids []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return nil, err
		}
		ids = append(ids, id)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	out := make([]*Job, 0, len(ids))
	for _, id := range ids {
		j, err := s.Get(ctx, id)
		if errors.Is(err, ErrNotFound) {
			continue
		}
		if err != nil {
			return nil, err
		}
		out = append(out, j)
	}
	return out, nil
}

// ErrPartnerBusy is a pairing that cannot be taken apart now, because a run
// of one of its jobs, or a restore test of one of their runs, is under way.
var ErrPartnerBusy = errors.New("a partner job is running")

// PartnerBusyError names the partner job that is running.
type PartnerBusyError struct{ Job string }

func (e *PartnerBusyError) Error() string { return "partner job " + e.Job + " is running" }
func (e *PartnerBusyError) Unwrap() error { return ErrPartnerBusy }

// DeletePartnerJobs deletes every partner job that writes to keeper, with
// their runs, or none of them: while any is running, or a restore test of
// one of its runs is (Delete's own rule), it answers a *PartnerBusyError and
// deletes nothing. The check and the deletions are one transaction, and the
// writer takes its lock when the transaction begins (_txlock=immediate), so
// a run cannot start between them: StartRun either commits first, and is
// seen, or after, and finds its job gone (the foreign key refuses it). It
// answers the jobs it deleted, oldest first.
func (s *Store) DeletePartnerJobs(ctx context.Context, keeper string) ([]*Job, error) {
	jobs, err := s.PartnerJobs(ctx, keeper)
	if err != nil || len(jobs) == 0 {
		return nil, err
	}
	tx, err := s.st.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var busy string
	err = tx.QueryRowContext(ctx, `SELECT j.name FROM backup_jobs j WHERE j.peer = ? AND (
 EXISTS (SELECT 1 FROM backup_runs WHERE job_id = j.id AND status = 'running')
 OR EXISTS (SELECT 1 FROM backup_restore_tests t JOIN backup_runs r ON r.id = t.run_id
  WHERE r.job_id = j.id AND t.state IN ('running','cleanup_failed')))
 ORDER BY j.id LIMIT 1`, keeper).Scan(&busy)
	switch {
	case err == nil:
		return nil, &PartnerBusyError{Job: busy}
	case !errors.Is(err, sql.ErrNoRows):
		return nil, err
	}
	// The jobs read before the transaction are the ones it deletes; one
	// made since is left for the next removal rather than deleted unseen.
	deleted := make([]*Job, 0, len(jobs))
	for _, j := range jobs {
		res, err := tx.ExecContext(ctx, `DELETE FROM backup_jobs WHERE id = ? AND peer = ?`, j.ID, keeper)
		if err != nil {
			return nil, err
		}
		if n, _ := res.RowsAffected(); n == 1 {
			deleted = append(deleted, j)
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return deleted, nil
}

// Peers are the keepers this server's partner jobs write to, each once, in
// the order they were first paired. A lane that moves an app (hub 0.8) asks
// it which servers already hold this server's backups.
func (s *Store) Peers(ctx context.Context) ([]string, error) {
	rows, err := s.st.DB.QueryContext(ctx, `SELECT peer FROM backup_jobs WHERE peer != '' GROUP BY peer ORDER BY MIN(id)`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var p string
		if err := rows.Scan(&p); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// RetargetPartner points a partner job at its keeper's address as the hub
// gave it again: the destination, its pinned host key, the key it signs in
// with, and the keeper's name. Everything else about the job stays.
func (s *Store) RetargetPartner(ctx context.Context, id int64, target TargetConfig, secrets *TargetSecrets, peerName string) (*Job, error) {
	current, err := s.Get(ctx, id)
	if err != nil {
		return nil, err
	}
	if current.Peer == "" {
		return nil, errors.New("not a partner job")
	}
	next := *current
	next.Target = target
	next.Encrypt = true
	if _, err := s.Update(ctx, id, &next, secrets); err != nil {
		return nil, err
	}
	if _, err := s.st.DB.ExecContext(ctx, `UPDATE backup_jobs SET peer_name = ? WHERE id = ?`, peerName, id); err != nil {
		return nil, err
	}
	return s.Get(ctx, id)
}
