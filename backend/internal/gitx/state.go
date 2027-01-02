package gitx

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

// Where a checkout stands, in as few processes as git allows. The list of
// checkouts polls, and each one was five processes a poll (ten for the page of
// one): the branch, its commit, the remote, the changes and the upstream each
// in a git of its own. One `git status` answers three of those, the commit is
// kept by its id, which never comes to mean anything else, and the remote by
// the configuration file it is written in.

// headCache is the commit a checkout was last seen at.
type headCache struct {
	oid                    string
	short, subject, author string
	at                     time.Time
	read                   time.Time
}

// originCache is a checkout's remote, for as long as its configuration files
// are the ones it was read from.
type originCache struct {
	stamp, url string
	read       time.Time
}

// keptReadings bounds both: `git replace` shows a commit differently under the
// same id, and an insteadOf in the account's own configuration changes a
// remote without touching the checkout's.
const keptReadings = time.Minute

// headState is what `git status --porcelain=v2 --branch` says of HEAD.
type headState struct {
	// branch is empty when HEAD is detached; oid before the first commit.
	branch, oid, upstream string
	ahead, behind         int
	// gone is an upstream that is configured and no longer there.
	gone  bool
	files []FileChange
	// Keep the full HEAD and literal path records for the checkout check.
	porcelain string
}

// statusLeaves is the most time kept for reading refs after a slow status.
const statusLeaves = 3 * time.Second

// StatusContext gives the working tree scan an earlier deadline so both
// checkout summaries and deployments can still read HEAD from the refs.
func StatusContext(ctx context.Context) (context.Context, context.CancelFunc) {
	if deadline, ok := ctx.Deadline(); ok {
		return context.WithDeadline(ctx, deadline.Add(-min(statusLeaves, time.Until(deadline)/2)))
	}
	return context.WithCancel(ctx)
}

func (s *Service) readState(ctx context.Context, path string) (headState, error) {
	ctx, cancel := StatusContext(ctx)
	defer cancel()
	out, err := s.run(ctx, path, "status", "--porcelain=v2", "--branch", "--ahead-behind", "-z", "--untracked-files=normal")
	if err != nil {
		return headState{}, err
	}
	return parseState(out), nil
}

// parseState reads porcelain v2 with -z. Every record is one NUL-ended field,
// a rename's followed by a second one with the original path, and paths are
// the file's literal bytes (the porcelain formats C-quote and escape them
// without -z). The files come out as v1 orders them: the tracked ones by path,
// a conflict among them, then the untracked.
func parseState(out string) headState {
	st := headState{files: []FileChange{}}
	// A warning about a directory git may not read goes to stderr, which
	// arrives first and glued to the first header.
	if i := strings.Index(out, "# branch.oid "); i > 0 {
		out = out[i:]
	}
	st.porcelain = out
	fields := strings.Split(out, "\x00")
	tracked := 0
	counted := false
	for i := 0; i < len(fields); i++ {
		kind, rest, ok := strings.Cut(fields[i], " ")
		if !ok {
			continue
		}
		switch kind {
		case "#":
			name, value, _ := strings.Cut(rest, " ")
			switch name {
			case "branch.oid":
				if value != "(initial)" {
					st.oid = value
				}
			case "branch.head":
				if value != "(detached)" {
					st.branch = value
				}
			case "branch.upstream":
				st.upstream = value
			case "branch.ab":
				ahead, behind, _ := strings.Cut(value, " ")
				st.ahead, _ = strconv.Atoi(strings.TrimPrefix(ahead, "+"))
				st.behind, _ = strconv.Atoi(strings.TrimPrefix(behind, "-"))
				counted = true
			}
		case "1", "2", "u":
			// XY, then the submodule state, modes and object names before the path.
			between := map[string]int{"1": 7, "2": 8, "u": 9}[kind]
			parts := strings.SplitN(rest, " ", between+1)
			if len(parts) != between+1 || len(parts[0]) != 2 {
				continue
			}
			from := ""
			if kind == "2" && i+1 < len(fields) {
				i++
				from = fields[i]
			}
			st.files = append(st.files, trackedChange(parts[0], parts[between], from))
			tracked = len(st.files)
		case "?":
			st.files = append(st.files, FileChange{Path: rest, Index: "?", Worktree: "?", Label: "untracked", Unstaged: true})
		}
	}
	sort.SliceStable(st.files[:tracked], func(i, j int) bool { return st.files[i].Path < st.files[j].Path })
	if st.oid == "" {
		// Nothing is ahead or behind of a branch with no commit on it.
		st.upstream = ""
	}
	st.gone = st.upstream != "" && !counted
	return st
}

// trackedChange reads the two state letters of a tracked file: the index's,
// then the working tree's, "." for a side with no change.
func trackedChange(xy, path, from string) FileChange {
	letter := func(b byte) string { return strings.Trim(string(b), ".") }
	f := FileChange{Path: path, From: from, Index: letter(xy[0]), Worktree: letter(xy[1])}
	if unmerged[xy] {
		f.Label, f.Unstaged = "conflicted", true
		return f
	}
	f.Staged, f.Unstaged = f.Index != "", f.Worktree != ""
	f.Label = statusLabels[xy[1]]
	if f.Label == "" {
		f.Label = statusLabels[xy[0]]
	}
	return f
}

// Summary reads the cheap facts about one repository.
func (s *Service) Summary(ctx context.Context, path string) (*Repo, error) {
	r, _, _ := s.summary(ctx, path)
	return r, nil
}

// summary also returns the status reading and any refusal to list the files.
func (s *Service) summary(ctx context.Context, path string) (*Repo, headState, error) {
	r := &Repo{Path: path, Name: filepath.Base(path)}
	r.Worktree, r.Main, _ = linkedWorktree(path)
	var wg sync.WaitGroup
	wg.Go(func() { r.Remote = s.Origin(ctx, path) })
	state, err := s.readState(ctx, path)
	if err != nil {
		// An index git cannot read, or a working tree too large to read in
		// time, hides the changes, not the branch.
		state = s.headOnly(ctx, path)
	}
	head := s.head(ctx, path, state.oid)
	wg.Wait()

	r.Branch, r.Detached = state.branch, state.branch == ""
	r.Head, r.Subject, r.Author, r.CommitAt = head.short, head.subject, head.author, head.at
	r.Empty = r.Head == ""
	if r.Detached && r.Head != "" {
		r.Branch = "detached at " + r.Head
	}
	r.Upstream, r.Gone, r.Ahead, r.Behind = state.upstream, state.gone, state.ahead, state.behind
	for _, f := range state.files {
		r.Changes++
		if f.Staged {
			r.Staged++
		}
		switch f.Label {
		case "untracked":
			r.Untracked++
		case "conflicted":
			r.Conflicts++
		}
	}
	r.Dirty = r.Changes > 0
	return r, state, err
}

// headOnly reads the refs without touching an unreadable index or walking
// the working tree. A missing upstream still has a name and a [gone] mark.
func (s *Service) headOnly(ctx context.Context, path string) headState {
	var st headState
	if out, err := s.run(ctx, path, "symbolic-ref", "-q", "HEAD"); err == nil {
		st.branch = strings.TrimPrefix(strings.TrimSpace(out), "refs/heads/")
	}
	if out, err := s.run(ctx, path, "rev-parse", "--verify", "-q", "HEAD"); err == nil {
		st.oid = strings.TrimSpace(out)
	}
	if st.branch != "" && st.oid != "" {
		const format = "--format=%(upstream:short)%1f%(upstream:track)"
		if out, err := s.run(ctx, path, "for-each-ref", format, "refs/heads/"+st.branch); err == nil {
			upstream, track, _ := strings.Cut(strings.TrimSpace(out), "\x1f")
			st.upstream, st.gone = upstream, track == "[gone]"
			st.ahead, st.behind = trackCount(track, "ahead "), trackCount(track, "behind ")
		}
	}
	return st
}

// head is the commit of that id: its abbreviation, subject, author and date.
func (s *Service) head(ctx context.Context, path, oid string) headCache {
	if oid == "" {
		return headCache{}
	}
	now := time.Now()
	if kept, ok := s.heads.Load(path); ok {
		if entry := kept.(headCache); entry.oid == oid && now.Sub(entry.read) < keptReadings {
			return entry
		}
	}
	entry := headCache{oid: oid, read: now}
	if out, err := s.run(ctx, path, "log", "-1", "--pretty=format:%h%x1f%s%x1f%an%x1f%ct", oid); err == nil {
		if parts := strings.Split(strings.TrimSpace(out), "\x1f"); len(parts) == 4 {
			entry.short, entry.subject, entry.author = parts[0], parts[1], parts[2]
			if secs, err := strconv.ParseInt(parts[3], 10, 64); err == nil {
				entry.at = time.Unix(secs, 0).UTC()
			}
			s.heads.Store(path, entry)
			return entry
		}
	}
	if sha, err := s.run(ctx, path, "rev-parse", "--short", oid); err == nil {
		entry.short = strings.TrimSpace(sha)
	}
	return entry
}

// Origin is where a checkout's `origin` points, without any credentials in it,
// and empty when it has none.
func (s *Service) Origin(ctx context.Context, path string) string {
	now, stamp := time.Now(), configStamp(path)
	if kept, ok := s.origins.Load(path); ok && stamp != "" {
		if entry := kept.(originCache); entry.stamp == stamp && now.Sub(entry.read) < keptReadings {
			return entry.url
		}
	}
	out, err := s.execute(ctx, path, 30*time.Second, "remote", "get-url", "origin")
	url := ""
	if err == nil {
		url = scrubRemote(strings.TrimSpace(string(out)))
	}
	// Git says no to a checkout without an origin, and that is an answer. One
	// that was stopped or never started gave none, and nothing is kept of it.
	var refused *exec.ExitError
	answered := err == nil || errors.As(err, &refused) && refused.Exited()
	if stamp != "" && answered {
		s.origins.Store(path, originCache{stamp: stamp, url: url, read: now})
	}
	return url
}

// configStamp identifies the configuration files of a checkout as they are
// now, and is empty when it has none to be found. Git replaces a
// configuration file rather than writing into it, so the inode tells two
// changes within one clock tick apart.
func configStamp(path string) string {
	own := gitDirectory(path)
	if own == "" {
		return ""
	}
	common := own
	if linked, _, shared := linkedWorktree(path); linked {
		common = shared
	}
	stamp := fileStamp(filepath.Join(common, "config"))
	if stamp == "" {
		return ""
	}
	return stamp + "|" + fileStamp(filepath.Join(own, "config.worktree"))
}

// fileStamp tells one writing of a file from another, and is empty for a file
// that is not there.
func fileStamp(path string) string {
	fi, err := os.Stat(path)
	if err != nil {
		return ""
	}
	var inode uint64
	if st, ok := fi.Sys().(*syscall.Stat_t); ok {
		inode = st.Ino
	}
	return fmt.Sprintf("%d-%d-%d", fi.ModTime().UnixNano(), fi.Size(), inode)
}

// gitDirectory is a checkout's git directory, read from the files that say so;
// empty when `path` is not the root of one.
func gitDirectory(path string) string {
	if target := gitFileTarget(path); target != "" {
		return target
	}
	if fi, err := os.Stat(filepath.Join(path, ".git")); err != nil || !fi.IsDir() {
		return ""
	}
	return filepath.Join(path, ".git")
}

// underGit reports whether a folder or one above it holds a `.git`, looking
// where git would: from the folder the path resolves to.
func underGit(path string) bool {
	dir, err := filepath.EvalSymlinks(path)
	if err != nil {
		return false
	}
	for {
		if _, err := os.Lstat(filepath.Join(dir, ".git")); err == nil {
			return true
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return false
		}
		dir = parent
	}
}

// Origins is every checkout under the roots with where its `origin` points,
// for the callers that match checkouts to a repository on GitHub and ask
// nothing else of them. Path, Name and Remote are set.
func (s *Service) Origins(ctx context.Context) ([]Repo, error) {
	return s.eachCheckout(ctx, func(path string) *Repo {
		return &Repo{Path: path, Name: filepath.Base(path), Remote: s.Origin(ctx, path)}
	})
}

// eachCheckout reads every checkout under the roots, four at a time: a server
// with thirty was spending two seconds answering a list that polls, and all of
// them at once would turn a rescan into a load spike.
func (s *Service) eachCheckout(ctx context.Context, read func(path string) *Repo) ([]Repo, error) {
	found, err := s.CheckoutPaths(ctx)
	if err != nil {
		return nil, err
	}
	repos := make([]*Repo, len(found))
	var wg sync.WaitGroup
	sem := make(chan struct{}, 4)
	for i, path := range found {
		select {
		case <-ctx.Done():
			wg.Wait()
			return nil, ctx.Err()
		case sem <- struct{}{}:
		}
		wg.Go(func() {
			defer func() { <-sem }()
			if ctx.Err() == nil {
				repos[i] = read(path)
			}
		})
	}
	wg.Wait()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	out := make([]Repo, 0, len(repos))
	for _, r := range repos {
		if r != nil {
			out = append(out, *r)
		}
	}
	return out, nil
}

func (s *Service) Status(ctx context.Context, path string) (*Status, error) {
	st := &Status{}
	var config checkoutConfig
	var configErr error
	var wg sync.WaitGroup
	wg.Go(func() { st.Stashes = s.stashes(ctx, path) })
	wg.Go(func() { config, configErr = s.checkoutConfig(ctx, path) })
	repo, state, err := s.summary(ctx, path)
	var marker string
	st.Operation, marker = s.operationState(ctx, path)
	wg.Wait()
	if err != nil {
		return nil, err
	}
	if configErr != nil {
		return nil, configErr
	}
	st.Repo, st.Files, st.Clean = repo, state.files, len(state.files) == 0
	st.Identity = Identity{
		Name:  strings.TrimSpace(config.last("user.name")),
		Email: strings.TrimSpace(config.last("user.email")),
	}
	st.PushVersion, err = s.pushVersion(ctx, repo, config)
	if err != nil {
		return nil, err
	}
	// The same porcelain reading supplies the full object id, branch (even
	// before the first commit), both sides of renames and the index states.
	st.CheckoutVersion = digest(strings.Join([]string{
		path, repo.Main, strconv.FormatBool(repo.Worktree),
		st.Operation, marker, st.PushVersion, digest(state.porcelain),
	}, "\x00"))
	return st, nil
}

// stashes counts what `git stash list` lists, which is the reflog of the stash
// and needs no git to be found missing. A repository that keeps its refs in
// tables has no such file, and is asked.
func (s *Service) stashes(ctx context.Context, path string) int {
	if common := gitDirectory(path); common != "" {
		if linked, _, shared := linkedWorktree(path); linked {
			common = shared
		}
		_, log := os.Stat(filepath.Join(common, "logs", "refs", "stash"))
		_, tables := os.Stat(filepath.Join(common, "reftable"))
		if errors.Is(log, fs.ErrNotExist) && errors.Is(tables, fs.ErrNotExist) {
			return 0
		}
	}
	out, err := s.run(ctx, path, "stash", "list")
	if err != nil {
		return 0
	}
	return len(nonEmptyLines(out))
}

// Read the identity and push settings together. Git applies includes and
// orders the account and checkout settings. A single-valued key takes the
// last entry, while a push can have several addresses and refspecs.
type checkoutConfig struct {
	values   map[string][]string
	rewrites []string
}

func (c checkoutConfig) last(key string) string {
	if values := c.values[key]; len(values) > 0 {
		return values[len(values)-1]
	}
	return ""
}

func (s *Service) checkoutConfig(ctx context.Context, path string) (checkoutConfig, error) {
	const keys = `^(user\.(name|email)|branch\..*\.(remote|pushremote)|remote\.pushdefault|` +
		`remote\..*\.(url|pushurl|push|mirror)|push\.default|url\..*\.(insteadof|pushinsteadof))$`
	// Exit 1 means none of these settings is present, as in a fresh init.
	out, err := s.runAllowing(ctx, path, 1, "config", "-z", "--get-regexp", keys)
	if err != nil {
		return checkoutConfig{}, errors.New("cannot read the checkout's Git settings")
	}
	c := checkoutConfig{values: make(map[string][]string)}
	for entry := range strings.SplitSeq(out, "\x00") {
		key, value, _ := strings.Cut(entry, "\n")
		if strings.HasPrefix(key, "url.") {
			c.rewrites = append(c.rewrites, entry)
		} else if key != "" {
			c.values[key] = append(c.values[key], value)
		}
	}
	return c, nil
}

// Match Push: it names the branch's remote explicitly to set up tracking.
// Only a plain push follows pushRemote or pushDefault to a fork. Keep raw
// address and rewrite settings out of both the response and command lines.
func (s *Service) pushVersion(ctx context.Context, repo *Repo, c checkoutConfig) (string, error) {
	branch := "branch." + repo.Branch + "."
	remote := c.last(branch + "remote")
	plain := repo.Detached || (repo.Upstream != "" && !repo.Gone)
	if plain {
		remote = cmp.Or(c.last(branch+"pushremote"), c.last("remote.pushdefault"), remote, "origin")
	} else {
		remote = publicationRemote(remote)
	}
	prefix := "remote." + remote + "."
	addresses := c.values[prefix+"pushurl"]
	if len(addresses) == 0 {
		addresses = c.values[prefix+"url"]
	}
	switch {
	case len(addresses) == 0:
		// A pushRemote can itself be an address. Bind the review to any
		// matching rewrite without passing that address to Git.
		for _, rule := range c.rewrites {
			_, from, _ := strings.Cut(rule, "\n")
			if strings.HasPrefix(remote, from) {
				addresses = append(addresses, rule)
			}
		}
	case len(c.rewrites) != 0 && ValidateRef(remote) == nil:
		// Let Git resolve the rewrite rules. The summary's cached, scrubbed
		// fetch URL cannot tell us where a push goes.
		out, err := s.run(ctx, repo.Path, "remote", "get-url", "--push", "--all", remote)
		if err != nil {
			return "", errors.New("cannot read the checkout's push destination")
		}
		addresses = strings.Split(strings.TrimSuffix(out, "\n"), "\n")
	case len(c.rewrites) != 0:
		// Keep names outside ValidateRef off the command line too.
		addresses = append(addresses, c.rewrites...)
	}
	parts := []string{
		repo.Remote, repo.Upstream, strconv.FormatBool(repo.Gone), remote,
		digest(strings.Join(addresses, "\x00")),
	}
	if plain {
		parts = append(parts, c.last("push.default"), c.last(prefix+"mirror"))
		parts = append(parts, c.values[prefix+"push"]...)
	}
	return digest(strings.Join(parts, "\x00")), nil
}

// operationInProgress names the git operation a shell left half-finished, by
// the marker files git itself leaves in the git directory.
func (s *Service) operationInProgress(ctx context.Context, path string) string {
	op, _ := s.operationState(ctx, path)
	return op
}

// Two merges can stop at the same HEAD and paths. Include the incoming
// commit as well as the marker's time, which can have coarse resolution.
func (s *Service) operationState(ctx context.Context, path string) (string, string) {
	gitDir := gitDirectory(path)
	if gitDir == "" {
		out, err := s.run(ctx, path, "rev-parse", "--git-dir")
		if err != nil {
			return "", ""
		}
		if gitDir = strings.TrimSpace(out); !filepath.IsAbs(gitDir) {
			gitDir = filepath.Join(path, gitDir)
		}
	}
	for _, m := range []struct{ marker, op string }{
		{"rebase-merge", "rebase"},
		{"rebase-apply", "rebase"},
		{"MERGE_HEAD", "merge"},
		{"CHERRY_PICK_HEAD", "cherry-pick"},
		{"REVERT_HEAD", "revert"},
		{"BISECT_LOG", "bisect"},
	} {
		if stamp := fileStamp(filepath.Join(gitDir, m.marker)); stamp != "" {
			ref := m.marker
			if m.op == "rebase" {
				ref = "REBASE_HEAD"
			}
			// A paused rebase need not have reached a commit yet.
			var id string
			if m.op != "bisect" {
				id, _ = s.commitID(ctx, path, ref)
			}
			return m.op, m.marker + ":" + stamp + ":" + id
		}
	}
	return "", ""
}
