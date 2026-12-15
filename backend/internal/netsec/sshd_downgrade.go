package netsec

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

// Going back to a version that writes only the old drop-in.
//
// 0.9.21 and earlier read and write only 99-just-dashboard.conf. A change
// made since moved those lines into 00-just-dashboard.conf, which sshd reads
// first, so after going back every setting named in both files would keep
// the value written here whatever the older version saves. Before the stack
// goes back, the lines move back into the old file and the new one goes.
//
// The move must not change what sshd does: in 99- a line reads after
// cloud-init's and the distribution's drop-ins, which is exactly why it moved
// out. So the move is refused, with nothing written, when any value sshd
// decides would change, and the person is told which line would decide it
// instead. sshd's own `-t` and `-T` check the files once written, and a file
// that fails either puts both back.

// ErrSSHDowngradeMoves refuses a move back into the old drop-in that would
// change a value sshd uses.
var ErrSSHDowngradeMoves = errors.New("moving the dashboard's SSH settings back for the older version would change what sshd does")

// ErrSSHDowngradeUnchecked refuses a move whose effect sshd cannot be asked
// about before it is made.
var ErrSSHDowngradeUnchecked = errors.New("the SSH settings were not moved back for the older version")

// SSHDowngradePlan moves the dashboard's drop-in back to where 0.9.21 and
// earlier read it.
type SSHDowngradePlan struct {
	// From is the drop-in this version writes, removed by the move; To is
	// the one the older version reads, which receives its lines.
	From, To string
	// Content is To's whole new content.
	Content string

	host         sshHost
	fromOriginal string
	fromMode     os.FileMode
	toOriginal   string
	toExisted    bool
}

// PlanSSHDowngrade works out the move, or returns nil when there is nothing
// to move (this version never wrote its drop-in on this host). Nothing is
// written.
func PlanSSHDowngrade() (*SSHDowngradePlan, error) {
	return planSSHDowngrade(sshdHost)
}

func planSSHDowngrade(h sshHost) (*SSHDowngradePlan, error) {
	dir := filepath.Join(sshConfigDir, "sshd_config.d")
	p := &SSHDowngradePlan{From: filepath.Join(dir, managedDropIn), To: filepath.Join(dir, legacyDropIn), host: h}
	from, ok := h.readFile(p.From)
	if !ok {
		if h.exists(p.From) {
			return nil, fmt.Errorf("%s is there but cannot be read, so it was not moved", p.From)
		}
		return nil, nil
	}
	p.fromOriginal, p.fromMode = from, fileModeOr(h.path(p.From), 0o600)
	p.toOriginal, p.toExisted = h.readFile(p.To)
	if !p.toExisted && h.exists(p.To) {
		return nil, fmt.Errorf("%s is there but cannot be read, so nothing was moved into it", p.To)
	}
	p.Content = downgradeContent(from, p.toOriginal)
	// What sshd read before the move. A move that wrote 99- and stopped
	// before removing 00- (a crash, or a put-back that failed) finishes by
	// removing 00- alone: moving the lines again would leave every one of
	// them, and every Match block, in 99- twice. It is checked against the
	// files as they were before it began, which its 99- still says.
	var was map[string]*string
	if orig, ok := movedFrom(from, p.toOriginal); ok {
		p.Content = p.toOriginal
		was = map[string]*string{p.To: orig}
	}

	main := h.mainConfig()
	before, err := h.readTree(main, was)
	if err != nil {
		return nil, fmt.Errorf("reading %s: %w", main, err)
	}
	after, err := h.readTree(main, map[string]*string{p.From: nil, p.To: &p.Content})
	if err != nil {
		return nil, fmt.Errorf("reading %s: %w", main, err)
	}
	if err := downgradeMoves(before, after); err != nil {
		return nil, err
	}
	return p, nil
}

// downgradeContent is the old drop-in once this version's lines are back in
// it: every unconditional line first (this version's, then whatever the old
// file already held, so the earlier of two values still wins as it does
// now), then the Match blocks in the order sshd reads them now. A Match runs
// to the end of its file, so a global line after one would be swallowed by it.
func downgradeContent(from, to string) string {
	fromGlobal, fromMatches := splitAtMatch(dropHeader(from))
	toGlobal, toMatches := splitAtMatch(dropHeader(to))
	out := joinConfig(movedBackHeader, fromGlobal)
	out = joinConfig(out, toGlobal)
	out = joinConfig(out, fromMatches)
	return joinConfig(out, toMatches)
}

const movedBackHeader = "# Written by Just Dashboard. Moved back from " + managedDropIn + " for an\n" +
	"# older version, which reads and writes only this file.\n"

// dropHeader takes away the lines that say the file is named to sort first,
// which stop being true once it is not, and this move's own, so a second
// move does not say it twice.
func dropHeader(content string) string {
	for _, header := range []string{
		"# Written by Just Dashboard. Named to sort before the other drop-ins,\n" +
			"# because sshd keeps the first value it reads for a keyword: these\n" +
			"# override cloud-init's and the distribution's files and sshd_config.\n",
		movedBackHeader,
	} {
		content = strings.Replace(content, header, "", 1)
	}
	return content
}

// movedFrom says whether to is already what a move of from wrote, and if so
// what to held before it (nil when there was no 99-): the file it wrote, less
// the header and from's lines, rebuilt to exactly the same content.
func movedFrom(from, to string) (*string, bool) {
	if !strings.HasPrefix(to, movedBackHeader) {
		return nil, false
	}
	global, matches := splitAtMatch(dropHeader(from))
	prefix := joinConfig(movedBackHeader, global)
	if !strings.HasPrefix(to, prefix) {
		return nil, false
	}
	orig := strings.Replace(strings.TrimPrefix(to, prefix), matches, "", 1)
	if downgradeContent(from, orig) != to {
		return nil, false
	}
	if orig == "" {
		return nil, true
	}
	return &orig, true
}

// splitAtMatch cuts a file at its first Match line.
func splitAtMatch(content string) (global, matches string) {
	lines := strings.SplitAfter(content, "\n")
	for i, line := range lines {
		if key, _, ok := splitDirective(line); ok && key == "match" {
			return strings.Join(lines[:i], ""), strings.Join(lines[i:], "")
		}
	}
	return content, ""
}

// downgradeMoves names every value sshd would decide differently once the
// lines have moved, and the line that would decide it.
func downgradeMoves(before, after *sshTree) error {
	was, now := decidedValues(before), decidedValues(after)
	var moved []string
	for _, key := range keysOf(was, now) {
		if was[key] == now[key] {
			continue
		}
		if v, ok := after.first(key); ok && !accumulating[key] {
			moved = append(moved, fmt.Sprintf("%s (%s would decide it)", canonicalDirective(key), place(v)))
		} else {
			moved = append(moved, canonicalDirective(key))
		}
	}
	if matchesReordered(before, after) {
		moved = append(moved, "the order of the Match blocks")
	}
	if len(moved) == 0 {
		return nil
	}
	return fmt.Errorf("%w: %s. The older version's file is read after the other drop-ins. Change those lines so they agree with the dashboard's, then go back again. Nothing was changed",
		ErrSSHDowngradeMoves, strings.Join(moved, ", "))
}

// keysOf is every key of either map, sorted.
func keysOf[V any](a, b map[string]V) []string {
	keys := map[string]bool{}
	for k := range a {
		keys[k] = true
	}
	for k := range b {
		keys[k] = true
	}
	return slices.Sorted(maps.Keys(keys))
}

// ApplySSHDowngrade writes the old drop-in, removes the new one, and checks
// with sshd that the files are valid and that it would use the same values as
// before. Any failure puts both files back. sshd is not reloaded: what it
// would use has not changed, which is what the check proves.
func ApplySSHDowngrade(ctx context.Context, p *SSHDowngradePlan) error {
	sshdWriteMu.Lock()
	defer sshdWriteMu.Unlock()
	h := p.host
	if now, ok := h.readFile(p.From); !ok || now != p.fromOriginal {
		return fmt.Errorf("%w (%s changed)", ErrSSHChanged, p.From)
	}
	if now, ok := h.readFile(p.To); ok != p.toExisted || now != p.toOriginal {
		return fmt.Errorf("%w (%s changed)", ErrSSHChanged, p.To)
	}
	bin, before, err := sshdReadingBefore(ctx)
	if err != nil {
		return err
	}

	restore := func(cause error) error {
		err := errors.Join(
			replaceFile(h.path(p.From), p.fromOriginal, p.fromMode),
			restoreSSHFile(h.path(p.To), p.toOriginal, p.toExisted),
		)
		if err != nil {
			return fmt.Errorf("%w; %w: %v", cause, ErrSSHRestore, err)
		}
		return fmt.Errorf("%w. Both files were put back, so nothing was changed", cause)
	}
	// The removed file is kept beside it as .bak, which the drop-in glob
	// (*.conf) never reads, as every write here keeps the previous content.
	_ = swapInFile(h.path(p.From)+".bak", ".jd-sshd-*", []byte(p.fromOriginal), p.fromMode)
	// A new old drop-in takes the mode the new one had, rather than
	// writeSSHFile's default for a file it creates.
	write := func() error { return writeSSHFile(h.path(p.To), p.Content) }
	if !p.toExisted {
		write = func() error { return replaceFile(h.path(p.To), p.Content, p.fromMode) }
	} else if p.Content == p.toOriginal {
		// An interrupted move finishing: 99- already holds it, and writing it
		// again would put it over the .bak of what 99- held before the move.
		write = func() error { return nil }
	}
	if err := write(); err != nil {
		return restore(explainWriteError(p.To, err))
	}
	if err := os.Remove(h.path(p.From)); err != nil && !errors.Is(err, os.ErrNotExist) {
		return restore(explainWriteError(p.From, err))
	}
	valid, output := sshdTest(ctx)
	if !valid && ensurePrivsep(ctx, output) {
		valid, output = sshdTest(ctx)
	}
	if !valid {
		return restore(fmt.Errorf("%w: %s", ErrSSHInvalid, output))
	}
	if before != nil {
		dump, said, ran := sshdDump(ctx, bin)
		if !ran {
			return restore(fmt.Errorf("sshd -T could not read the moved files: %s", said))
		}
		if changed := dumpChanges(before, parseSSHDDump(dump)); len(changed) > 0 {
			return restore(fmt.Errorf("%w: sshd -T reads %s differently", ErrSSHDowngradeMoves, strings.Join(changed, ", ")))
		}
	}
	return nil
}

// CheckSSHDowngrade is what of ApplySSHDowngrade needs sshd to tell and can
// be known before anything is written: that sshd -T reads the files as they
// are, or, with no sshd binary to read them, that sshd -t can run at all,
// which the move ends with. The rollback asks it before it stops the backend,
// so a host where the move would refuse is told so without the dashboard
// going down and up again.
func CheckSSHDowngrade(ctx context.Context, _ *SSHDowngradePlan) error {
	bin, _, err := sshdReadingBefore(ctx)
	if err != nil || bin != "" {
		return err
	}
	if valid, output := sshdTest(ctx); !valid {
		return fmt.Errorf("%w: sshd -t, which checks the moved files, cannot run here (%s), so the move would be put back. Nothing was changed", ErrSSHDowngradeUnchecked, output)
	}
	return nil
}

// sshdReadingBefore is sshd's reading of the files before the move, which the
// one after it must match. One it cannot give is a refusal with nothing
// written: without it the move would rest on this package's own reading of
// the files alone, and an sshd that cannot read its files now would fail the
// check after the move too. A host with no sshd has no reading to keep (nil),
// and sshd -t refuses there.
func sshdReadingBefore(ctx context.Context) (string, map[string][]string, error) {
	bin, haveBin := sshdBinary()
	if !haveBin {
		return "", nil, nil
	}
	dump, said, ran := sshdDump(ctx, bin)
	if !ran && ensurePrivsep(ctx, said) {
		dump, said, ran = sshdDump(ctx, bin)
	}
	if !ran {
		return "", nil, fmt.Errorf("%w: sshd -T could not read the files as they are (%s), so whether the move keeps what sshd uses cannot be checked. Make sshd -T run (sudo sshd -T), then go back again. Nothing was changed", ErrSSHDowngradeUnchecked, said)
	}
	return bin, parseSSHDDump(dump), nil
}

// dumpChanges names the keywords two `sshd -T` readings disagree on.
func dumpChanges(a, b map[string][]string) []string {
	var changed []string
	for _, key := range keysOf(a, b) {
		if !slices.Equal(a[key], b[key]) {
			changed = append(changed, canonicalDirective(key))
		}
	}
	return changed
}
