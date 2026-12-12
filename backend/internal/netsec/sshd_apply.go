package netsec

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"syscall"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
)

// Applying an SSH change from a web page is the most dangerous thing this
// dashboard does, because getting it wrong removes the way back in.
//
// So the order is the same one the proxy editor uses, for the same reason:
// refuse the changes that are certainly a lockout, write, validate with the
// daemon's own parser, restore on failure, and only then reload. sshd's `-t`
// is the equivalent of `nginx -t` and it is the difference between a typo
// costing a reload and a typo costing the machine.
//
// And one step the proxy editor does not need: after the write, sshd is asked
// what it would now use, and a value some other file still decides is put back
// and said, not reported as applied. A setting that "took" while cloud-init's
// drop-in went on deciding it was the failure this whole page exists to
// prevent.

var ErrSSHInvalid = fmt.Errorf("sshd rejected the configuration")

// ErrSSHNotInForce is a written, valid change that sshd would not use, because
// another file decides the same directive first.
var ErrSSHNotInForce = errors.New("the change would not take effect")

// ErrSSHChanged is a plan whose files changed after it was made: applying it
// would overwrite whatever changed them.
var ErrSSHChanged = errors.New("the SSH configuration changed since this change was reviewed")

// ErrSSHRestore is a failed apply whose previous files could not be put back,
// so what was written may still be on disk.
var ErrSSHRestore = errors.New("putting the previous SSH configuration back failed")

// SSHApplyPlan is a validated change, ready to write.
//
// Applying is streamed now, which means the two halves have to come apart: the
// checks answer the request — a lockout is a 409 the operator sees at once,
// not a job that fails a second later — while the write, the `sshd -t` and the
// reload belong to a job whose output is worth watching.
type SSHApplyPlan struct {
	// File is where the change lands, named up front because a settings page
	// that edits a file without saying which is an unmarked edit.
	File string
	// Content is the whole new file, already merged.
	Content string
	// Applied lists the directives being set, for the audit entry.
	Applied []string
	// Remove is a file the change takes away: the drop-in 0.9.2 and earlier
	// wrote, whose lines move into File.
	Remove string
	// Socket is the systemd socket unit that owns SSH's listener, where one
	// does. SocketPorts are the ports it has to be moved onto — writing the
	// directive alone on such a host changes a value sshd never consults.
	Socket      SSHSocket
	SocketPorts []string
	// SELinuxPorts are ports SELinux has to label ssh_port_t before sshd may
	// bind them.
	SELinuxPorts []string
	// Expect is what `sshd -T` has to report afterwards, per directive.
	Expect map[string]string

	host            sshHost
	original        string
	existed         bool
	removedOriginal string
	removedExisted  bool
}

// PlannedFile is one file an apply writes, with its whole new content. An
// empty Content with Remove set is a file the apply deletes.
type PlannedFile struct {
	Path    string
	Content string
	Remove  bool
}

// Files names every file ApplySSHPlan will write, so a caller enrolling the
// apply in a recovery journal can snapshot each one before the first write.
func (p *SSHApplyPlan) Files() []PlannedFile {
	files := []PlannedFile{{Path: p.File, Content: p.Content}}
	if p.Remove != "" {
		files = append(files, PlannedFile{Path: p.Remove, Remove: true})
	}
	if len(p.SocketPorts) > 0 && p.Socket.DropIn != "" && !p.Socket.Generated {
		files = append(files, PlannedFile{
			Path:    p.Socket.DropIn,
			Content: socketDropIn(p.Socket.Unit, p.SocketPorts, p.Socket.Listen),
		})
	}
	return files
}

// unchanged refuses a plan whose files no longer hold what it was built on.
func (p *SSHApplyPlan) unchanged() error {
	check := func(path, want string, existed bool) error {
		got, ok := p.host.readFile(path)
		if ok != existed || got != want {
			return fmt.Errorf("%w: %s is not what it was. Review the change again", ErrSSHChanged, path)
		}
		return nil
	}
	if err := check(p.File, p.original, p.existed); err != nil {
		return err
	}
	if p.Remove != "" {
		return check(p.Remove, p.removedOriginal, p.removedExisted)
	}
	return nil
}

// SocketUnit is the socket unit the apply restarts, or empty.
func (p *SSHApplyPlan) SocketUnit() string {
	if len(p.SocketPorts) == 0 {
		return ""
	}
	return p.Socket.Unit
}

// Failure is the reason a finished apply did not leave the requested
// configuration in force. A written file that sshd did not pick up, or a
// socket that kept its old port, is a success for an immediate apply's report
// and a failure for a pending one, which must then restore the previous state.
func (r *SSHApplyResult) Failure() error {
	switch {
	case r == nil:
		return fmt.Errorf("the SSH apply did not run")
	case r.SocketError != "":
		return fmt.Errorf("%s did not move to the new port: %s", r.SocketUnit, r.SocketError)
	case r.ReloadError != "":
		return fmt.Errorf("sshd did not reload: %s", r.ReloadError)
	}
	return nil
}

// SSHApplyResult reports what happened, in the order it happened, so a
// partial success reads as one.
type SSHApplyResult struct {
	Written  bool   `json:"written"`
	File     string `json:"file"`
	Valid    bool   `json:"valid"`
	Output   string `json:"output,omitempty"`
	Reloaded bool   `json:"reloaded"`
	// NotRunning says sshd was not running, so nothing was reloaded: the
	// settings apply when it starts. Starting it is a decision for the
	// operator, not a side effect of saving.
	NotRunning bool `json:"notRunning,omitempty"`
	// ReloadError is set when the file is good but the daemon would not pick
	// it up. That is a real state and pretending otherwise would leave the
	// operator believing a setting is in force when it is not.
	ReloadError string   `json:"reloadError,omitempty"`
	Applied     []string `json:"applied"`
	// SocketMoved reports that the systemd socket unit was moved onto the new
	// port as well, which on a socket-activated host is the half that actually
	// changes where SSH answers.
	SocketMoved bool   `json:"socketMoved,omitempty"`
	SocketUnit  string `json:"socketUnit,omitempty"`
	SocketError string `json:"socketError,omitempty"`
	// Labelled are the ports SELinux was told sshd may bind.
	Labelled []string `json:"labelled,omitempty"`
}

// PlanSSHSettings validates a change and works out the file it produces.
//
// Nothing is written here. Every refusal this function can make — an unknown
// directive, a value out of range, any of the lockouts, a value another file
// would go on deciding — is one the caller should hear about in the response
// to its own request.
func (s *Service) PlanSSHSettings(ctx context.Context, changes map[string]string) (*SSHApplyPlan, error) {
	clean, err := cleanSSHChanges(changes)
	if err != nil {
		return nil, err
	}
	current := readSSHD(ctx, sshdHost, false)
	if !current.Available {
		return nil, fmt.Errorf("no SSH server configuration found on this host")
	}
	return s.planAgainst(ctx, sshdHost, current, clean)
}

// cleanSSHChanges validates each directive and puts its value in the one form
// that is written.
func cleanSSHChanges(changes map[string]string) (map[string]string, error) {
	if len(changes) == 0 {
		return nil, fmt.Errorf("no settings given")
	}
	clean := map[string]string{}
	for key, value := range changes {
		def, ok := sshDirectiveFor(key)
		if !ok {
			return nil, fmt.Errorf("%q is not a setting this dashboard manages", key)
		}
		if strings.ContainsAny(value, "\n\r") {
			return nil, fmt.Errorf("%s must be a single line", def.Label)
		}
		value = strings.TrimSpace(value)
		switch def.Kind {
		case "list", "ports", "methods":
			// Collapsed to single spaces so the line written is exactly the
			// tokens that were validated, and nothing between them.
			value = strings.Join(strings.Fields(value), " ")
			if def.Kind == "methods" {
				value = strings.ToLower(value)
			}
		default:
			value = strings.ToLower(value)
			if !sshValueRe.MatchString(value) {
				return nil, fmt.Errorf("invalid value for %s", def.Label)
			}
		}
		if err := validateSSHValue(def, value); err != nil {
			return nil, err
		}
		clean[def.Key] = value
	}
	return clean, nil
}

// planAgainst is the plan for a configuration already read, so it can be
// tested against a host built in a directory.
func (s *Service) planAgainst(ctx context.Context, h sshHost, current *SSHDConfig, clean map[string]string) (*SSHApplyPlan, error) {
	if err := guardSSHLockout(current, clean); err != nil {
		return nil, err
	}
	plan := &SSHApplyPlan{host: h, Applied: sortedKeys(clean), Socket: current.Socket}

	if ports, ok := clean["port"]; ok && !sameFields(ports, strings.Join(current.Ports, " ")) {
		added := newFields(ports, current.Ports)
		// Moving the port with no firewall rule for the new one is the same
		// class of mistake as turning off passwords with no key: the change
		// applies, the daemon reloads, and the next connection has nowhere to
		// land. The firewall is the only place that can answer, so it is asked.
		if fw, err := sshFirewallStatus(ctx, s); err == nil {
			for _, port := range added {
				if err := guardSSHPort(port, fw); err != nil {
					return nil, err
				}
			}
		}
		labels, err := planSELinuxPorts(ctx, added)
		if err != nil {
			return nil, err
		}
		plan.SELinuxPorts = labels
		// On a socket-activated host the directive is not what decides where
		// SSH answers, so the socket unit is moved too. Refusing instead would
		// leave the control broken on Ubuntu 24.04, which is the commonest
		// server this runs on; writing only the directive is worse still,
		// because it reports success and moves nothing.
		if current.Socket.Active() {
			plan.SocketPorts = strings.Fields(ports)
		}
	}

	plan.File = current.ManagedFile
	plan.original, plan.existed = h.readFile(plan.File)
	base := plan.original
	if filepath.Base(plan.File) == managedDropIn {
		legacy := filepath.Join(filepath.Dir(plan.File), legacyDropIn)
		if content, ok := h.readFile(legacy); ok {
			// 0.9.2 wrote here, where a cloud-init drop-in beat it. Its lines
			// move into the file that sorts first, after whatever that file
			// already holds, so the earlier of two values still wins.
			plan.Remove, plan.removedOriginal, plan.removedExisted = legacy, content, true
			base = joinConfig(base, content)
		}
	}
	plan.Content = applyDirectives(base, writeKeys(current, clean), filepath.Base(plan.File) == managedDropIn)
	plan.Expect = clean

	// Read the files as sshd will once this is written, and refuse a value
	// some other line goes on deciding: an earlier drop-in, a line above the
	// Include, a Port or AllowUsers line elsewhere that adds to the new one.
	overrides := map[string]*string{plan.File: &plan.Content}
	if plan.Remove != "" {
		overrides[plan.Remove] = nil
	}
	tree, err := h.readTree(current.ConfigFile, overrides)
	if err != nil {
		return nil, fmt.Errorf("reading %s: %w", current.ConfigFile, err)
	}
	if err := notInForce(tree, plan.File, clean); err != nil {
		return nil, err
	}
	return plan, nil
}

// sshFirewallStatus is the firewall a port move is checked against.
var sshFirewallStatus = func(ctx context.Context, s *Service) (*FirewallStatus, error) {
	return s.Status(ctx)
}

// writeKeys maps each change onto the keyword the installed sshd reads it
// under: ChallengeResponseAuthentication on an sshd that knows no other.
func writeKeys(current *SSHDConfig, clean map[string]string) map[string]string {
	out := map[string]string{}
	for key, value := range clean {
		write := key
		for _, s := range current.Settings {
			if s.Key == key && s.keyword != "" {
				write = s.keyword
			}
		}
		out[write] = value
	}
	return out
}

// notInForce compares what the files say once written with what was asked.
func notInForce(tree *sshTree, file string, clean map[string]string) error {
	var problems []string
	for _, key := range sortedKeys(clean) {
		def, _ := sshDirectiveFor(key)
		want := clean[key]
		values := tree.Values[key]
		switch def.Kind {
		case "list", "ports":
			// Every line counts: sshd adds them up.
			got := []string{}
			var others []sshValue
			for _, v := range values {
				got = append(got, strings.Fields(v.Value)...)
				if v.File != file {
					others = append(others, v)
				}
			}
			if !sameFields(strings.Join(got, " "), want) && len(others) > 0 {
				problems = append(problems, fmt.Sprintf("%s adds %s %s", place(others[0]), canonicalDirective(key), others[0].Value))
			}
		default:
			if len(values) == 0 {
				continue
			}
			if v := values[0]; v.File != file && !strings.EqualFold(def.canonical(v.Value), want) {
				problems = append(problems, fmt.Sprintf("%s sets %s %s first", place(v), canonicalDirective(key), v.Value))
			}
		}
	}
	if len(problems) == 0 {
		return nil
	}
	return fmt.Errorf("%w: sshd uses the first value it reads, and %s. Remove that line, then apply again",
		ErrSSHNotInForce, strings.Join(problems, "; "))
}

func place(v sshValue) string {
	return fmt.Sprintf("%s line %d", v.File, v.Line)
}

func joinConfig(a, b string) string {
	if a == "" {
		return b
	}
	if !strings.HasSuffix(a, "\n") {
		a += "\n"
	}
	return a + b
}

func sameFields(a, b string) bool {
	x, y := strings.Fields(a), strings.Fields(b)
	sort.Strings(x)
	sort.Strings(y)
	return strings.Join(x, " ") == strings.Join(y, " ")
}

func newFields(list string, had []string) []string {
	old := map[string]bool{}
	for _, h := range had {
		old[h] = true
	}
	out := []string{}
	for _, f := range strings.Fields(list) {
		if !old[f] {
			out = append(out, f)
		}
	}
	return out
}

// ApplySSHPlan writes, validates, checks the values took, and reloads,
// narrating as it goes.
func (s *Service) ApplySSHPlan(ctx context.Context, plan *SSHApplyPlan, out LineWriter) (*SSHApplyResult, error) {
	res := &SSHApplyResult{File: plan.File, Applied: plan.Applied}
	sshdWriteMu.Lock()
	defer sshdWriteMu.Unlock()
	h := plan.host
	// The plan was made from the files as they were when it was reviewed, and
	// its content is a whole file built on them. Another save, or a hand
	// edit, since then would be overwritten without a word, and a rollback
	// would put back the review-time file over it.
	if err := plan.unchanged(); err != nil {
		return res, err
	}
	out.Status("Writing %s", plan.File)
	if err := writeSSHFile(h.path(plan.File), plan.Content); err != nil {
		return res, explainWriteError(plan.File, err)
	}
	res.Written = true
	restore := func() error {
		err := restoreSSHFile(h.path(plan.File), plan.original, plan.existed)
		if plan.Remove != "" {
			err = errors.Join(err, restoreSSHFile(h.path(plan.Remove), plan.removedOriginal, plan.removedExisted))
		}
		if err != nil {
			out.Line("stderr", err.Error())
			return fmt.Errorf("%w: %v", ErrSSHRestore, err)
		}
		return nil
	}
	// fail puts the previous files back and returns why it had to, saying so
	// when putting them back failed too.
	fail := func(cause error) error {
		if err := restore(); err != nil {
			return fmt.Errorf("%w; %w", cause, err)
		}
		return cause
	}
	if plan.Remove != "" {
		out.Status("Removing %s, whose lines moved into %s", plan.Remove, filepath.Base(plan.File))
		if err := os.Remove(h.path(plan.Remove)); err != nil && !errors.Is(err, os.ErrNotExist) {
			return res, fail(explainWriteError(plan.Remove, err))
		}
	}

	out.Status("Testing the configuration with sshd -t")
	valid, output := sshdTest(ctx)
	if !valid && ensurePrivsep(ctx, output) {
		valid, output = sshdTest(ctx)
	}
	res.Valid, res.Output = valid, output
	for _, line := range strings.Split(strings.TrimSpace(output), "\n") {
		if line != "" {
			out.Line("stderr", line)
		}
	}
	if !valid {
		out.Status("Rejected — putting the previous file back")
		return res, fail(ErrSSHInvalid)
	}

	// What sshd would now use. The plan read the files the same way, but
	// sshd's own answer is the one that counts.
	if bin, ok := sshdBinary(); ok {
		if dump, _, ran := sshdDump(ctx, bin); ran {
			if err := verifyDump(parseSSHDDump(dump), plan.Expect); err != nil {
				out.Line("stderr", err.Error())
				out.Status("Not in force — putting the previous file back")
				return res, fail(err)
			}
		}
	}

	if len(plan.SELinuxPorts) > 0 {
		out.Status("Labelling port %s for sshd in SELinux", strings.Join(plan.SELinuxPorts, ", "))
		if err := labelSELinuxPorts(ctx, plan.SELinuxPorts); err != nil {
			out.Line("stderr", err.Error())
			return res, fail(fmt.Errorf("SELinux would refuse sshd the new port, and labelling it failed: %w", err))
		}
		res.Labelled = plan.SELinuxPorts
	}

	// The socket first, because it is the half that decides where connections
	// land. A socket that fails to restart listens nowhere at all, so a failure
	// here puts the previous files back and the socket on its old port, and
	// the apply stops: nothing it wrote is left in force.
	if len(plan.SocketPorts) > 0 {
		res.SocketUnit = plan.Socket.Unit
		if err := applySocketPort(ctx, plan.Socket, plan.SocketPorts, out, restore); err != nil {
			res.SocketError = err.Error()
			return res, err
		}
		res.SocketMoved = true
	}

	out.Status("Reloading sshd")
	reloaded, err := reloadSSHD(ctx)
	if err != nil {
		// The file is good; the daemon would not pick it up. That is a real
		// state, and pretending otherwise would leave the operator believing
		// a setting is in force when it is not.
		res.ReloadError = err.Error()
		out.Line("stderr", err.Error())
		return res, nil
	}
	if !reloaded {
		res.NotRunning = true
		if readSSHSocket(ctx).Active() {
			// Socket activation: sshd is started by the next connection and
			// reads the new file then, so "not running" would mislead.
			out.Status("sshd starts on the next connection and reads these settings then.")
		} else {
			out.Status("sshd is not running, so nothing was reloaded: the settings apply when it starts.")
		}
		return res, nil
	}
	res.Reloaded = true
	out.Status("Done. Existing sessions are untouched by a reload — check a second terminal before closing this one.")
	return res, nil
}

// verifyDump compares `sshd -T` with what was asked. Only the kinds sshd prints
// in the form they were written are compared: MaxStartups is printed expanded.
func verifyDump(values map[string][]string, expect map[string]string) error {
	var wrong []string
	for _, key := range sortedKeys(expect) {
		def, _ := sshDirectiveFor(key)
		want := expect[key]
		read, present := def.readKey(values)
		got := values[read]
		switch def.Kind {
		case "startups":
			continue
		case "list":
			if !present && want == "" {
				continue
			}
			joined := []string{}
			for _, line := range got {
				joined = append(joined, strings.Fields(line)...)
			}
			if !sameFields(strings.Join(joined, " "), want) {
				wrong = append(wrong, fmt.Sprintf("%s is %q", canonicalDirective(key), strings.Join(joined, " ")))
			}
		case "ports":
			if !sameFields(strings.Join(got, " "), want) {
				wrong = append(wrong, fmt.Sprintf("Port is %s", strings.Join(got, " ")))
			}
		default:
			if !present {
				continue
			}
			if v := def.canonical(first(got, "")); !strings.EqualFold(v, want) {
				wrong = append(wrong, fmt.Sprintf("%s is %s", canonicalDirective(key), v))
			}
		}
	}
	if len(wrong) == 0 {
		return nil
	}
	return fmt.Errorf("%w: after the write sshd reports %s. Another file or a Match block still decides it", ErrSSHNotInForce, strings.Join(wrong, ", "))
}

// explainWriteError says why a write to /etc failed in words: a read-only /etc
// and an immutable file are the two an operator can do something about.
func explainWriteError(path string, err error) error {
	switch {
	case errors.Is(err, syscall.EROFS):
		return fmt.Errorf("%s is on a read-only filesystem, so it cannot be changed from here", path)
	case errors.Is(err, syscall.EPERM) || errors.Is(err, os.ErrPermission):
		return fmt.Errorf("%s cannot be changed: it is immutable (chattr +i) or the dashboard lacks permission. %w", path, err)
	}
	return err
}

// LineWriter is the narrow slice of a job's emitter this package needs. Taking
// an interface rather than importing the jobs package keeps netsec free of a
// dependency on how its output is transported.
type LineWriter interface {
	Status(format string, args ...any)
	Line(stream, text string)
}

// ApplySSHSettings is plan-then-apply in one call, for callers with nowhere to
// stream to.
func (s *Service) ApplySSHSettings(ctx context.Context, changes map[string]string) (*SSHApplyResult, error) {
	plan, err := s.PlanSSHSettings(ctx, changes)
	if err != nil {
		return nil, err
	}
	return s.ApplySSHPlan(ctx, plan, discardLines{})
}

type discardLines struct{}

func (discardLines) Status(string, ...any) {}
func (discardLines) Line(string, string)   {}

// guardSSHLockout refuses the changes that leave nobody a way in.
//
// The same reasoning as the firewall's guard, and the same narrowness: only
// the certain cases are refused. Disabling passwords on a host where somebody
// can still log in with a key is the correct thing to do and must not be
// blocked; doing it on a host where nobody can is the single commonest way
// people lose a server they were in the middle of securing.
//
// "Somebody can log in with a key" is more than "a key file exists": the
// account needs a shell, root needs PermitRootLogin to let it, and the allow
// and deny lists have to let it through. And a password is more than
// PasswordAuthentication: keyboard-interactive with UsePAM asks for the same
// password, so turning the one off with the other on leaves passwords working.
func guardSSHLockout(current *SSHDConfig, changes map[string]string) error {
	eff := effectiveSSH(current, changes)
	password := eff("passwordauthentication") != "no"
	kbd := eff("kbdinteractiveauthentication") != "no"
	pam := strings.EqualFold(current.Facts.UsePAM, "yes")
	passwordsWork := password || (kbd && pam)
	pubkey := eff("pubkeyauthentication") != "no"

	if !passwordsWork && !pubkey {
		return fmt.Errorf("%w: with both passwords and keys refused, nothing could authenticate", ErrLockout)
	}
	// The lists bind every method, passwords included, so a list that admits
	// no account at all is a lockout whatever else is on. Only that certain
	// case: which account the operator uses is not something this can know.
	if current.loginAccounts != nil && touches(changes, "allowusers", "allowgroups", "denyusers", "denygroups", "permitrootlogin") &&
		!listsAdmitAnyone(current.loginAccounts, eff) {
		return fmt.Errorf("%w: AllowUsers, AllowGroups, DenyUsers, DenyGroups and root login together admit no account on this host with a login shell, so nobody could log in by any method", ErrLockout)
	}
	// A Match block's own values replace the global ones for whoever it
	// matches. The guard cannot tell who that is, so a block this change
	// leaves with no way to authenticate is refused even if it matches
	// nobody the operator logs in as.
	if touches(changes, "passwordauthentication", "kbdinteractiveauthentication", "pubkeyauthentication", "authenticationmethods") {
		before := effectiveSSH(current, nil)
		for _, b := range current.MatchBlocks {
			if b.Own || len(b.settings) == 0 {
				continue
			}
			if blockAdmits(b, before, pam) && !blockAdmits(b, eff, pam) {
				return fmt.Errorf("%w: the block at %s line %d (Match %s) sets its own authentication, and with this change whoever it matches would have no way to authenticate. Change that block first",
					ErrLockout, b.File, b.Line, b.Criteria)
			}
		}
	}
	enabled := map[string]bool{"publickey": pubkey, "password": password, "keyboard-interactive": kbd}
	lists := methodLists(eff("authenticationmethods"))
	needKey := !passwordsWork
	if lists != nil {
		usable := 0
		needKey = true
		for _, list := range lists {
			if !listSatisfiable(list, enabled) {
				continue
			}
			usable++
			if !contains(list, "publickey") {
				needKey = false
			}
		}
		if usable == 0 {
			return fmt.Errorf("%w: every list of required methods names a method that is off, so no login could pass", ErrLockout)
		}
	}
	if !needKey {
		return nil
	}
	if current.KeySources.Partial {
		// Keys come from AuthorizedKeysCommand too, which no file here can
		// answer for. Refusing on "nobody holds a key" would be refusing on
		// a guess; the review says so instead.
		return nil
	}
	if len(current.KeyedAccounts) == 0 {
		return fmt.Errorf("%w: no account on this host has an authorized SSH key, so turning off password authentication would leave no way to log in", ErrLockout)
	}
	if reason := keyedLoginBlocked(current.KeyedAccounts, eff); reason != "" {
		return fmt.Errorf("%w: %s, and passwords are off", ErrLockout, reason)
	}
	return nil
}

// keyedLoginBlocked says why no account holding a key could log in, or "" when
// one could.
func keyedLoginBlocked(accounts []KeyedAccount, eff func(string) string) string {
	root := eff("permitrootlogin")
	allowUsers, denyUsers := strings.Fields(eff("allowusers")), strings.Fields(eff("denyusers"))
	allowGroups, denyGroups := strings.Fields(eff("allowgroups")), strings.Fields(eff("denygroups"))
	reasons := map[string]bool{}
	for _, a := range accounts {
		switch {
		case a.NoShell:
			reasons["the accounts holding a key have no login shell"] = true
		case a.Confined:
			reasons["every key held runs a forced command or is a certificate authority, which opens no shell"] = true
		case a.User == "root" && root != "yes" && root != "prohibit-password" && root != "without-password":
			if len(accounts) == 1 {
				reasons["root is the only account with an authorized key, and root may not log in"] = true
			} else {
				reasons["root may not log in"] = true
			}
		case matchesAny(a.User, denyUsers):
			reasons["DenyUsers names every account holding a key"] = true
		case len(allowUsers) > 0 && !matchesAny(a.User, allowUsers):
			reasons["none of the accounts holding an SSH key are on that list"] = true
		case anyGroupMatches(a.Groups, denyGroups):
			reasons["DenyGroups covers every account holding a key"] = true
		case len(allowGroups) > 0 && !anyGroupMatches(a.Groups, allowGroups):
			reasons["none of the accounts holding an SSH key are in AllowGroups"] = true
		default:
			return ""
		}
	}
	out := []string{}
	for r := range reasons {
		out = append(out, r)
	}
	sort.Strings(out)
	return strings.Join(out, "; ")
}

// effectiveSSH is the value sshd would use for a key once changes are applied:
// the change, else what sshd reports now, else its default. Account and group
// lists keep their case, because sshd compares names exactly.
func effectiveSSH(current *SSHDConfig, changes map[string]string) func(string) string {
	norm := func(key, v string) string {
		if def, ok := sshDirectiveFor(key); ok && def.Kind == "list" {
			return v
		}
		return strings.ToLower(v)
	}
	return func(key string) string {
		if v, ok := changes[key]; ok {
			return norm(key, v)
		}
		for _, s := range current.Settings {
			if s.Key == key {
				return norm(key, s.Value)
			}
		}
		if def, ok := sshDirectiveFor(key); ok {
			return def.Default
		}
		return ""
	}
}

func touches(changes map[string]string, keys ...string) bool {
	for _, k := range keys {
		if _, ok := changes[k]; ok {
			return true
		}
	}
	return false
}

// listsAdmitAnyone reports whether the allow and deny lists, and the root
// setting, let at least one account with a login shell through.
func listsAdmitAnyone(accounts []loginAccount, eff func(string) string) bool {
	root := eff("permitrootlogin")
	allowUsers, denyUsers := strings.Fields(eff("allowusers")), strings.Fields(eff("denyusers"))
	allowGroups, denyGroups := strings.Fields(eff("allowgroups")), strings.Fields(eff("denygroups"))
	for _, a := range accounts {
		switch {
		case a.User == "root" && (root == "no" || root == "forced-commands-only"):
		case matchesAny(a.User, denyUsers), anyGroupMatches(a.Groups, denyGroups):
		case len(allowUsers) > 0 && !matchesAny(a.User, allowUsers):
		case len(allowGroups) > 0 && !anyGroupMatches(a.Groups, allowGroups):
		default:
			return true
		}
	}
	return false
}

// blockAdmits reports whether a Match block leaves whoever it matches a way to
// authenticate, its own values standing in for the global ones.
func blockAdmits(b SSHMatch, eff func(string) string, pam bool) bool {
	val := func(key string) string {
		if v, ok := b.settings[key]; ok {
			return strings.ToLower(v)
		}
		return eff(key)
	}
	enabled := map[string]bool{
		"publickey":            val("pubkeyauthentication") != "no",
		"password":             val("passwordauthentication") != "no",
		"keyboard-interactive": val("kbdinteractiveauthentication") != "no",
	}
	if lists := methodLists(val("authenticationmethods")); lists != nil {
		for _, list := range lists {
			if listSatisfiable(list, enabled) {
				return true
			}
		}
		return false
	}
	return enabled["publickey"] || enabled["password"] || (enabled["keyboard-interactive"] && pam)
}

// matchesAny applies sshd's patterns to an account name: * and ? wildcards, and
// user@host, whose host part is the connection's business, not the name's.
func matchesAny(user string, patterns []string) bool {
	for _, p := range patterns {
		name, _, _ := strings.Cut(p, "@")
		if ok, _ := filepath.Match(name, user); ok {
			return true
		}
	}
	return false
}

func anyGroupMatches(groups, patterns []string) bool {
	for _, g := range groups {
		if matchesAny(g, patterns) {
			return true
		}
	}
	return false
}

// methodLists reads AuthenticationMethods; nil means "any".
func methodLists(value string) [][]string {
	value = strings.TrimSpace(value)
	if value == "" || value == "any" {
		return nil
	}
	out := [][]string{}
	for _, list := range strings.Fields(value) {
		methods := []string{}
		for _, m := range strings.Split(list, ",") {
			base, _, _ := strings.Cut(m, ":")
			methods = append(methods, base)
		}
		out = append(out, methods)
	}
	return out
}

// listSatisfiable: every method in the list has to be on. A method this page
// does not read (hostbased, gssapi-with-mic) is given the benefit of the doubt.
func listSatisfiable(list []string, enabled map[string]bool) bool {
	for _, m := range list {
		if on, known := enabled[m]; known && !on {
			return false
		}
	}
	return true
}

func contains(list []string, s string) bool {
	for _, v := range list {
		if v == s {
			return true
		}
	}
	return false
}

// guardSSHPort refuses a port move the firewall would not admit.
//
// Only the certain case, like every other guard here: a firewall that is off,
// or one whose inbound default is allow, admits the new port already and the
// move is safe. An active default-deny firewall with no rule for the port is a
// lockout with a reload attached to it.
func guardSSHPort(port string, fw *FirewallStatus) error {
	if fw == nil || !fw.Available || !fw.Enabled {
		return nil
	}
	if fw.Policy.Incoming == "" || fw.Policy.Incoming == "allow" {
		return nil
	}
	for _, r := range fw.Rules {
		if r.Action != "ALLOW" && r.Action != "LIMIT" {
			continue
		}
		if r.Port == port || strings.HasPrefix(r.To, port+"/") || r.To == port {
			return nil
		}
		// A comma-separated rule covers several ports at once.
		for _, p := range strings.Split(r.Port, ",") {
			if strings.TrimSpace(p) == port {
				return nil
			}
		}
	}
	return fmt.Errorf("%w: the firewall denies inbound traffic by default and no rule allows port %s. Add that rule first, then move sshd onto it",
		ErrLockout, port)
}

// applyDirectives rewrites configuration text so each directive is set once.
//
// The first value wins in sshd, so a directive already present is replaced
// where it stands rather than appended — appending would write a line the
// daemon reads and discards, which looks identical to a setting that took
// effect. Later duplicates are commented out with a marker rather than
// deleted, so an operator reading the file afterwards can see what was there.
// Port is the one directive written as several lines, one per port.
func applyDirectives(content string, changes map[string]string, header bool) string {
	seen := map[string]bool{}
	var out []string
	// Everything from the first Match on applies only to whom it matches, so
	// a line there is never the global value, and a directive added at the
	// end would land inside the last block: global lines go before it.
	var conditional []string
	lines := func(key, value string) []string {
		if key == "port" {
			ls := []string{}
			for _, p := range strings.Fields(value) {
				ls = append(ls, "Port "+p)
			}
			return ls
		}
		return []string{canonicalDirective(key) + " " + value}
	}
	if content != "" {
		sc := bufio.NewScanner(strings.NewReader(content))
		sc.Buffer(make([]byte, 0, 8192), 1<<20)
		for sc.Scan() {
			line := sc.Text()
			if conditional != nil {
				conditional = append(conditional, line)
				continue
			}
			key, _, ok := splitDirective(line)
			if !ok {
				out = append(out, line)
				continue
			}
			if key == "match" {
				conditional = []string{line}
				continue
			}
			value, managed := changes[key]
			if !managed {
				out = append(out, line)
				continue
			}
			if seen[key] {
				out = append(out, "# "+strings.TrimSpace(line)+"  # superseded, set above by Just Dashboard")
				continue
			}
			seen[key] = true
			if value == "" {
				out = append(out, "# "+strings.TrimSpace(line)+"  # removed by Just Dashboard")
				continue
			}
			out = append(out, lines(key, value)...)
		}
	}
	missing := []string{}
	for key, value := range changes {
		// An empty value means "no restriction", and there was nothing there
		// to comment out — writing the keyword with no argument would stop
		// sshd from starting.
		if !seen[key] && value != "" {
			missing = append(missing, key)
		}
	}
	sort.Strings(missing)
	if len(missing) > 0 {
		if len(out) > 0 && strings.TrimSpace(out[len(out)-1]) != "" {
			out = append(out, "")
		}
		if header && content == "" {
			out = append(out,
				"# Written by Just Dashboard. Named to sort before the other drop-ins,",
				"# because sshd keeps the first value it reads for a keyword: these",
				"# override cloud-init's and the distribution's files and sshd_config.")
		} else {
			out = append(out, "# Set by Just Dashboard")
		}
		for _, key := range missing {
			out = append(out, lines(key, changes[key])...)
		}
	}
	if conditional != nil {
		if len(missing) > 0 {
			out = append(out, "")
		}
		out = append(out, conditional...)
	}
	return strings.Join(out, "\n") + "\n"
}

func sortedKeys(m map[string]string) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

// readFileOrEmpty reads a host file this process can open as is.
func readFileOrEmpty(path string) (string, bool) {
	return sshHost{}.readFile(path)
}

func (h sshHost) readFile(path string) (string, bool) {
	b, err := os.ReadFile(h.path(path))
	if err != nil {
		return "", false
	}
	return string(b), true
}

// writeSSHFile writes through a temporary file in the same directory, keeping
// the previous content as .bak.
//
// An existing file keeps the mode it had: sshd_config is 0644 on most
// distributions and quietly tightening a system file to 0600 is a change
// nobody asked for. A file being created is 0600, which is the safe default
// for something sshd refuses to start behind if it is group-writable. The
// .bak does not end in .conf, so the drop-in directory's glob never reads it.
func writeSSHFile(path, content string) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	mode := fileModeOr(path, 0o600)
	if prev, err := os.ReadFile(path); err == nil {
		os.WriteFile(path+".bak", prev, mode)
	}
	return replaceFile(path, content, mode)
}

// replaceFile swaps content in whole: a reader sees the old file or the new
// one, never half of either.
func replaceFile(path, content string, mode os.FileMode) error {
	dir := filepath.Dir(path)
	tmp, err := os.CreateTemp(dir, ".jd-sshd-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err := tmp.WriteString(content); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Chmod(tmp.Name(), mode); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}

func fileModeOr(path string, fallback os.FileMode) os.FileMode {
	if st, err := os.Stat(path); err == nil {
		return st.Mode().Perm()
	}
	return fallback
}

// restoreSSHFile puts a file back as it was before an apply, or removes the
// one the apply created. Through replaceFile and not over the .bak: the .bak
// already holds the previous content, and a rollback is the moment it matters
// that sshd never reads half a file.
func restoreSSHFile(path, original string, existed bool) error {
	if existed {
		if err := replaceFile(path, original, fileModeOr(path, 0o600)); err != nil {
			return fmt.Errorf("putting %s back: %w", path, err)
		}
		return nil
	}
	if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("removing %s: %w", path, err)
	}
	return nil
}

// sshdTest runs `sshd -t`.
var sshdTest = func(ctx context.Context) (bool, string) {
	bin, ok := sshdBinary()
	if !ok {
		return false, "sshd binary not found, so the configuration could not be tested"
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	out, err := hostexec.CommandOnHost(ctx, bin, "-t").CombinedOutput()
	return err == nil, strings.TrimSpace(string(out))
}

// reloadSSH is reloadSSHD for a caller that only needs to know it failed.
func reloadSSH(ctx context.Context) error {
	_, err := reloadSSHD(ctx)
	return err
}

// reloadSSHD asks a running sshd to re-read its configuration, and reports
// whether one was running. `try-reload-or-restart` is the verb because it
// leaves a stopped unit stopped: saving a setting used to start an sshd the
// operator had stopped, as a side effect nobody asked for. The unit systemd
// says runs sshd is tried first, then both names: ssh on the Debian family,
// sshd elsewhere. Behind Ubuntu's ssh.socket an inactive ssh.service is the
// normal state, and the next connection starts sshd with the new files.
var reloadSSHD = func(ctx context.Context) (bool, error) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	if !hostexec.AvailableOnHost("systemctl") {
		// Not a host this installs on; the SysV and OpenRC verbs are kept so
		// a hand-installed dashboard is not told nothing could be reloaded.
		for _, unit := range []string{"sshd", "ssh"} {
			for _, argv := range [][]string{{"rc-service", unit, "reload"}, {"service", unit, "reload"}} {
				if hostexec.AvailableOnHost(argv[0]) && hostexec.CommandOnHost(ctx, argv[0], argv[1:]...).Run() == nil {
					return true, nil
				}
			}
		}
		return false, fmt.Errorf("no ssh service responded to a reload")
	}
	svc := readSSHService(ctx)
	if svc != nil && svc.Active != "active" && svc.Active != "reloading" {
		return false, nil
	}
	units := []string{}
	if svc != nil && svc.Unit != "" {
		units = append(units, svc.Unit)
	}
	units = append(units, sshServiceUnits...)
	var last string
	for _, unit := range units {
		out, err := hostexec.CommandOnHost(ctx, "systemctl", "try-reload-or-restart", unit).CombinedOutput()
		if err == nil {
			return true, nil
		}
		if text := strings.TrimSpace(string(out)); text != "" {
			last = text
		}
	}
	if last == "" {
		last = "no ssh service responded to a reload"
	}
	return false, fmt.Errorf("%s", last)
}
