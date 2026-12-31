// Package jobs runs the operations that take longer than a request should.
// A watcher attaches to the job by id. Only the runner owns the command,
// so neither a dropped connection nor a second watcher can run it again.
package jobs

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"os/exec"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
	"github.com/Wayy01/Just-Dashboard/backend/internal/safego"
)

// Status is where a job has got to.
type Status string

const (
	StatusRunning   Status = "running"
	StatusSucceeded Status = "succeeded"
	StatusFailed    Status = "failed"
	StatusCancelled Status = "cancelled"
)

// Line is one line of output.
//
// Seq is assigned by the job rather than by the writer, and it is what makes a
// reconnect cheap: a client that saw up to 400 asks for everything after 400
// instead of re-reading a megabyte it already has.
type Line struct {
	Seq int `json:"seq"`
	// Stream is stdout, stderr, or status for the runner's own headings —
	// "Requesting a certificate", "[2/3] Reloading" — which are not the
	// command's output and should not be read as it.
	Stream string    `json:"stream"`
	Text   string    `json:"text"`
	At     time.Time `json:"at,omitzero"`
}

// Job is one operation, past or present.
type Job struct {
	// OwnerID restricts operations on personal cloud accounts to their owner.
	OwnerID int64  `json:"-"`
	ID      string `json:"id"`
	Kind    string `json:"kind"`
	Title   string `json:"title"`
	// Target names what it acted on, so a list of five renewals is readable.
	Target    string     `json:"target,omitempty"`
	Status    Status     `json:"status"`
	ExitCode  int        `json:"exitCode"`
	Error     string     `json:"error,omitempty"`
	StartedAt time.Time  `json:"startedAt,omitzero"`
	EndedAt   *time.Time `json:"endedAt,omitempty"`
	// StartedBy is the principal who asked for it. A job outlives its request,
	// so the audit entry alone would not say who is responsible for something
	// still running twenty minutes later.
	StartedBy string `json:"startedBy,omitempty"`
	// Lines is how many have been produced, including any the ring buffer has
	// already dropped — so a truncated log can say it was truncated.
	Lines int `json:"lines"`
	// Capability is what stopping it takes. It rides on the job, and on the
	// record a detached one leaves, so a dashboard that restarts under an
	// upgrade still knows.
	Capability auth.Capability `json:"capability,omitempty"`
}

// Recorder receives a job and its retained output. Adoption only needs the
// terminal write because the original dashboard already recorded the start.
type Recorder func(Job, []Line) error

// Spec describes a job before it runs.
type Spec struct {
	OwnerID   int64
	Kind      string
	Title     string
	Target    string
	StartedBy string
	// Capability is the one the route that starts this job asks for, and
	// stopping it asks for the same (api.handleJobCancel). A job that does not
	// name one takes system.admin to stop.
	Capability auth.Capability
	// Timeout bounds the work even when it has no caller deadline.
	Timeout time.Duration
	// Record saves the start before any work, then the outcome with the
	// retained output. A failed first write must leave nothing to reconcile.
	Record Recorder
	// DetachedRecorder names the outcome recorder to restore after a restart.
	// It is a nonsecret lookup hint, never an actor or authorization.
	DetachedRecorder string
	// StartExclusiveWithAdmission runs this before publishing the job.
	admit func(id string) bool
}

// ExitError carries the exit status of a command run outside Emitter.RunCmd,
// for example a Compose update with several steps and its own port handling.
type ExitError struct {
	Code int
	Err  error
}

func (e *ExitError) Error() string { return e.Err.Error() }
func (e *ExitError) Unwrap() error { return e.Err }

// Emitter is what a Runner writes to.
type Emitter interface {
	// Status writes one of the runner's own headings.
	Status(format string, args ...any)
	// Line writes a line attributed to a stream.
	Line(stream, text string)
	// Run executes a command on the host and forwards its output as it
	// appears, returning the exit code. It is the reason most Runners are
	// three lines long.
	Run(ctx context.Context, name string, args ...string) (int, error)
	// RunEnv is Run with extra environment, for the tools that need
	// DEBIAN_FRONTEND or a plain progress renderer.
	RunEnv(ctx context.Context, env []string, name string, args ...string) (int, error)
	// RunDetached is RunEnv for a command that must finish even if this
	// process does not: it runs as a unit of the host's systemd, and a
	// restarted dashboard takes the job back. shown, when set, is what the
	// console prints instead of the argv. See detached.go.
	RunDetached(ctx context.Context, env, shown []string, name string, args ...string) (int, error)
	// RunCmd streams a command the caller built, for a tool whose side of the
	// namespace boundary is the caller's decision rather than always the
	// host's: certbot runs wherever the page read it from. The command must
	// carry the job's context, so cancelling the job stops it. shown is the
	// argv the console prints, without the plumbing that reaches the host.
	RunCmd(cmd *exec.Cmd, shown []string) (int, error)
}

// Runner is the work itself. Returning an error fails the job; the error text
// reaches the client as the job's Error rather than as a line, so a console
// that scrolled past still shows what went wrong.
type Runner func(ctx context.Context, out Emitter) error

const (
	// maxLines is the ring buffer's depth. An apt upgrade of a few hundred
	// packages runs to a few thousand lines; a runaway one must not be able to
	// hold the whole dashboard's memory.
	maxLines = 5000
	// maxLineBytes bounds a single line, for a command that emits a megabyte
	// without a newline.
	maxLineBytes = 64 * 1024
	// Verbose build output can fill the line count with very long lines.
	// Keep the same bounded tail in memory and in a saved transcript.
	maxRecordedBytes = 1 << 20
	// maxJobs is how many finished jobs are kept. Enough to answer "what
	// happened this afternoon" and not enough to be a log store — the audit
	// table is where a permanent record belongs.
	maxJobs = 50
	// defaultTimeout applies when a Spec does not set one.
	defaultTimeout = 30 * time.Minute
)

type entry struct {
	mu     sync.RWMutex
	job    Job
	lines  []Line
	first  int // Seq of lines[0], so a dropped prefix is still countable
	subs   map[chan Line]struct{}
	cancel context.CancelFunc
	// exclusive is a job started with StartExclusive, and cancelling that
	// it was asked to stop.
	exclusive, cancelling, finishing bool
	record                           Recorder
	detachedRecorder                 string
	textBytes                        int
}

// Manager owns every job.
type Manager struct {
	mu      sync.RWMutex
	entries map[string]*entry
	order   []string       // newest last, for pruning and listing
	pending map[string]Job // reserved during admission, not yet jobs to list or stop
	log     *slog.Logger
	// detachDir holds detached commands' transcripts; empty until Detach.
	detachDir string
	units     units
}

func New(log *slog.Logger) *Manager {
	return &Manager{entries: map[string]*entry{}, order: []string{}, log: log, units: &systemdUnits{}}
}

// Start begins a job and returns immediately.
func (m *Manager) Start(spec Spec, run Runner) Job {
	job, _ := m.StartExclusiveContext(context.Background(), "", spec, run)
	return job
}

// StartExclusive begins a job unless another of the same owner with a kind
// starting with prefix is running or reserved. It returns that job on conflict.
// Server-wide jobs have owner zero. Package manager jobs also exclude each
// other across families, so a certbot install holds both turns at once.
//
// Some tools cannot run twice at once: a second certbot fails on the lock the
// first holds, and on a page with a console the new job would replace the
// running one on screen. Checking and starting under one lock is what keeps
// two clicks, or two tabs, from both getting through.
func (m *Manager) StartExclusive(prefix string, spec Spec, run Runner) (Job, bool) {
	return m.StartExclusiveContext(context.Background(), prefix, spec, run)
}

// StartExclusiveWithAdmission reserves the turn before admit spends a budget
// or stores a related job. A conflict skips admit. An admission error leaves
// no job behind and is returned to the caller unchanged.
func (m *Manager) StartExclusiveWithAdmission(prefix string, spec Spec, admit func(id string) error, run Runner) (Job, bool, error) {
	var err error
	spec.admit = func(id string) bool {
		err = safego.Try(m.log, "admitting job", func() error { return admit(id) })
		return err == nil
	}
	job, started := m.StartExclusive(prefix, spec, run)
	return job, started, err
}

// The kind survives a dashboard restart, including in older detached records.
func usesPackageManager(kind string) bool {
	return strings.HasPrefix(kind, "packages.") || kind == "updates.apply" || kind == "certbot.install"
}

func (j Job) conflicts(prefix string, spec Spec) bool {
	return j.Status == StatusRunning && j.OwnerID == spec.OwnerID &&
		(strings.HasPrefix(j.Kind, prefix) || usesPackageManager(j.Kind) && usesPackageManager(spec.Kind))
}

// StartExclusiveContext ties the work to its owner's lifetime. Browser
// requests are only watchers and use a background context. A linked command
// can expire even while its start marker is being saved.
func (m *Manager) StartExclusiveContext(parent context.Context, exclusive string, spec Spec, run Runner) (Job, bool) {
	if spec.Timeout <= 0 {
		spec.Timeout = defaultTimeout
	}

	m.mu.Lock()
	if exclusive != "" {
		for _, other := range m.order {
			if job := m.entries[other].snapshotJob(); job.conflicts(exclusive, spec) {
				m.mu.Unlock()
				return job, false
			}
		}
		for _, job := range m.pending {
			if job.conflicts(exclusive, spec) {
				m.mu.Unlock()
				return job, false
			}
		}
	}
	// Answered with this value, not read back from the entry after the go
	// below: a runner that returns at once could be over by then, and the job
	// console (useJobConsole, frontend/src/components/job-console.tsx) opens a
	// job's stream only while it runs, so a job handed over finished would show
	// no output and never fire onSuccess.
	job := Job{
		ID: newID(), Kind: spec.Kind, Title: spec.Title, Target: spec.Target, OwnerID: spec.OwnerID,
		Status: StatusRunning, StartedAt: time.Now().UTC(), StartedBy: spec.StartedBy, Capability: spec.Capability,
	}
	if spec.admit != nil {
		// Storage can block. Keep other jobs available while the reservation
		// excludes competing starts, then replace it under the same lock.
		if m.pending == nil {
			m.pending = make(map[string]Job)
		}
		m.pending[job.ID] = job
		m.mu.Unlock()
		ok := spec.admit(job.ID)
		m.mu.Lock()
		delete(m.pending, job.ID)
		if !ok {
			m.mu.Unlock()
			return Job{}, false
		}
	}
	ctx, cancel := context.WithTimeout(parent, spec.Timeout)
	e := m.registerLocked(job, cancel, exclusive != "")
	e.record = spec.Record
	e.detachedRecorder = spec.DetachedRecorder
	m.mu.Unlock()

	// Publish the start marker before returning an id. Keep storage I/O
	// outside the manager lock so other jobs can still run and be read.
	if spec.Record != nil {
		if err := safego.Try(m.log, "saving job start", func() error { return spec.Record(job, nil) }); err != nil {
			run = func(context.Context, Emitter) error {
				return fmt.Errorf("could not save the operation before starting: %w", err)
			}
		}
	}
	go m.run(ctx, cancel, e, run)
	return job, true
}

// register adds a running job. Adopt uses it for a job whose id and start
// time an earlier run of this process chose.
func (m *Manager) register(job Job, cancel context.CancelFunc, exclusive bool, marker string, record Recorder) *entry {
	m.mu.Lock()
	defer m.mu.Unlock()
	e := m.registerLocked(job, cancel, exclusive)
	e.detachedRecorder, e.record = marker, record
	return e
}

func (m *Manager) registerLocked(job Job, cancel context.CancelFunc, exclusive bool) *entry {
	e := &entry{
		job:       job,
		lines:     make([]Line, 0, 64),
		subs:      map[chan Line]struct{}{},
		cancel:    cancel,
		exclusive: exclusive,
	}
	m.entries[job.ID] = e
	m.order = append(m.order, job.ID)
	m.prune()
	return e
}

// Restore adds a previously completed record to the same list and stream
// as a new job. A record has no runner and can never resume a command.
func (m *Manager) Restore(job Job, lines []Line) {
	if job.EndedAt == nil || job.Status == StatusRunning || job.ID == "" {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.entries[job.ID] == nil {
		e := m.registerLocked(job, nil, false)
		e.lines = lines
	}
}

func (m *Manager) run(ctx context.Context, cancel context.CancelFunc, e *entry, run Runner) {
	defer cancel()
	// A runner that panics fails its own job, with the reason on it. Nothing
	// else recovers this goroutine, so it used to end the dashboard and every
	// other job with it.
	err := safego.Try(m.log, "job", func() error {
		return run(ctx, &emitter{entry: e, manager: m})
	})
	// The request that began it was answered long ago, and the page asks again
	// the moment it reads that the job has ended.
	hostexec.ForgetReads()
	if saveErr := e.finish(err, ctx.Err(), m.log); saveErr != nil && m.log != nil {
		m.log.Warn("could not save job outcome", "id", e.snapshotJob().ID, "err", saveErr)
	}
	// Pruned here as well as at Start. A burst of jobs can finish after
	// the last one began, and pruning only on the way in left the cap
	// exceeded until something else was started — which, on a dashboard
	// nobody is currently using, is never.
	m.mu.Lock()
	m.prune()
	m.mu.Unlock()
	if err != nil && m.log != nil {
		job := e.snapshotJob()
		if job.OwnerID != 0 {
			// A personal provider job can name private resources in both
			// its target and its error. The owner can inspect the job.
			m.log.Warn("job failed", "id", job.ID, "kind", job.Kind)
		} else {
			m.log.Warn("job failed", "id", job.ID, "kind", job.Kind, "target", job.Target, "err", err)
		}
	}
}

// prune drops the oldest finished jobs. Must be called with m.mu held.
//
// A running job is never dropped, however old: removing it would orphan the
// output while the process carried on, and the operator would be left with a
// command they can neither watch nor stop. When everything left is running the
// cap is simply exceeded until something finishes, which is the right way
// round.
func (m *Manager) prune() {
	for len(m.order) > maxJobs {
		removed := false
		for i, id := range m.order {
			e := m.entries[id]
			if e != nil && e.snapshotJob().Status == StatusRunning {
				continue
			}
			delete(m.entries, id)
			m.order = append(m.order[:i], m.order[i+1:]...)
			removed = true
			break
		}
		if !removed {
			return
		}
	}
}

// Get returns a job and the output the buffer still holds.
func (m *Manager) Get(id string) (Job, []Line, bool) {
	m.mu.RLock()
	e := m.entries[id]
	m.mu.RUnlock()
	if e == nil {
		return Job{}, nil, false
	}
	e.mu.RLock()
	defer e.mu.RUnlock()
	return e.job, append([]Line(nil), e.lines...), true
}

// List returns every job, newest first.
func (m *Manager) List() []Job {
	m.mu.RLock()
	defer m.mu.RUnlock()
	out := make([]Job, 0, len(m.order))
	for i := len(m.order) - 1; i >= 0; i-- {
		if e := m.entries[m.order[i]]; e != nil {
			out = append(out, e.snapshotJob())
		}
	}
	return out
}

// Subscribe attaches to a job. It returns everything after seq that the buffer
// still holds, plus a channel of what comes next, atomically — a client that
// read the snapshot and then subscribed would miss whatever arrived in between.
func (m *Manager) Subscribe(id string, after int) (Job, []Line, <-chan Line, func(), bool) {
	m.mu.RLock()
	e := m.entries[id]
	m.mu.RUnlock()
	if e == nil {
		return Job{}, nil, nil, nil, false
	}

	e.mu.Lock()
	defer e.mu.Unlock()
	backlog := []Line{}
	for _, l := range e.lines {
		if l.Seq > after {
			backlog = append(backlog, l)
		}
	}
	// Buffered generously: a slow reader must not stall the command, and the
	// send below drops rather than blocks for the same reason.
	ch := make(chan Line, 512)
	if e.job.EndedAt != nil {
		close(ch)
	} else {
		e.subs[ch] = struct{}{}
	}
	unsubscribe := func() {
		e.mu.Lock()
		defer e.mu.Unlock()
		if _, ok := e.subs[ch]; ok {
			delete(e.subs, ch)
			close(ch)
		}
	}
	return e.job, backlog, ch, unsubscribe, true
}

// Cancel stops a running job. The context cancellation kills the process
// group the command is in, which is what makes an interrupted apt upgrade stop
// rather than merely stop being watched.
//
// An exclusive job stays running until its runner returns. Its exclusivity
// exists because the tool cannot run twice, and what the runner is still
// stopping is still running: a systemd unit it started outlives the
// systemctl that waits on it. Asking again while it stops changes nothing.
func (m *Manager) Cancel(id string) bool {
	m.mu.RLock()
	e := m.entries[id]
	m.mu.RUnlock()
	if e == nil {
		return false
	}
	e.mu.Lock()
	running, again := e.job.Status == StatusRunning && !e.finishing, e.cancelling
	if running {
		e.cancelling = true
	}
	e.mu.Unlock()
	if !running {
		return false
	}
	if again {
		return true
	}
	e.appendLine("status", "Cancelled from the dashboard.")
	if !e.exclusive {
		e.markCancelled()
	}
	e.cancel()
	return true
}

// Shutdown releases subscribers. The jobs themselves are deliberately left
// running: a certificate issuance interrupted halfway is worse than one that
// completes into a dashboard that has restarted.
func (m *Manager) Shutdown() {
	m.mu.RLock()
	defer m.mu.RUnlock()
	for _, e := range m.entries {
		e.mu.Lock()
		for ch := range e.subs {
			delete(e.subs, ch)
			close(ch)
		}
		e.mu.Unlock()
	}
}

func (e *entry) snapshotJob() Job {
	e.mu.RLock()
	defer e.mu.RUnlock()
	return e.job
}

func (e *entry) appendLine(stream, text string) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.finishing || e.job.EndedAt != nil {
		return
	}
	if e.record != nil {
		if len(text) > maxLineBytes {
			const suffix = " [truncated]"
			end := maxLineBytes - len(suffix)
			for end > 0 && !utf8.RuneStart(text[end]) {
				end--
			}
			text = text[:end] + suffix
		}
		e.textBytes += len(text)
	}
	e.job.Lines++
	line := Line{Seq: e.job.Lines, Stream: stream, Text: text, At: time.Now().UTC()}
	e.lines = append(e.lines, line)
	for len(e.lines) > maxLines || e.textBytes > maxRecordedBytes {
		if e.record != nil {
			e.textBytes -= len(e.lines[0].Text)
		}
		e.lines[0] = Line{}
		e.lines = e.lines[1:]
		e.first = e.lines[0].Seq
	}
	// Sending and closing share the lock, so a disconnect cannot close a
	// channel between selecting its subscriber and delivering this line.
	for ch := range e.subs {
		select {
		case ch <- line:
		default:
			// A subscriber that cannot keep up is skipped rather than allowed
			// to stall the command. It still has the buffer to catch up from
			// when it reconnects.
		}
	}
}

func (e *entry) setExitCode(code int) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.job.ExitCode = code
}

func (e *entry) markCancelled() {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.job.Status == StatusRunning {
		e.job.Status = StatusCancelled
	}
}

func (e *entry) finish(runErr, ctxErr error, log *slog.Logger) error {
	e.mu.Lock()
	e.finishing = true
	final := e.job
	now := time.Now().UTC()
	final.EndedAt = &now
	var exit *ExitError
	if errors.As(runErr, &exit) {
		final.ExitCode = exit.Code
	} else if runErr != nil && e.record != nil {
		final.ExitCode = -1
	}
	switch {
	case final.Status == StatusCancelled:
		// Already recorded by Cancel; the runner's error is the cancellation.
	case (e.cancelling || ctxErr == context.Canceled) && runErr != nil:
		// An exclusive job, stopped now.
		final.Status = StatusCancelled
	case runErr != nil:
		final.Status = StatusFailed
		final.Error = runErr.Error()
		if ctxErr == context.DeadlineExceeded {
			final.Error = "timed out: " + final.Error
		}
	default:
		final.Status = StatusSucceeded
	}
	var saveErr error
	if e.record != nil {
		// No more writes can arrive, but reads and new subscriptions
		// remain possible until the terminal result has been recorded.
		e.mu.Unlock()
		saveErr = safego.Try(log, "saving job outcome", func() error { return e.record(final, e.lines) })
		e.mu.Lock()
		e.record = nil
	}
	e.job = final
	defer e.mu.Unlock()
	// Closing every subscriber is how a streaming client learns the job is
	// over without polling for it.
	for ch := range e.subs {
		delete(e.subs, ch)
		close(ch)
	}
	return saveErr
}

type emitter struct {
	entry   *entry
	manager *Manager
	// lastCode is what the most recent command exited with. A job that runs
	// several — a pull and then an up — is reported by the one that decided
	// the outcome, which is the last one to run.
	lastCode int
}

func (em *emitter) Status(format string, args ...any) {
	em.entry.appendLine("status", fmt.Sprintf(format, args...))
}

func (em *emitter) Line(stream, text string) {
	em.entry.appendLine(stream, text)
}

func (em *emitter) Run(ctx context.Context, name string, args ...string) (int, error) {
	return em.RunEnv(ctx, nil, name, args...)
}

// RunEnv streams a command's output line by line.
//
// The argv is passed through unchanged and never through a shell, as
// everywhere else in this codebase — every caller builds it from validated
// pieces.
func (em *emitter) RunEnv(ctx context.Context, env []string, name string, args ...string) (int, error) {
	return em.RunCmd(hostCommand(ctx, env, name, args), append([]string{name}, args...))
}

func (em *emitter) RunCmd(cmd *exec.Cmd, shown []string) (int, error) {
	em.Status("$ %s", strings.Join(shown, " "))
	return em.runCmd(cmd, shown[0])
}

// runCmd is RunCmd without the heading, for a caller that already printed it.
func (em *emitter) runCmd(cmd *exec.Cmd, name string) (int, error) {
	// The code the last command exited with is recorded on the job, because
	// it is a field the API has always carried and nothing ever wrote: every
	// failed job reported "exit 0", which next to "failed" is a contradiction
	// the reader has to resolve by ignoring one of them.
	// -1 up front so a command that never started — a missing binary, a pipe
	// that could not be opened — is not reported with whatever the previous
	// one exited with.
	em.lastCode = -1
	defer func() { em.entry.setExitCode(em.lastCode) }()
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return -1, err
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		return -1, err
	}
	if err := cmd.Start(); err != nil {
		// A missing binary fails here rather than at Wait, and "executable
		// file not found in $PATH" is the wrong sentence for an operator who
		// never chose the path.
		return -1, friendlyExecError(name, err)
	}
	var wg sync.WaitGroup
	wg.Add(2)
	scan := func(r *bufio.Scanner, stream string) {
		defer wg.Done()
		r.Buffer(make([]byte, 0, 8192), maxLineBytes)
		for r.Scan() {
			em.entry.appendLine(stream, strings.TrimRight(r.Text(), "\r"))
		}
	}
	go scan(bufio.NewScanner(stdout), "stdout")
	go scan(bufio.NewScanner(stderr), "stderr")
	wg.Wait()

	waitErr := cmd.Wait()
	code := 0
	if cmd.ProcessState != nil {
		code = cmd.ProcessState.ExitCode()
	}
	if waitErr != nil && code == 0 {
		code = -1
	}
	em.lastCode = code
	if waitErr != nil {
		if friendly := friendlyExecError(name, waitErr); friendly != waitErr {
			return code, friendly
		}
	}
	return code, nil
}

// friendlyExecError turns Go's "executable file not found in $PATH" into
// something an operator can act on. Every other failure is passed through
// unchanged: the tool's own words are usually the useful ones.
func friendlyExecError(name string, err error) error {
	var execErr *exec.Error
	if errors.As(err, &execErr) {
		return fmt.Errorf("%s is not installed on this host", name)
	}
	return err
}

func newID() string {
	b := make([]byte, 8)
	if _, err := rand.Read(b); err != nil {
		// A collision here would attach two operators to one console. The
		// timestamp is not unpredictable but it is unique enough to be a
		// safe fallback for something that is an identifier, not a secret.
		return fmt.Sprintf("job-%d", time.Now().UnixNano())
	}
	return hex.EncodeToString(b)
}
