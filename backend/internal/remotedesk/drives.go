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
	if err != nil {
		return nil, err
	}
	return driveIDs(out), nil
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
	var stdout, stderr bytes.Buffer
	_, copyErr := stdcopy.StdCopy(&stdout, &stderr, io.LimitReader(att.Reader, limit))
	att.Close()
	if copyErr != nil {
		return nil, copyErr
	}
	result, err := d.cli.ContainerExecInspect(ctx, created.ID)
	if err != nil {
		return nil, err
	}
	if result.Running {
		return nil, fmt.Errorf("%s printed more than %d bytes", argv[0], limit)
	}
	if result.ExitCode != 0 {
		msg := strings.TrimSpace(stderr.String())
		if len(msg) > 200 {
			msg = msg[:200]
		}
		return nil, fmt.Errorf("%s exited %d: %s", argv[0], result.ExitCode, msg)
	}
	return stdout.Bytes(), nil
}
