package remotedesk

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"path"
	"strings"
	"time"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/pkg/stdcopy"
)

// Each computer's sessions share a folder in guacd's home as a drive, named
// by the computer's id (connectParams). guacd makes it on the first session
// and nothing in guacd ever takes it away, so a removed computer's files
// stayed in the engine's volume for as long as the engine did.

// DriveFolders is an engine that keeps those folders: the dashboard's guacd.
// The stream bridge shares no drive and is not one.
type DriveFolders interface {
	// DriveFolders names the computers that have a folder, at most
	// maxDriveFolders of them; a name that is not a computer's id is left out.
	DriveFolders(ctx context.Context) ([]string, error)
	// RemoveDriveFolder takes away one computer's folder, and only one: the
	// path is made from the id, never from text a request carried.
	RemoveDriveFolder(ctx context.Context, id string) error
}

// maxDriveFolders bounds one sweep, and what it reads off the engine.
const maxDriveFolders = 1024

// driveFolderWait is how long one command in the engine may take. Removing a
// folder of large files is the slow one.
const driveFolderWait = 30 * time.Second

// drivePath is the folder a computer's sessions share, in the engine. It is
// built from the computer's id alone and refused for anything that is not
// one, so no other folder in guacd's home, or out of it, is ever named.
func drivePath(id string) (string, error) {
	if !ValidID(id) {
		return "", fmt.Errorf("%q is not a computer's id", id)
	}
	p := path.Join(engineHome, id)
	if path.Dir(p) != engineHome || path.Base(p) != id {
		return "", fmt.Errorf("%q is not a folder in %s", id, engineHome)
	}
	return p, nil
}

// driveIDs reads `find`'s list of the folders in guacd's home back into the
// computers' ids they are named by. It is one pass over at most the bytes
// read, and keeps a name only when it is an id.
func driveIDs(out []byte) []string {
	ids := []string{}
	for line := range strings.SplitSeq(string(out), "\n") {
		line = strings.TrimSpace(line)
		if len(line) != len(engineHome)+1+32 {
			continue
		}
		dir, name := path.Split(line)
		if path.Clean(dir) != engineHome || !ValidID(name) {
			continue
		}
		ids = append(ids, name)
		if len(ids) == maxDriveFolders {
			break
		}
	}
	return ids
}

func (d *dockerEngine) DriveFolders(ctx context.Context) ([]string, error) {
	// 34 bytes a line for an id under /home/guacd; room for what is not.
	out, err := d.execInEngine(ctx, []string{"find", engineHome, "-mindepth", "1", "-maxdepth", "1", "-type", "d"}, maxDriveFolders*64)
	if errors.Is(err, errPrintedTooMuch) {
		// A home with more folders than that is swept a part at a time: the
		// list up to the last whole line is as good as the whole of it.
		out, err = wholeLines(out), nil
	}
	if err != nil {
		return nil, err
	}
	return driveIDs(out), nil
}

// wholeLines is out without a line cut short at its end.
func wholeLines(out []byte) []byte {
	return out[:bytes.LastIndexByte(out, '\n')+1]
}

func (d *dockerEngine) RemoveDriveFolder(ctx context.Context, id string) error {
	p, err := drivePath(id)
	if err != nil {
		return err
	}
	// rm does not follow a link named as its operand, so a folder replaced
	// by a link takes the link alone; and it runs as guacd, in guacd's
	// container, where the volume is all it can reach.
	_, err = d.execInEngine(ctx, []string{"rm", "-rf", "--", p}, 4096)
	return err
}

// execInEngine runs an explicit argv in the dashboard's running guacd, as
// its own user, and returns what it printed, cut at limit bytes. It refuses
// any other container: one the dashboard did not make, or another engine.
func (d *dockerEngine) execInEngine(ctx context.Context, argv []string, limit int64) ([]byte, error) {
	if err := d.ready(); err != nil {
		return nil, err
	}
	if d.spec.mountAt != engineHome {
		return nil, errors.New("only the remote desktop engine keeps drive folders")
	}
	ctx, cancel := context.WithTimeout(ctx, driveFolderWait)
	defer cancel()
	c, err := d.cli.ContainerInspect(ctx, d.spec.name)
	if err != nil {
		return nil, err
	}
	if c.Config == nil || !d.mine(c.Config.Labels) {
		return nil, fmt.Errorf("the container named %s is not the dashboard's; leaving it alone", d.spec.name)
	}
	if c.State == nil || !c.State.Running {
		return nil, ErrEngineNotRunning
	}
	created, err := d.cli.ContainerExecCreate(ctx, c.ID, container.ExecOptions{
		Cmd: append([]string(nil), argv...), AttachStdout: true, AttachStderr: true,
	})
	if err != nil {
		return nil, err
	}
	att, err := d.cli.ContainerExecAttach(ctx, created.ID, container.ExecAttachOptions{})
	if err != nil {
		return nil, err
	}
	stdout, stderr, copyErr := readExec(att.Reader, limit)
	att.Close()
	if errors.Is(copyErr, errPrintedTooMuch) {
		return stdout, copyErr
	}
	if copyErr != nil {
		return nil, copyErr
	}
	result, err := d.cli.ContainerExecInspect(ctx, created.ID)
	if err != nil {
		return nil, err
	}
	if result.Running {
		return stdout, errPrintedTooMuch
	}
	if result.ExitCode != 0 {
		msg := strings.TrimSpace(string(stderr))
		if len(msg) > 200 {
			msg = msg[:200]
		}
		return nil, fmt.Errorf("%s exited %d: %s", argv[0], result.ExitCode, msg)
	}
	return stdout, nil
}

// readExec splits an exec's stream into what it printed and its errors,
// keeping at most limit bytes of the one and 4 KiB of the other. Past the
// limit it stops, with errPrintedTooMuch and what came before it.
func readExec(r io.Reader, limit int64) (stdout, stderr []byte, err error) {
	out := &cappedBuffer{limit: int(limit), refuse: true}
	errs := &cappedBuffer{limit: 4096}
	// The stream also carries a header for each frame, and what went to
	// stderr: room for both, still bounded.
	_, err = stdcopy.StdCopy(out, errs, io.LimitReader(r, 2*limit+64<<10))
	return out.Bytes(), errs.Bytes(), err
}

// errPrintedTooMuch is a command in the engine that printed more than its
// limit; what it printed up to the limit comes with it.
var errPrintedTooMuch = errors.New("the command printed more than it may")

// cappedBuffer keeps at most limit bytes. Past it, one that refuses stops
// the copy with errPrintedTooMuch; one that does not drops the rest.
type cappedBuffer struct {
	bytes.Buffer
	limit  int
	refuse bool
}

func (c *cappedBuffer) Write(p []byte) (int, error) {
	room := c.limit - c.Len()
	if len(p) <= room {
		return c.Buffer.Write(p)
	}
	c.Buffer.Write(p[:max(room, 0)])
	if c.refuse {
		return max(room, 0), errPrintedTooMuch
	}
	return len(p), nil
}
