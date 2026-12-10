package api

import (
	"context"
	"errors"
	"net/http"
	"os"
	"path/filepath"

	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/files"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
)

// stackComposeFile reads a stack's compose file for whoever asked, the way
// Files would read it for them.
//
// The path is a container's label, written by whoever made the container, so
// it is no more trusted than a path typed into Files: it is held to
// JD_FILE_ROOTS through files.Read, and only a regular text file up to the
// editor's limit is read. Before, a label naming a file outside narrowed roots
// was served whole to every reader of the stack page, and one naming
// /dev/zero was read without end. The config route, the preview's diff and the
// file a deployment records all read through here, so each shows a reader no
// more of the server's files than Files does.
func (s *Server) stackComposeFile(stack *dockerx.ComposeStack) (*files.FileContent, error) {
	path, err := dockerx.ComposeFileFor(stack)
	if err != nil {
		return nil, httpx.Err(http.StatusNotFound, "no_compose_file",
			"this stack has no compose file on disk that the dashboard can reach")
	}
	file, err := s.modules.files.Read(path)
	switch {
	case err == nil && file.Binary:
		return nil, httpx.Err(http.StatusUnprocessableEntity, "not_text", "this stack's compose file is not text")
	case err == nil:
		return file, nil
	case errors.Is(err, files.ErrOutsideRoot):
		return nil, httpx.Err(http.StatusForbidden, "outside_roots",
			"this stack's compose file is outside the paths this dashboard may read")
	case errors.Is(err, files.ErrTooLarge):
		return nil, httpx.Err(http.StatusUnprocessableEntity, "too_large",
			"this stack's compose file is larger than the editor opens")
	case errors.Is(err, files.ErrNotRegular), errors.Is(err, files.ErrIsDir):
		return nil, httpx.Err(http.StatusUnprocessableEntity, "not_regular",
			"this stack's compose file is not a regular file")
	case errors.Is(err, os.ErrNotExist):
		return nil, httpx.Err(http.StatusNotFound, "no_compose_file",
			"this stack's compose file is not on disk")
	default:
		return nil, httpx.Wrap(http.StatusInternalServerError, "read_failed", err)
	}
}

// stackEnvHash is the project's .env by HashConfig, and the profiles it turns
// on, for the preview and the record of a deploy. Its values never leave here.
func stackEnvHash(stack *dockerx.ComposeStack) (hash string, profiles []string) {
	if stack.WorkingDir == "" {
		return "", nil
	}
	env, err := dockerx.ReadComposeFile(filepath.Join(stack.WorkingDir, ".env"))
	if err != nil {
		return "", nil
	}
	return dockerx.HashConfig(env), dockerx.ActiveProfiles(env)
}

// withheldRecordFile says whether a recorded deployment's file may not be
// shown: one recorded from a folder outside JD_FILE_ROOTS, which this
// dashboard would not read for the same reader now.
func (s *Server) withheldRecordFile(record *dockerx.StackDeployment) bool {
	if record.WorkingDir == "" {
		return false
	}
	_, err := s.modules.files.Resolve(record.WorkingDir)
	return err != nil
}

// previewFacts is what the preview learns beyond the files: Compose's own
// service hashes for an administrator, whose requests may evaluate Compose,
// and the .env's hash and profiles for everyone.
func (s *Server) previewFacts(ctx context.Context, stack *dockerx.ComposeStack, admin bool) dockerx.PreviewFacts {
	facts := dockerx.PreviewFacts{}
	facts.EnvHash, facts.Profiles = stackEnvHash(stack)
	if admin && stack.Managed {
		if hashes, err := s.modules.docker.ServiceHashes(ctx, dockerx.StackProject(stack)); err == nil {
			facts.Hashes = hashes
		}
	}
	return facts
}
