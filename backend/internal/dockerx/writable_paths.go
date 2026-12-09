package dockerx

import (
	"context"
	"fmt"
	"path"
	"sort"
	"strconv"
	"strings"
	"time"
)

// maxMeasuredPaths bounds one measurement of written paths: the Storage tab's
// "Not kept" place lists at most 200, and one `du` over a few hundred paths is
// still one exec.
const maxMeasuredPaths = 200

// maxMeasuredPathBytes bounds the paths of one measurement together, so that
// du's answer, a line of a size and a path for each, fits the output kept
// (measuredOutputLimit). The page asks in groups of under 4 KB.
const maxMeasuredPathBytes = 32 << 10

// measuredOutputLimit is how much of du's standard output is read.
const measuredOutputLimit = 64 << 10

// MeasureWrittenPaths sizes the paths a container wrote where nothing keeps
// them — the rows of the Storage tab's "Not kept" place — rather than the
// fixed roots AnalyzeWritableLayer walks. Those roots (/var/lib, /home, …)
// almost never are the paths `docker diff` names (/var/lib/app,
// /home/node/.cache), so a measurement of the roots left every row without a
// figure.
//
// The paths come from the request, and the measurement runs a command inside
// the container, so only paths `docker diff` lists as written are measured:
// whatever a caller asks for, nothing the container did not write itself is
// walked, and nothing a mount keeps (a volume's or a host folder's contents,
// however large, are not what Not kept is about). They are passed as
// arguments, never through a shell, and each one is absolute, so none can be
// read as an option.
func (c *Client) MeasureWrittenPaths(ctx context.Context, id string, asked []string) (*WritableLayerReport, error) {
	detail, err := c.Inspect(ctx, id)
	if err != nil {
		return nil, err
	}
	out := &WritableLayerReport{
		ContainerID: detail.ID,
		Name:        detail.Name,
		MeasuredAt:  time.Now().UTC(),
		State:       "unavailable",
		Entries:     []WritableEntry{},
		Unbacked:    []WritableEntry{},
	}
	if du := c.diskUsage(ctx); du != nil {
		for _, ct := range du.Containers {
			if ct.ID == detail.ID {
				out.Total = ct.SizeRw
			}
		}
	}
	if detail.State != "running" {
		out.Reason = "Sizes are measured by running `du` inside the container, which needs it to be running. Docker reports the total for a stopped container but not which path holds it."
		return out, nil
	}
	changes, err := c.Changes(ctx, detail.ID)
	if err != nil {
		out.State = "failed"
		out.Reason = "Docker would not say what the container has written: " + err.Error()
		return out, nil
	}
	mounts := detail.keepingMounts()
	wanted := writtenPaths(asked, unmountedChanges(changes, mounts), mounts)
	out.Method = "`du -x -s -k` run inside the container"
	if len(wanted) == 0 {
		out.State = "measured"
		return out, nil
	}

	scan, cancel := context.WithTimeout(ctx, writableScanTimeout)
	defer cancel()
	sizes, err := c.measureWritten(scan, detail.ID, wanted)
	if len(sizes) == 0 {
		out.State = "failed"
		if err != nil {
			out.Reason = "`du` could not be run inside this container: " + err.Error() +
				". Minimal images often ship no shell utilities, in which case nothing can be measured from inside."
		} else {
			out.Reason = "`du` produced nothing readable inside this container"
		}
		return out, nil
	}
	out.State = "measured"
	for _, p := range wanted {
		size, ok := sizes[p]
		if !ok {
			continue
		}
		// No mount covers a measured path (writtenPaths), so all of it is
		// in the writable layer.
		entry := WritableEntry{Path: p, Size: size, Kind: classifyPath(p)}
		entry.Persistent = entry.Kind == "data"
		out.Entries = append(out.Entries, entry)
		out.Accounted += size
	}
	sort.Slice(out.Entries, func(i, j int) bool { return out.Entries[i].Size > out.Entries[j].Size })
	return out, nil
}

// WrittenChanges is docker diff without what a mount keeps, which is what
// the Storage tab's Not kept lists and Measure measures. docker diff lists
// every mount point as added — a volume's, a host folder's and a --tmpfs
// one's alike — and the folders made to hold one as added or changed; none of
// it is data the container wrote, and what is under a mount point is the
// mount's.
func (c *Client) WrittenChanges(ctx context.Context, id string) ([]FileChange, error) {
	detail, err := c.Inspect(ctx, id)
	if err != nil {
		return nil, err
	}
	changes, err := c.Changes(ctx, detail.ID)
	if err != nil {
		return nil, err
	}
	return unmountedChanges(changes, detail.keepingMounts()), nil
}

// unmountedChanges leaves out of changes every path a mount covers, and a
// folder listed only because a covered path is inside it: one that holds a
// mount point and nothing else written, changed or deleted, however deep.
// A folder with something of its own inside stays, for the reader that folds
// a folder into what is under it.
func unmountedChanges(changes []FileChange, mounts []MountPoint) []FileChange {
	if len(mounts) == 0 {
		return changes
	}
	covered := make([]bool, len(changes))
	holdsCovered := map[string]bool{}
	for i, change := range changes {
		if covered[i] = coveringMount(mounts, change.Path) != ""; covered[i] {
			for dir := path.Dir(change.Path); dir != "/" && dir != "."; dir = path.Dir(dir) {
				holdsCovered[dir] = true
			}
		}
	}
	// What the container did itself: neither a mount's nor a folder made to
	// hold one. Every folder above one of those stays.
	holdsOwn := map[string]bool{}
	for i, change := range changes {
		if covered[i] || holdsCovered[change.Path] {
			continue
		}
		for dir := path.Dir(change.Path); dir != "/" && dir != "."; dir = path.Dir(dir) {
			holdsOwn[dir] = true
		}
	}
	out := make([]FileChange, 0, len(changes))
	for i, change := range changes {
		if covered[i] || (holdsCovered[change.Path] && !holdsOwn[change.Path]) {
			continue
		}
		out = append(out, change)
	}
	return out
}

// measureWritten runs `du` over paths inside the container and reads back
// the size of each of them. Only its standard output is read: du complains of
// a path that went away since docker diff was read on standard error, which
// it writes at once while its own lines wait in a buffer, so the two streams
// read together could put a complaint inside a half-written line and leave
// the rest of it looking like another size. Only complete lines naming a path
// that was asked for are read, since an output cut at its bound or its
// deadline can end in the middle of one. A non-zero exit is expected when a
// path went away: du still prints a line for every path that is there.
func (c *Client) measureWritten(ctx context.Context, id string, paths []string) (map[string]int64, error) {
	stdout := &boundedCheckOutput{limit: measuredOutputLimit}
	code, err := c.ExecPipe(ctx, id, "", append([]string{"du", "-x", "-s", "-k"}, paths...), nil, ExecStreams{Stdout: stdout})
	sizes := duSizesOf(stdout.String(), paths)
	// 126 and 127 are the runtime's "cannot run" and "not found".
	if err == nil && len(sizes) == 0 && (code == 126 || code == 127) {
		err = fmt.Errorf("it exited with code %d", code)
	}
	return sizes, err
}

// duSizesOf reads `du -k` output for the paths asked: a line is a size in
// kilobytes, a tab (a space in some builds) and the path exactly as it was
// given. Anything else, and an unfinished last line, is left out.
func duSizesOf(out string, asked []string) map[string]int64 {
	wanted := make(map[string]bool, len(asked))
	for _, p := range asked {
		wanted[p] = true
	}
	sizes := map[string]int64{}
	end := strings.LastIndexByte(out, '\n')
	if end < 0 {
		return sizes
	}
	for _, line := range strings.Split(out[:end], "\n") {
		field, p, found := strings.Cut(line, "\t")
		if !found {
			field, p, found = strings.Cut(line, " ")
		}
		if !found || !wanted[p] {
			continue
		}
		kb, err := strconv.ParseInt(field, 10, 64)
		if err != nil || kb < 0 {
			continue
		}
		sizes[p] = kb * 1024
	}
	return sizes
}

// writtenPaths keeps the asked-for paths that docker diff lists as added or
// modified and that no mount covers: absolute, cleaned, each once, in the
// order asked, and no more than maxMeasuredPaths or maxMeasuredPathBytes. A
// deleted path is not there to measure, a mounted one is kept by its mount,
// and a path with a line break or a tab could not be read back from du's
// output. A path inside another one asked for is left to that one: du counts
// what it has walked once, so the inner one would read as nothing or the outer
// one as less, and the sizes added up would count it twice where it did not.
func writtenPaths(asked []string, changes []FileChange, mounts []MountPoint) []string {
	written := make(map[string]bool, len(changes))
	for _, change := range changes {
		if change.Kind != "deleted" {
			written[change.Path] = true
		}
	}
	chosen := map[string]bool{}
	candidates := []string{}
	for _, raw := range asked {
		p := askedPath(raw, written)
		if p == "" || chosen[p] || coveringMount(mounts, p) != "" {
			continue
		}
		chosen[p] = true
		candidates = append(candidates, p)
	}
	out := []string{}
	bytes := 0
	for _, p := range candidates {
		if insideAnother(p, chosen) {
			continue
		}
		if bytes += len(p); bytes > maxMeasuredPathBytes {
			break
		}
		out = append(out, p)
		if len(out) == maxMeasuredPaths {
			break
		}
	}
	return out
}

// askedPath is the written path an asked-for one names, cleaned: as it was
// given, or else without spaces around it. "" when it names none.
func askedPath(raw string, written map[string]bool) string {
	for _, candidate := range []string{raw, strings.TrimSpace(raw)} {
		if !strings.HasPrefix(candidate, "/") || strings.ContainsAny(candidate, "\n\r\t\x00") {
			continue
		}
		if p := path.Clean(candidate); p != "/" && written[p] {
			return p
		}
	}
	return ""
}

// insideAnother says whether a folder above p is one of the chosen paths.
func insideAnother(p string, chosen map[string]bool) bool {
	for dir := path.Dir(p); dir != "/"; dir = path.Dir(dir) {
		if chosen[dir] {
			return true
		}
	}
	return false
}
