package proxysvc

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accesslog"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
	"github.com/Wayy01/Just-Dashboard/backend/internal/logsx"
)

// The request record, read back.
//
// Where it lives depends on which ingress is serving the deployment, and the
// difference is real rather than cosmetic: managed host nginx writes the stock
// `combined` format to a file under /var/log/nginx that logrotate owns, while
// the Docker Caddy ingress writes JSON inside its own persistent volume, which
// this process can only reach through the container. Both are hidden behind
// accesslog.Reader, and the store above them reads each byte once.
//
// Both readers address a file by what it is rather than where it is. A roll
// renames the file the reader was following and puts a new one at its path;
// a reader that reopened the path would read the new file from the old
// offset and never see the old file's tail. So a read names the generation it
// wants by inode, finds it among that route's generations, and holds it open
// while it reads — an open file keeps its inode however it is renamed.

const (
	accessDriverCaddy = "docker-caddy"
	accessDriverNginx = "nginx"
)

// AccessLogReader resolves which ingress serves the route and returns a reader
// over its record, with the facts the page needs about that record.
func (s *Service) AccessLogReader(ctx context.Context, name string) (accesslog.Reader, accesslog.Facts, error) {
	// A tailnet-only environment that names its visitors is served by the
	// tailnet gate, whose Caddy keeps its record the way the ingress does.
	if gate, err := s.gateContainer(ctx); err == nil && gate != nil && tailnetGateNameRe.MatchString(name) {
		if path, err := dockerCaddyRoutePath(name); err == nil {
			if _, exists, err := gate.read(ctx, path); err == nil && exists {
				logPath, err := dockerCaddyAccessLogPath(name)
				if err != nil {
					return nil, accesslog.Facts{}, err
				}
				facts := accesslog.Facts{Driver: accessDriverCaddy, Format: accesslog.FormatCaddyJSON, Latency: true, Path: logPath, Container: gate.ID}
				return &caddyAccessLog{edge: *gate, path: logPath}, facts, nil
			}
		}
	}
	edge, err := s.dockerCaddy(ctx)
	if err != nil {
		return nil, accesslog.Facts{}, err
	}
	if edge != nil {
		path, err := dockerCaddyAccessLogPath(name)
		if err != nil {
			return nil, accesslog.Facts{}, err
		}
		facts := accesslog.Facts{Driver: accessDriverCaddy, Format: accesslog.FormatCaddyJSON, Latency: true, Path: path, Container: edge.ID}
		return &caddyAccessLog{edge: *edge, path: path}, facts, nil
	}
	if !siteNameRe.MatchString(name) {
		return nil, accesslog.Facts{}, errors.New("invalid deployment route name")
	}
	path := nginxAccessLogPath(name)
	facts := accesslog.Facts{
		Driver: accessDriverNginx, Format: accesslog.FormatCombined, Latency: false, Path: path,
		ErrorLog: nginxErrorLogPath(name),
	}
	return &fileAccessLog{path: path}, facts, nil
}

// nginxAccessLogPath is the file `deploymentSiteSpec` asked nginx for. The two
// spellings must agree, and this is the one place either is written — the
// renderer, this reader and a site's request route all ask here.
func nginxAccessLogPath(name string) string {
	return "/var/log/nginx/" + name + ".access.log"
}

// nginxErrorLogPath is the error file the same site block names beside it
// (`sites_render.go`), where a 502's "connect() failed (111)" is written.
func nginxErrorLogPath(name string) string {
	return "/var/log/nginx/" + name + ".error.log"
}

// caddyAccessLog reads a route's record out of the ingress container.
type caddyAccessLog struct {
	edge dockerCaddy
	path string
}

// Caddy shares the directory across routes, and another route can reuse a
// vanished generation's inode. Both listing and lookup must recognise only
// this exact base followed by Caddy's timestamp. Newer rollers also append
// the reason. The UTC timestamps sort oldest first in the C locale.
const caddyLogFiles = `export LC_ALL=C
live="$1/$2"; base="${live%.log}"
regular() { [ -f "$1" ] && [ ! -L "$1" ]; }
rolled() {
  for f in "$base"-*.log; do
    regular "$f" || continue
    stamp=${f#"$base"-}
    stamp=${stamp%.log}
    case "$stamp" in *-size|*-time) stamp=${stamp%-*} ;; esac
    case "$stamp" in *.[0-9][0-9][0-9]) stamp=${stamp%.*} ;; esac
    case "$stamp" in
      [0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]-[0-9][0-9]-[0-9][0-9]) visit "$f" ;;
    esac
  done
}
`

// caddyReadScript is one exec that does everything a read needs, so a poll
// costs one process rather than three: it reports the live file on stderr,
// finds the wanted generation by inode, opens it and holds it, reports what
// it opened on stdout, and streams the wanted range after that.
//
// Only constant shell source is used; every variable is an argument. The
// file is read through the held descriptor rather than by path, which is what
// makes the report and the bytes describe the same generation even if the
// ingress rolls the file in between.
const caddyReadScript = caddyLogFiles + `want="$3"; off="$4"; lim="$5"
visit() {
  exec 3<"$1"
  s=$(stat -L -c '%i %s %Y' /proc/self/fd/3) || exit 1
  if [ "$1" = "$live" ]; then printf 'live %s\n' "$s" >&2; fi
  if [ -n "$want" ] && [ "${s%% *}" != "$want" ]; then return; fi
  printf 'file %s\n' "$s"
  [ "$lim" -gt 0 ] || exit 0
  tail -c +"$off" <&3 | head -c "$lim"
  exit $?
}
if regular "$live"; then visit "$live"; else printf 'live absent\n' >&2; fi
if [ -n "$want" ]; then rolled; fi
printf 'absent\n'
`

// caddyRolledScript lists the rolled generations beside the live file. A glob
// with nothing to match stays a literal, which the file test skips.
const caddyRolledScript = caddyLogFiles + `visit() { stat -c '%i %s %Y' "$1"; }
rolled
exit 0
`

func (c *caddyAccessLog) Read(ctx context.Context, identity string, offset, limit int64, fn func(string)) (accesslog.FileStat, accesslog.FileStat, int64, error) {
	if offset < 0 {
		offset = 0
	}
	if limit < 0 {
		limit = 0
	}
	command := hostexec.Command(ctx, "docker", "exec", "-i", c.edge.ID, "sh", "-c", caddyReadScript, "sh",
		filepath.Dir(c.path), filepath.Base(c.path), identity,
		// tail counts from one.
		strconv.FormatInt(offset+1, 10), strconv.FormatInt(limit, 10))
	var stdout, stderr bytes.Buffer
	command.Stdout, command.Stderr = &stdout, &stderr
	if err := command.Run(); err != nil {
		return accesslog.FileStat{}, accesslog.FileStat{}, offset, fmt.Errorf("read the ingress request record: %w", err)
	}
	read, live, data := parseCaddyRead(stdout.Bytes(), stderr.Bytes())
	if !read.Exists || limit <= 0 {
		return read, live, offset, nil
	}
	next := offset + accesslog.ConsumeLines(data, int64(len(data)) >= limit, fn)
	return read, live, next, nil
}

// parseCaddyRead splits the script's two reports from the bytes that follow
// the first. Anything unexpected reads as absent: a shell that died before
// its first report has nothing to say about the file, and treating that as
// "gone" makes the store follow the live file again, which is the safe move.
func parseCaddyRead(stdout, stderr []byte) (read, live accesslog.FileStat, data []byte) {
	for _, l := range bytes.Split(stderr, []byte{'\n'}) {
		if rest, ok := bytes.CutPrefix(l, []byte("live ")); ok {
			live = parseStatLine(string(rest))
			break
		}
	}
	head, rest, found := bytes.Cut(stdout, []byte{'\n'})
	if !found {
		head = stdout
	}
	if body, ok := bytes.CutPrefix(head, []byte("file ")); ok {
		read = parseStatLine(string(body))
		if found {
			data = rest
		}
	}
	return read, live, data
}

// parseStatLine reads "inode size mtime", as both scripts print it.
func parseStatLine(text string) accesslog.FileStat {
	fields := strings.Fields(text)
	if len(fields) < 3 || fields[0] == "absent" {
		return accesslog.FileStat{}
	}
	size, err := strconv.ParseInt(fields[1], 10, 64)
	if err != nil {
		return accesslog.FileStat{}
	}
	stat := accesslog.FileStat{Exists: true, Identity: fields[0], Size: size}
	if seconds, err := strconv.ParseInt(fields[2], 10, 64); err == nil {
		stat.Modified = time.Unix(seconds, 0).UTC()
	}
	return stat
}

func (c *caddyAccessLog) Rolled(ctx context.Context) ([]accesslog.FileStat, error) {
	command := hostexec.Command(ctx, "docker", "exec", "-i", c.edge.ID, "sh", "-c", caddyRolledScript, "sh",
		filepath.Dir(c.path), filepath.Base(c.path))
	raw, err := command.Output()
	if err != nil {
		return nil, fmt.Errorf("list the ingress request record's generations: %w", err)
	}
	var out []accesslog.FileStat
	for _, l := range strings.Split(string(raw), "\n") {
		if stat := parseStatLine(l); stat.Exists {
			out = append(out, stat)
		}
	}
	return out, nil
}

// fileAccessLog reads a record that is a file this process can open: host
// nginx's, under a log root the dashboard mounts.
type fileAccessLog struct {
	path string
	// allow, when set, is asked about every file before it is opened. A
	// site's path comes from a file an operator edits, and a rotated
	// generation beside it can be a link to anywhere; the live file passing
	// once says nothing about what `access.log.1` points at.
	allow func(string) error
}

// allowed reports whether the file may be read at all.
func (f *fileAccessLog) allowed(path string) bool {
	return f.allow == nil || f.allow(path) == nil
}

func (f *fileAccessLog) Read(ctx context.Context, identity string, offset, limit int64, fn func(string)) (accesslog.FileStat, accesslog.FileStat, int64, error) {
	if offset < 0 {
		offset = 0
	}
	if !f.allowed(f.path) {
		return accesslog.FileStat{}, accesslog.FileStat{}, offset, errors.New("the request record is outside the log roots")
	}
	live := statPath(f.path)
	path := f.path
	if identity != "" && identity != live.Identity {
		path = f.rolledPath(identity)
		if path == "" {
			return accesslog.FileStat{}, live, offset, nil
		}
	}
	file, err := os.Open(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return accesslog.FileStat{}, live, offset, nil
		}
		return accesslog.FileStat{}, live, offset, err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return accesslog.FileStat{}, live, offset, err
	}
	read := statInfo(info)
	// Renamed between the stat and the open: the path now holds a different
	// generation. The store treats "gone" by finding it again next time.
	if identity != "" && read.Identity != identity {
		return accesslog.FileStat{}, live, offset, nil
	}
	if limit <= 0 || offset >= read.Size {
		return read, live, offset, nil
	}
	if _, err := file.Seek(offset, io.SeekStart); err != nil {
		return read, live, offset, err
	}
	data, err := io.ReadAll(io.LimitReader(file, limit))
	if err != nil {
		return read, live, offset, err
	}
	return read, live, offset + accesslog.ConsumeLines(data, int64(len(data)) >= limit, fn), nil
}

func (f *fileAccessLog) Rolled(context.Context) ([]accesslog.FileStat, error) {
	// A site can have files from both logrotate schemes. Keep modification
	// order across seconds, but within one second use the rotation names:
	// larger numbers are older (.10 before .2), later dates are newer.
	type rotation struct {
		stat   accesslog.FileStat
		date   string
		number uint64
	}
	var rolls []rotation
	for _, path := range f.generations() {
		stat := statPath(path)
		if !stat.Exists {
			continue
		}
		suffix := strings.TrimPrefix(filepath.Base(path), filepath.Base(f.path))
		date, number, split := strings.Cut(suffix[1:], ".")
		if suffix[0] == '.' && !split && len(date) != 8 {
			date, number = "", date
		}
		n, _ := strconv.ParseUint(number, 10, 64)
		rolls = append(rolls, rotation{stat, date, n})
	}
	sort.SliceStable(rolls, func(i, j int) bool {
		a, b := rolls[i], rolls[j]
		if a.stat.Modified.Unix() != b.stat.Modified.Unix() {
			return a.stat.Modified.Before(b.stat.Modified)
		}
		if a.date != b.date {
			return a.date < b.date
		}
		return a.number > b.number
	})
	out := make([]accesslog.FileStat, len(rolls))
	for i, roll := range rolls {
		out[i] = roll.stat
	}
	return out, nil
}

// generations lists the rotated files beside the live one that can be read
// as text. They are the names logrotate gives a file — `access.log.1`, or
// `access.log-20260927` under dateext — and not whatever else begins with the
// same letters: a site's path is its author's, and `access_log
// /var/log/nginx/api;` sits beside `api-v2.access.log`, another site's
// record entirely. The compressed generations are skipped: a `.gz` cannot be
// read from an offset, and the newest generation is the uncompressed one
// under `delaycompress`, which is the one a roll's tail sits in.
func (f *fileAccessLog) generations() []string {
	var out []string
	for _, match := range logsx.Archives(f.path) {
		if !f.allowed(match) {
			continue
		}
		switch filepath.Ext(match) {
		case ".gz", ".bz2", ".xz", ".zst":
			continue
		}
		out = append(out, match)
	}
	return out
}

func (f *fileAccessLog) rolledPath(identity string) string {
	for _, path := range f.generations() {
		if statPath(path).Identity == identity {
			return path
		}
	}
	return ""
}

func statPath(path string) accesslog.FileStat {
	info, err := os.Stat(path)
	if err != nil || info.IsDir() {
		return accesslog.FileStat{}
	}
	return statInfo(info)
}

// statInfo reads the inode as the identity. Off Linux there is none to read,
// and a record with no identity is followed by path alone — rotation goes
// unnoticed there, truncation does not.
func statInfo(info os.FileInfo) accesslog.FileStat {
	stat := accesslog.FileStat{Exists: true, Size: info.Size(), Modified: info.ModTime().UTC()}
	if sys, ok := info.Sys().(*syscall.Stat_t); ok {
		stat.Identity = strconv.FormatUint(uint64(sys.Ino), 10)
	}
	return stat
}

// removeAccessLog deletes a route's request record. Best effort by design: the
// route is already gone by the time this runs, and failing the removal of a
// deployment because a log file could not be unlinked would leave the operator
// with a half-removed deployment over a file that logrotate will take anyway.
func (c *dockerCaddy) removeAccessLog(ctx context.Context, name string) {
	path, err := dockerCaddyAccessLogPath(name)
	if err != nil {
		return
	}
	// Caddy's roller writes siblings named <base>-<timestamp>.log, so the
	// generations go with the live file rather than outliving it.
	_, _ = c.command(ctx, "", "sh", "-c",
		`rm -f "$1" "${1%.log}"-*.log "${1%.log}"-*.log.gz`, "sh", path)
}

// ensureAccessLogDir creates the directory Caddy is about to be pointed at.
// Caddy would create it, but only at the moment the first request arrives —
// and a reader that checks for the file in between would report the ingress as
// unavailable rather than idle.
func (c *dockerCaddy) ensureAccessLogDir(ctx context.Context) error {
	_, err := c.command(ctx, "", "mkdir", "-p", dockerCaddyAccessRoot)
	return err
}
