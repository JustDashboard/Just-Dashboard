package netsec

import (
	"bufio"
	"context"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
)

// Tuning a jail through fail2ban-client changes the running server and nothing
// else, so the setting is gone at the next restart.
//
// That is exactly the trap this codebase refuses elsewhere: a control whose
// effect quietly disappears is worse than no control, because the page goes on
// reporting the value somebody chose. The runtime call still happens first —
// it is what makes the change take effect now — and the same values are then
// written into a drop-in so they survive.
//
// fail2ban reads jail.conf, then jail.d/*.conf, then jail.local, then
// jail.d/*.local, and the last one wins. A .local file in jail.d is therefore
// the only place a write is guaranteed to beat whatever the distribution
// shipped, which is why the extension matters as much as the name.
const jailOverrideFile = "99-just-dashboard.local"

func jailOverridePath() string {
	if base := fail2banConfigDir(); base != "" {
		return filepath.Join(base, "jail.d", jailOverrideFile)
	}
	return ""
}

// JailParamResult separates the two halves, because they fail independently:
// the running server can accept a value that cannot be written to disk, and a
// stopped fail2ban can be configured for its next start.
type JailParamResult struct {
	Applied   bool   `json:"applied"`
	Persisted bool   `json:"persisted"`
	File      string `json:"file,omitempty"`
	Output    string `json:"output,omitempty"`
	Warning   string `json:"warning,omitempty"`
}

// SetJailParams changes one or more of a jail's parameters, now and for good.
func (s *Service) SetJailParams(ctx context.Context, jail string, params map[string]int) (*JailParamResult, error) {
	if !jailNameRe.MatchString(jail) {
		return nil, fmt.Errorf("invalid jail name %q", jail)
	}
	if len(params) == 0 {
		return nil, fmt.Errorf("no parameters given")
	}
	clean := map[string]int{}
	for param, value := range params {
		param = strings.ToLower(strings.TrimSpace(param))
		bounds, ok := jailParams[param]
		if !ok {
			return nil, fmt.Errorf("%q is not a parameter this dashboard sets", param)
		}
		if value < bounds.min || value > bounds.max {
			return nil, fmt.Errorf("%s must be between %d and %d", param, bounds.min, bounds.max)
		}
		clean[param] = value
	}

	res := &JailParamResult{}
	var outputs []string
	for _, param := range sortedParams(clean) {
		out, err := run(ctx, "fail2ban-client", "set", jail, param, strconv.Itoa(clean[param]))
		if err != nil {
			// A stopped fail2ban refuses the runtime call, which is not a
			// reason to skip the persistent half — the value is exactly what
			// it should start with next time.
			res.Warning = "The running server did not accept the change: " + err.Error()
			break
		}
		outputs = append(outputs, strings.TrimSpace(out))
		res.Applied = true
	}
	res.Output = strings.Join(outputs, "\n")

	path := jailOverridePath()
	if path == "" {
		res.Warning = "No /etc/fail2ban directory, so the change applies to the running server only and will be lost on restart."
		return res, nil
	}
	defer s.forgetFail2ban(jail)
	existing, _ := os.ReadFile(path)
	merged := mergeJailOverrides(string(existing), jail, numeric(clean))
	warn, err := s.writeTestedOverride(ctx, path, string(existing), merged)
	if err != nil {
		res.Warning = "Applied to the running server, but not written to disk: " + err.Error()
		return res, nil
	}
	if warn != "" && res.Warning == "" {
		res.Warning = warn
	}
	res.Persisted, res.File = true, path
	return res, nil
}

// numeric renders the integer parameters as the strings the file holds. The
// merge takes strings because not every persisted value is a number —
// ignoreip is a list of addresses and needs the same drop-in.
func numeric(params map[string]int) map[string]string {
	out := make(map[string]string, len(params))
	for k, v := range params {
		out[k] = strconv.Itoa(v)
	}
	return out
}

// PersistJailValue writes one non-numeric parameter into the same drop-in.
//
// It exists for ignoreip, which had the exact problem this whole file was
// added to fix: fail2ban-client's addignoreip changes the running server and
// nothing else, so the allowlist an operator adds after banning themselves is
// gone at the next restart — silently, with the page still showing it.
func (s *Service) PersistJailValue(ctx context.Context, jail, param, value string) (string, error) {
	path := jailOverridePath()
	if path == "" {
		return "", fmt.Errorf("no /etc/fail2ban directory")
	}
	existing, _ := os.ReadFile(path)
	merged := mergeJailOverrides(string(existing), jail, map[string]string{param: value})
	if _, err := s.writeTestedOverride(ctx, path, string(existing), merged); err != nil {
		return "", err
	}
	return path, nil
}

// writeTestedOverride writes the drop-in and has fail2ban read its whole
// configuration back (`fail2ban-client -t`, every supported release has it)
// before the write is kept: a file the next start refuses is a server that
// does not come back after a reboot, which is worse than a setting that did
// not stick. A refused write is put back as it was.
//
// A configuration that already failed before this write is not this write's
// fault — the Debian 12 host whose sshd jail names an auth.log it does not
// keep fails the test whatever the drop-in says — so the old file is tested
// too, and where it fails the same way the new one is kept with a warning.
func (s *Service) writeTestedOverride(ctx context.Context, path, previous, next string) (warning string, err error) {
	if err := writeJailOverride(path, next); err != nil {
		return "", err
	}
	if !s.Fail2banAvailable() {
		return "", nil
	}
	out, terr := run(ctx, fail2banClient, "-t")
	if terr == nil {
		return "", nil
	}
	said := testFailure(out, terr)
	if err := restoreOverride(path, previous); err != nil {
		return "", fmt.Errorf("fail2ban refused the new file (%s), and the old one could not be put back: %w", said, err)
	}
	if out, perr := run(ctx, fail2banClient, "-t"); perr != nil {
		// It failed before this change as well: keep the change.
		if err := writeJailOverride(path, next); err != nil {
			return "", err
		}
		return "Written, though fail2ban's configuration does not load as it stands: " + testFailure(out, perr), nil
	}
	return "", fmt.Errorf("fail2ban refused it, so the file was put back as it was: %s", said)
}

// restoreOverride puts the drop-in back as it was, or removes it where there
// was none.
func restoreOverride(path, previous string) error {
	if previous == "" {
		if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
			return err
		}
		return nil
	}
	return writeJailOverride(path, previous)
}

// testFailure is the line `fail2ban-client -t` failed on, without the logger
// prefix and the closing "ERROR: test configuration failed".
func testFailure(out string, err error) string {
	for line := range strings.Lines(clientError(out, err)) {
		line = strings.TrimSpace(line)
		if line == "" || strings.Contains(line, "test configuration failed") || strings.Contains(line, "WARNING") {
			continue
		}
		return strings.TrimPrefix(line, "Failed during configuration: ")
	}
	return "the configuration test failed"
}

// JournalResult is what switching a jail to the journal did.
type JournalResult struct {
	File string `json:"file"`
	// Restarted says fail2ban was started again; Reloaded that only the jail
	// was, which keeps every other jail's bans in place.
	Restarted bool   `json:"restarted,omitempty"`
	Reloaded  bool   `json:"reloaded,omitempty"`
	Warning   string `json:"warning,omitempty"`
}

// ReadJournal points a jail at the journal (`backend = systemd`), for a
// jail whose log file this host does not keep. It is written to the drop-in,
// tested, and then the running server reloads that jail alone; a fail2ban
// that could not start because of it is started.
func (s *Service) ReadJournal(ctx context.Context, jail string) (*JournalResult, error) {
	if !jailNameRe.MatchString(jail) {
		return nil, fmt.Errorf("invalid jail name %q", jail)
	}
	if !filterReadsJournal(jail) {
		return nil, fmt.Errorf("%s's filter names no journal match, so it cannot read the journal", jail)
	}
	path := jailOverridePath()
	if path == "" {
		return nil, fmt.Errorf("no /etc/fail2ban directory")
	}
	defer s.forgetFail2ban(jail)
	existing, _ := os.ReadFile(path)
	merged := mergeJailOverrides(string(existing), jail, map[string]string{"backend": "systemd"})
	warn, err := s.writeTestedOverride(ctx, path, string(existing), merged)
	if err != nil {
		return nil, err
	}
	res := &JournalResult{File: path, Warning: warn}
	if _, err := run(ctx, fail2banClient, "status", jail); err == nil {
		if out, err := run(ctx, fail2banClient, "reload", jail); err != nil {
			said := clientError(out, err)
			return nil, s.undoJournal(ctx, path, string(existing), []string{fail2banClient, "reload", jail},
				fmt.Sprintf("%s did not reload onto the journal (%s)", jail, said))
		}
		res.Reloaded = true
		return res, nil
	}
	if out, err := run(ctx, "systemctl", "restart", "fail2ban.service"); err != nil {
		said := headLine(clientError(out, err))
		return nil, s.undoJournal(ctx, path, string(existing), []string{"systemctl", "restart", "fail2ban.service"},
			fmt.Sprintf("fail2ban did not start with the jail on the journal (%s)", said))
	}
	res.Restarted = true
	return res, nil
}

// undoJournal puts the drop-in back after the reload or start that followed
// the switch failed, and runs that reload or start again on the old file. A
// tested file can still be one the server will not run — the systemd backend
// without its Python module — and keeping it would leave the jail, or all of
// fail2ban, down over a change that is reported as failed.
func (s *Service) undoJournal(ctx context.Context, path, previous string, again []string, why string) error {
	if err := restoreOverride(path, previous); err != nil {
		return fmt.Errorf("%s, and the previous %s could not be put back: %w", why, path, err)
	}
	if out, err := run(ctx, again[0], again[1:]...); err != nil {
		return fmt.Errorf("%s; %s was put back as it was, and running %s again on it failed too: %s",
			why, path, strings.Join(again, " "), headLine(clientError(out, err)))
	}
	return fmt.Errorf("%s; %s was put back as it was and %s ran again on it", why, path, strings.Join(again, " "))
}

func sortedParams(params map[string]int) []string {
	keys := make([]string, 0, len(params))
	for k := range params {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

// mergeJailOverrides rewrites one jail's section, leaving every other section
// exactly as it was.
//
// It is a merge rather than a rewrite because this file holds every jail the
// operator has tuned, and regenerating it from the one jail being edited would
// silently drop the rest. Unknown keys inside a section this dashboard owns
// are kept too: somebody may have added a line by hand, and eating it would be
// the same mistake in miniature.
func mergeJailOverrides(existing, jail string, params map[string]string) string {
	header := "[" + jail + "]"
	var out []string
	wrote := false
	inSection := false
	written := map[string]bool{}

	flushSection := func() {
		for _, param := range sortedStringParams(params) {
			if !written[param] {
				out = append(out, param+" = "+params[param])
				written[param] = true
			}
		}
	}

	sc := bufio.NewScanner(strings.NewReader(existing))
	for sc.Scan() {
		line := sc.Text()
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "[") && strings.HasSuffix(trimmed, "]") {
			if inSection {
				flushSection()
				inSection = false
			}
			if trimmed == header {
				inSection, wrote = true, true
			}
			out = append(out, line)
			continue
		}
		if inSection {
			key, _, ok := strings.Cut(trimmed, "=")
			key = strings.ToLower(strings.TrimSpace(key))
			if ok {
				if value, managed := params[key]; managed {
					out = append(out, key+" = "+value)
					written[key] = true
					continue
				}
			}
		}
		out = append(out, line)
	}
	if inSection {
		flushSection()
	}
	if !wrote {
		if len(out) > 0 && strings.TrimSpace(out[len(out)-1]) != "" {
			out = append(out, "")
		}
		out = append(out, header)
		for _, param := range sortedStringParams(params) {
			out = append(out, param+" = "+params[param])
		}
	}

	body := strings.Join(out, "\n")
	if !strings.Contains(body, "# Written by Just Dashboard") {
		body = "# Written by Just Dashboard.\n" +
			"# fail2ban reads jail.d/*.local last, so these override whatever the\n" +
			"# distribution's own jail.conf and jail.d/*.conf set.\n" + body
	}
	return strings.TrimRight(body, "\n") + "\n"
}

func sortedStringParams(params map[string]string) []string {
	keys := make([]string, 0, len(params))
	for k := range params {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

func writeJailOverride(path, content string) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".jd-jail-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err := tmp.WriteString(content); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Chmod(tmp.Name(), 0o644); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}
