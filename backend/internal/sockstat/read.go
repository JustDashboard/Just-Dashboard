package sockstat

import (
	"bytes"
	"context"
	"fmt"
	"os/exec"
	"strings"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
)

// cappedOutput keeps at most cap bytes and discards the rest while still
// reporting every write as accepted, so the command is never blocked or
// killed by a full pipe. It deliberately does not embed bytes.Buffer, whose
// promoted ReadFrom would let io.Copy bypass the cap.
type cappedOutput struct {
	buffer    bytes.Buffer
	cap       int
	truncated bool
}

func (w *cappedOutput) Write(p []byte) (int, error) {
	n := len(p)
	remaining := w.cap - w.buffer.Len()
	if n > remaining {
		w.truncated = true
		p = p[:remaining]
	}
	_, _ = w.buffer.Write(p)
	return n, nil
}

func (w *cappedOutput) String() string { return w.buffer.String() }

// ReadCommand runs cmd as its own process group, keeping at most maxOut bytes
// of standard output and 4 KiB of standard error. A capped output is cut back
// to its last whole line and reported as truncated; cancellation of ctx stops
// the whole group.
func ReadCommand(ctx context.Context, cmd *exec.Cmd, maxOut int) (string, bool, error) {
	out, stderr := &cappedOutput{cap: maxOut}, &cappedOutput{cap: 4096}
	cmd.Stdout, cmd.Stderr = out, stderr
	_, err := hostexec.RunGroup(ctx, cmd, 75*time.Millisecond)
	if err != nil {
		return "", out.truncated, fmt.Errorf("native socket inventory failed: %w (%s)", err, clip(stderr.String(), 512))
	}
	data := out.String()
	if out.truncated {
		i := strings.LastIndexByte(data, '\n')
		if i < 0 {
			data = ""
		} else {
			data = data[:i+1]
		}
	}
	return data, out.truncated, nil
}
