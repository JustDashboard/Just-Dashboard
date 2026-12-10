package api

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"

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

// stackOtherFiles reads the files a stack is started with after its first,
// each as stackComposeFile reads the first, in compose's order. One that
// cannot be read is named in unread rather than failing the rest. No more
// than dockerx.MaxOtherComposeFiles are read, nor more than
// dockerx.MaxOtherComposeBytes in all: any reader's preview reads them, and
// every deploy keeps them. The first that would pass the total, and every
// file after it, is named unread without being read, and the files past the
// count are named as how many.
func (s *Server) stackOtherFiles(stack *dockerx.ComposeStack) (others []dockerx.ComposeFileText, unread []string) {
	others, unread = []dockerx.ComposeFileText{}, []string{}
	paths := dockerx.OtherComposeFiles(stack)
	if past := len(paths) - dockerx.MaxOtherComposeFiles; past > 0 {
		defer func() { unread = append(unread, fmt.Sprintf("%d more files", past)) }()
		paths = paths[:dockerx.MaxOtherComposeFiles]
	}
	total, full := 0, false
	for _, path := range paths {
		if full {
			unread = append(unread, path)
			continue
		}
		file, err := s.modules.files.Read(path)
		if err == nil && !file.Binary && total+len(file.Content) > dockerx.MaxOtherComposeBytes {
			full = true
		}
		if err != nil || file.Binary || full {
			unread = append(unread, path)
			continue
		}
		total += len(file.Content)
		others = append(others, dockerx.ComposeFileText{Path: path, Content: file.Content})
	}
	return others, unread
}

// readableRecordFiles is a record's other files less any this dashboard
// would not read for the same reader now, as withheldRecordFile is for its
// folder. Nil stays nil: a record from before they were kept.
func (s *Server) readableRecordFiles(files []dockerx.ComposeFileText) []dockerx.ComposeFileText {
	if files == nil {
		return nil
	}
	out := []dockerx.ComposeFileText{}
	for _, file := range files {
		if _, err := s.modules.files.Resolve(file.Path); err == nil {
			out = append(out, file)
		}
	}
	return out
}

// stackEnvHash is the project's env by HashConfig, and the profiles it turns
// on, for the preview and the record of a deploy. Its values never leave here.
// It is the env compose reads: the stack's recorded --env-file files in order
// when it was started with some, which compose reads instead of the folder's
// .env, else that .env. One file is hashed as it is, so a stack's hash is the
// one its earlier records carry.
func stackEnvHash(stack *dockerx.ComposeStack) (hash string, profiles []string) {
	if stack.WorkingDir == "" {
		return "", nil
	}
	files := dockerx.StackProject(stack).EnvFiles
	if len(files) == 0 {
		files = []string{".env"}
	}
	texts := []string{}
	for _, file := range files {
		if !filepath.IsAbs(file) {
			file = filepath.Join(stack.WorkingDir, file)
		}
		if env, err := dockerx.ReadComposeFile(file); err == nil {
			texts = append(texts, env)
		}
	}
	if len(texts) == 0 {
		return "", nil
	}
	env := strings.Join(texts, "\n")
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
