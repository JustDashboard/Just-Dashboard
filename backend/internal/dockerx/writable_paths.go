package dockerx

import (
	"context"
	"path"
	"sort"
	"strings"
	"time"
)

// maxMeasuredPaths bounds one measurement of written paths: the Storage tab's
// "Not kept" place lists at most 200, and one `du` over a few hundred paths is
// still one exec.
const maxMeasuredPaths = 200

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
// walked. They are passed as arguments, never through a shell, and each one is
// absolute, so none can be read as an option.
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
	wanted := writtenPaths(asked, changes)
	out.Method = "`du -x -s -k` run inside the container"
	if len(wanted) == 0 {
		out.State = "measured"
		return out, nil
	}

	scan, cancel := context.WithTimeout(ctx, writableScanTimeout)
	defer cancel()
	// A non-zero exit is expected when a path went away since docker diff was
	// read: `du` still prints a line for every path that is there.
	_, raw, err := c.ExecCheck(scan, detail.ID, append([]string{"du", "-x", "-s", "-k"}, wanted...), writableScanTimeout)
	sizes := parseDu(string(raw))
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
		entry := WritableEntry{Path: p, Size: size, Kind: classifyPath(p)}
		entry.Persistent = entry.Kind == "data"
		entry.Mounted = coveringMount(detail.Mounts, p)
		out.Entries = append(out.Entries, entry)
		if entry.Mounted == "" {
			out.Accounted += size
		}
	}
	sort.Slice(out.Entries, func(i, j int) bool { return out.Entries[i].Size > out.Entries[j].Size })
	return out, nil
}

// writtenPaths keeps the asked-for paths that docker diff lists as added or
// modified: absolute, cleaned, each once, in the order asked, and no more than
// maxMeasuredPaths. A deleted path is not there to measure, and a path with a
// line break or a tab could not be read back from du's output.
func writtenPaths(asked []string, changes []FileChange) []string {
	written := make(map[string]bool, len(changes))
	for _, change := range changes {
		if change.Kind != "deleted" {
			written[change.Path] = true
		}
	}
	seen := map[string]bool{}
	out := []string{}
	for _, raw := range asked {
		raw = strings.TrimSpace(raw)
		if !strings.HasPrefix(raw, "/") || strings.ContainsAny(raw, "\n\r\t\x00") {
			continue
		}
		p := path.Clean(raw)
		if p == "/" || seen[p] || !written[p] {
			continue
		}
		seen[p] = true
		out = append(out, p)
		if len(out) == maxMeasuredPaths {
			break
		}
	}
	return out
}
