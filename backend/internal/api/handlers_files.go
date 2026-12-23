package api

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"math"
	"mime"
	"net/http"
	"path/filepath"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/contentguard"
	"github.com/Wayy01/Just-Dashboard/backend/internal/files"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	"github.com/go-chi/chi/v5"
)

// maxUploadBytes bounds one request of the one-request upload, which the page
// uses for small files and the image editor for its saves. The page sends a
// larger file in pieces (POST /files/pieces, handlers_files_transfer.go), with
// no limit but the disk's; the bound here stays where it has always been, so
// a script that posts a gigabyte in one request keeps working.
const maxUploadBytes = 2 << 30

func (s *Server) mountFileRoutes(r chi.Router) {
	r.Route("/files", func(r chi.Router) {
		r.Method(http.MethodGet, "/list", s.handle(s.handleFileList))
		r.Method(http.MethodGet, "/stat", s.handle(s.handleFileStat))
		r.Method(http.MethodGet, "/read", s.handle(s.handleFileRead))
		r.Method(http.MethodGet, "/download", s.handle(s.handleFileDownload))
		r.Method(http.MethodGet, "/raw", s.handle(s.handleFileRaw))
		r.Method(http.MethodGet, "/search", s.handle(s.handleFileSearch))
		r.Method(http.MethodGet, "/find", s.handle(s.handleFileFind))
		r.Method(http.MethodGet, "/preview", s.handle(s.handleFilePreview))
		r.Method(http.MethodGet, "/places", s.handle(s.handleFilePlaces))
		r.Method(http.MethodGet, "/complete", s.handle(s.handleFileComplete))
		r.Method(http.MethodGet, "/usage", s.handle(s.handleFileUsage))
		r.Method(http.MethodGet, "/checksum", s.handle(s.handleFileChecksum))
		r.Method(http.MethodGet, "/archive", s.handle(s.handleFileArchive))
		s.mountFilesVersionsRoutes(r)
		s.mountFilesContextRoutes(r)
		s.mountFilesViewingRoutes(r)
		s.mountFilesTransferRoutes(r)

		r.Group(func(r chi.Router) {
			r.Use(httpx.RequireCapability(auth.CapFileWrite))
			r.Method(http.MethodPut, "/write", s.handle(s.handleFileWrite))
			r.Method(http.MethodPost, "/upload", s.handle(s.handleFileUpload))
			r.Method(http.MethodPost, "/mkdir", s.handle(s.handleFileMkdir))
			r.Method(http.MethodPost, "/touch", s.handle(s.handleFileTouch))
			r.Method(http.MethodPost, "/move", s.handle(s.handleFileMove))
			r.Method(http.MethodPost, "/copy", s.handle(s.handleFileCopy))
			r.Method(http.MethodPost, "/symlink", s.handle(s.handleFileSymlink))
			r.Method(http.MethodPost, "/extract", s.handle(s.handleFileExtract))
			r.Method(http.MethodPut, "/bookmarks", s.handle(s.handleFileBookmarks))
			r.Method(http.MethodPut, "/colours", s.handle(s.handleFileColour))
			r.Method(http.MethodPut, "/colours/default", s.handle(s.handleFileDefaultColour))
		})
		r.Group(func(r chi.Router) {
			r.Use(httpx.RequireCapability(auth.CapSystemAdmin))
			r.Method(http.MethodPost, "/chmod", s.handle(s.handleFileChmod))
			r.Method(http.MethodPost, "/chown", s.handle(s.handleFileChown))
		})
		s.destructive(r, func(r chi.Router) {
			r.Method(http.MethodDelete, "/delete", s.handle(s.handleFileDelete))
		})
		s.mountFilesTrashRoutes(r)
	})
}

func mapFileError(err error) error {
	switch {
	case errors.Is(err, contentguard.ErrConflict):
		return httpx.Err(http.StatusConflict, "content_conflict", err.Error())
	case errors.Is(err, files.ErrOutsideRoot):
		return httpx.Err(http.StatusForbidden, "outside_root", err.Error())
	case errors.Is(err, files.ErrTooLarge):
		return httpx.Err(http.StatusRequestEntityTooLarge, "too_large", err.Error())
	case errors.Is(err, files.ErrArchiveTooLarge), errors.Is(err, files.ErrArchiveTooManyEntries),
		errors.Is(err, files.ErrArchiveNoSpace):
		return httpx.Err(http.StatusRequestEntityTooLarge, "archive_limit", err.Error())
	case errors.Is(err, files.ErrIsDir), errors.Is(err, files.ErrNotDir),
		errors.Is(err, files.ErrNotRegular):
		return httpx.Err(http.StatusBadRequest, "wrong_type", err.Error())
	case errors.Is(err, fs.ErrNotExist):
		return httpx.ErrNotFound
	case errors.Is(err, fs.ErrPermission):
		return httpx.Err(http.StatusForbidden, "permission_denied", err.Error())
	case errors.Is(err, fs.ErrExist):
		return httpx.Err(http.StatusConflict, "already_exists", err.Error())
	default:
		return httpx.Refused(err)
	}
}

func (s *Server) handleFileList(w http.ResponseWriter, r *http.Request) error {
	hidden, err := httpx.QueryBool(r, "hidden")
	if err != nil {
		return err
	}
	listing, err := s.modules.hostFiles.List(r.URL.Query().Get("path"), hidden)
	if err != nil {
		return mapFileError(err)
	}
	httpx.JSON(w, http.StatusOK, listing)
	return nil
}

func (s *Server) handleFileStat(w http.ResponseWriter, r *http.Request) error {
	entry, err := s.modules.hostFiles.Stat(r.URL.Query().Get("path"))
	if err != nil {
		return mapFileError(err)
	}
	httpx.JSON(w, http.StatusOK, entry)
	return nil
}

func (s *Server) handleFileRead(w http.ResponseWriter, r *http.Request) error {
	content, err := s.modules.hostFiles.Read(r.URL.Query().Get("path"))
	if err != nil {
		return mapFileError(err)
	}
	httpx.JSON(w, http.StatusOK, content)
	return nil
}

// handleFileDownload streams a file with http.ServeContent so range requests
// and resumption work — a browser download of a large file that cannot resume
// is a download that fails.
func (s *Server) handleFileDownload(w http.ResponseWriter, r *http.Request) error {
	path := r.URL.Query().Get("path")
	f, st, err := s.modules.hostFiles.Open(path)
	if err != nil {
		return mapFileError(err)
	}
	defer f.Close()
	if st.IsDir() {
		return httpx.BadRequest("use /api/files/archive to download a directory")
	}
	name := filepath.Base(st.Name())
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": name}))
	http.ServeContent(w, r, name, st.ModTime(), f)
	return nil
}

func (s *Server) handleFileArchive(w http.ResponseWriter, r *http.Request) error {
	q := r.URL.Query()
	base := q.Get("base")
	paths := q["path"]
	if len(paths) == 0 {
		return httpx.BadRequest("at least one path query parameter is required")
	}
	format := files.FormatTarGz
	ext := ".tar.gz"
	if q.Get("format") == "zip" {
		format, ext = files.FormatZip, ".zip"
	}
	// Resolved before any header goes out: a refusal has to arrive as a JSON
	// error, not as a 200 whose attachment is an empty archive.
	baseDir, members, err := s.modules.hostFiles.ResolveArchive(base, paths)
	if err != nil {
		return mapFileError(err)
	}
	name := "archive"
	if len(paths) == 1 {
		name = filepath.Base(paths[0])
	} else if base != "" {
		name = filepath.Base(baseDir)
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition",
		mime.FormatMediaType("attachment", map[string]string{"filename": name + ext}))
	if err := s.modules.hostFiles.Compress(w, baseDir, members, format); err != nil {
		// The archive body has already begun; log rather than attempt a
		// status code that can no longer be sent.
		s.Log.Error("archive stream failed", "err", err, "paths", paths)
	}
	return nil
}

type writeFileRequest struct {
	Path             string  `json:"path"`
	Content          string  `json:"content"`
	ExpectedRevision *string `json:"expectedRevision,omitempty"`
}

func (s *Server) handleFileWrite(w http.ResponseWriter, r *http.Request) error {
	var req writeFileRequest
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	// A save writes a new file and renames it over the name, which gives the
	// file another identity: the answer names the one it replaced and the one
	// it left, so the Files page can carry a pending undo from the first to
	// the second (an absent file has none to replace).
	previous, _ := s.modules.hostFiles.Identity(req.Path)
	if err := s.writeFileKept(r, req.Path, req.Content, req.ExpectedRevision); err != nil {
		return mapFileError(err)
	}
	httpx.SetAudit(r, "file.write", req.Path, map[string]any{"bytes": len(req.Content)})
	entry, err := s.modules.hostFiles.Stat(req.Path)
	if err != nil {
		return mapFileError(err)
	}
	identity, err := s.modules.hostFiles.Identity(req.Path)
	if err != nil {
		s.Log.Warn("a saved file's identity could not be read", "path", req.Path, "err", err)
	}
	httpx.JSON(w, http.StatusOK, struct {
		*files.Entry
		Revision         string `json:"revision"`
		Identity         string `json:"identity,omitempty"`
		PreviousIdentity string `json:"previousIdentity,omitempty"`
	}{entry, contentguard.Revision(req.Content), identity, previous})
	return nil
}

func (s *Server) handleFileUpload(w http.ResponseWriter, r *http.Request) error {
	dir := r.URL.Query().Get("path")
	if dir == "" {
		return httpx.BadRequest("path query parameter is required")
	}
	// Whether an upload may replace what is there is not a flag to guess at.
	overwrite, err := httpx.QueryBool(r, "overwrite")
	if err != nil {
		return err
	}
	var expected *string
	if r.URL.Query().Has("expectedRevision") {
		revision := r.URL.Query().Get("expectedRevision")
		if revision != "" {
			digest, err := hex.DecodeString(revision)
			if err != nil || len(digest) != sha256.Size {
				return httpx.BadRequest("expectedRevision must be a SHA-256 revision or empty for a new file")
			}
		}
		expected = &revision
	}

	r.Body = http.MaxBytesReader(w, r.Body, maxUploadBytes)
	reader, err := r.MultipartReader()
	if err != nil {
		return httpx.BadRequest("expected a multipart upload: %v", err)
	}
	written := []string{}
	revisions := map[string]string{}
	for {
		part, err := reader.NextPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			return uploadError(err)
		}
		if part.FormName() != "file" || part.FileName() == "" {
			part.Close()
			continue
		}
		// Only the base name is honoured: a browser (or a crafted client) can
		// put a path in the filename field, and joining it blindly would let
		// an upload land anywhere.
		name := filepath.Base(part.FileName())
		if name == "." || name == string(filepath.Separator) {
			part.Close()
			continue
		}
		hash := sha256.New()
		_, err = s.uploadFileKept(r, filepath.Join(dir, name), io.TeeReader(part, hash), overwrite, expected, hash)
		part.Close()
		if err != nil {
			return uploadError(err)
		}
		written = append(written, name)
		revisions[name] = hex.EncodeToString(hash.Sum(nil))
	}
	if len(written) == 0 {
		return httpx.BadRequest("no file part found in the upload")
	}
	httpx.SetAudit(r, "file.upload", dir, map[string]any{"files": written})
	httpx.JSON(w, http.StatusCreated, map[string]any{"uploaded": written, "path": dir, "revisions": revisions})
	return nil
}

// uploadError tells a transfer that hit the request size limit apart from one
// the filesystem refused: the first is 413 with the limit named, so the page
// can say "too big" rather than "bad request", and the second is whatever the
// file operation would have said on its own.
func uploadError(err error) error {
	var tooBig *http.MaxBytesError
	if errors.As(err, &tooBig) {
		return httpx.Err(http.StatusRequestEntityTooLarge, "too_large",
			fmt.Sprintf("the upload exceeds the %s limit for one request; a larger file is sent in pieces", files.HumanBytes(maxUploadBytes)))
	}
	if mapped, ok := mapFileError(err).(*httpx.APIError); ok && mapped.Status != http.StatusBadRequest {
		return mapped
	}
	return httpx.BadRequest("upload failed: %v", err)
}

type pathRequest struct {
	Path      string `json:"path"`
	Mode      string `json:"mode,omitempty"`
	Recursive bool   `json:"recursive,omitempty"`
}

func (s *Server) handleFileMkdir(w http.ResponseWriter, r *http.Request) error {
	var req pathRequest
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	if req.Path == "" {
		return httpx.BadRequest("path is required")
	}
	if err := s.modules.hostFiles.Mkdir(req.Path, 0); err != nil {
		return mapFileError(err)
	}
	httpx.SetAudit(r, "file.mkdir", req.Path, nil)
	httpx.NoContent(w)
	return nil
}

func (s *Server) handleFileTouch(w http.ResponseWriter, r *http.Request) error {
	var req pathRequest
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	if req.Path == "" {
		return httpx.BadRequest("path is required")
	}
	if err := s.modules.hostFiles.Touch(req.Path); err != nil {
		return mapFileError(err)
	}
	httpx.SetAudit(r, "file.create", req.Path, nil)
	httpx.NoContent(w)
	return nil
}

type moveRequest struct {
	From string `json:"from"`
	To   string `json:"to"`
	// Overwrite replaces whatever already sits at the destination. Without it
	// an occupied destination is a 409, which is what lets the page ask
	// "replace, keep both or skip" instead of finding out afterwards.
	Overwrite bool `json:"overwrite,omitempty"`
	// Expect, when given, is the identity From must still have (what a move
	// or a copy answered, kept by the page's undo): an entry that has taken
	// the name since is refused with 409 entry_changed rather than moved.
	Expect string `json:"expect,omitempty"`
}

// An empty side of a move or copy resolves to the first configured root —
// which is to say, "move this to /". Nobody asks for that by leaving a field
// blank.
func (req moveRequest) validate() error {
	if req.From == "" || req.To == "" {
		return httpx.BadRequest("from and to are both required")
	}
	return nil
}

func (s *Server) handleFileMove(w http.ResponseWriter, r *http.Request) error {
	var req moveRequest
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	if err := req.validate(); err != nil {
		return err
	}
	src, dst, err := s.modules.hostFiles.MoveEnds(req.From, req.To)
	if err != nil {
		return mapFileError(err)
	}
	if err := s.expectEntry(src, req.Expect); err != nil {
		return err
	}
	replaced, err := s.trashReplaced(r, src, dst, req.Overwrite, false)
	if err != nil {
		return err
	}
	if err := s.modules.hostFiles.Move(req.From, req.To, req.Overwrite); err != nil {
		s.settleReplaced(replaced, true)
		return mapFileError(err)
	}
	s.moveFileColours(r.Context(), src, dst)
	s.holdReplacedVersions(r.Context(), dst, replaced)
	s.moveFileVersions(r.Context(), src, dst)
	httpx.SetAudit(r, "file.move", req.From, map[string]any{"to": req.To, "overwrite": req.Overwrite})
	s.respondMoved(w, dst, replaced)
	return nil
}

func (s *Server) handleFileCopy(w http.ResponseWriter, r *http.Request) error {
	var req moveRequest
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	if err := req.validate(); err != nil {
		return err
	}
	src, dst, err := s.modules.hostFiles.CopyEnds(req.From, req.To)
	if err != nil {
		return mapFileError(err)
	}
	replaced, err := s.trashReplaced(r, src, dst, req.Overwrite, true)
	if err != nil {
		return err
	}
	if err := s.modules.hostFiles.Copy(req.From, req.To, req.Overwrite); err != nil {
		s.settleReplaced(replaced, true)
		return mapFileError(err)
	}
	s.holdReplacedVersions(r.Context(), dst, replaced)
	httpx.SetAudit(r, "file.copy", req.From, map[string]any{"to": req.To, "overwrite": req.Overwrite})
	s.respondMoved(w, dst, replaced)
	return nil
}

type symlinkRequest struct {
	Target string `json:"target"`
	Link   string `json:"link"`
}

func (s *Server) handleFileSymlink(w http.ResponseWriter, r *http.Request) error {
	var req symlinkRequest
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	if req.Target == "" || req.Link == "" {
		return httpx.BadRequest("target and link are both required")
	}
	if err := s.modules.hostFiles.Symlink(req.Target, req.Link); err != nil {
		return mapFileError(err)
	}
	httpx.SetAudit(r, "file.symlink", req.Link, map[string]any{"target": req.Target})
	httpx.NoContent(w)
	return nil
}

func (s *Server) handleFileChmod(w http.ResponseWriter, r *http.Request) error {
	var req pathRequest
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	if err := s.modules.hostFiles.Chmod(req.Path, req.Mode, req.Recursive); err != nil {
		return mapFileError(err)
	}
	httpx.SetAudit(r, "file.chmod", req.Path, map[string]any{"mode": req.Mode, "recursive": req.Recursive})
	httpx.NoContent(w)
	return nil
}

type chownRequest struct {
	Path      string `json:"path"`
	Owner     string `json:"owner"`
	Group     string `json:"group"`
	Recursive bool   `json:"recursive"`
}

func (s *Server) handleFileChown(w http.ResponseWriter, r *http.Request) error {
	var req chownRequest
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	if err := s.modules.hostFiles.Chown(req.Path, req.Owner, req.Group, req.Recursive); err != nil {
		return mapFileError(err)
	}
	httpx.SetAudit(r, "file.chown", req.Path,
		map[string]any{"owner": req.Owner, "group": req.Group, "recursive": req.Recursive})
	httpx.NoContent(w)
	return nil
}

type extractRequest struct {
	Archive     string `json:"archive"`
	Destination string `json:"destination"`
}

func (s *Server) handleFileExtract(w http.ResponseWriter, r *http.Request) error {
	var req extractRequest
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	ctx, cancel := timeoutCtx(r, 10*time.Minute)
	defer cancel()
	written, err := s.modules.hostFiles.Extract(ctx, req.Archive, req.Destination)
	if err != nil {
		return mapFileError(err)
	}
	httpx.SetAudit(r, "file.extract", req.Archive,
		map[string]any{"destination": req.Destination, "entries": len(written)})
	httpx.JSON(w, http.StatusOK, map[string]any{"extracted": len(written), "destination": req.Destination})
	return nil
}

func (s *Server) handleFileSearch(w http.ResponseWriter, r *http.Request) error {
	params := httpx.Query(r)
	depthParam := params.Int("depth", 12, 0, math.MaxInt)
	limitParam := params.Int("limit", 500, 0, math.MaxInt)
	if err := params.Err(); err != nil {
		return err
	}
	q := r.URL.Query()
	if q.Get("q") == "" {
		return httpx.BadRequest("q query parameter is required")
	}
	flags := httpx.Query(r)
	detailed := flags.Bool("detailed")
	options := files.SearchOptions{
		Root:       defaultStr(q.Get("path"), "/"),
		Query:      q.Get("q"),
		Content:    flags.Bool("content"),
		Regex:      flags.Bool("regex"),
		IgnoreCase: flags.BoolOr("ignoreCase", true),
		MaxDepth:   depthParam,
		Limit:      limitParam,
		SkipHidden: !flags.BoolOr("hidden", true),
		AllLines:   detailed,
	}
	if err := flags.Err(); err != nil {
		return err
	}
	deadline := 60 * time.Second
	if detailed {
		deadline = 3 * time.Second
	}
	ctx, cancel := timeoutCtx(r, deadline)
	defer cancel()
	result, err := s.modules.hostFiles.SearchDetailed(ctx, options)
	if err != nil {
		if errors.Is(err, files.ErrInvalidSearch) {
			return httpx.Refused(err)
		}
		return mapFileError(err)
	}
	if detailed {
		httpx.JSON(w, http.StatusOK, result)
	} else {
		httpx.JSON(w, http.StatusOK, result.Hits)
	}
	return nil
}
