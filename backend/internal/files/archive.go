package files

import (
	"archive/tar"
	"archive/zip"
	"compress/gzip"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"syscall"

	"github.com/Wayy01/Just-Dashboard/backend/internal/safepath"
)

type ArchiveFormat string

const (
	FormatTarGz ArchiveFormat = "tar.gz"
	FormatZip   ArchiveFormat = "zip"

	maxExtractBytes     int64 = 8 << 30
	maxExtractEntries         = 100_000
	minExtractFreeBytes int64 = 1 << 30
)

var (
	ErrArchiveTooLarge       = errors.New("archive expands beyond the safe extraction byte limit")
	ErrArchiveTooManyEntries = errors.New("archive contains more than 100000 entries")
	ErrArchiveNoSpace        = errors.New("archive extraction would leave less than 1 GiB free")
)

// ResolveArchive checks what an archive download is asking for before a byte
// of it is streamed: the base directory the entry names are made relative to,
// and the members, each of which has to live under it.
//
// It is separate from Compress because the handler has to know the request is
// sound *before* it commits to a 200 and an attachment header — an error found
// mid-stream can only be logged.
//
// Members go through ResolveEntry rather than Resolve. A selected symlink is
// archived as the link it is; resolving it to its target put the target's
// bytes into the archive under a name computed from wherever the target
// actually lived, which for a link out of the base directory was a name
// beginning "../". An archive this server writes must never carry the path
// traversal its own extractor exists to refuse.
func (s *Service) ResolveArchive(base string, paths []string) (string, []string, error) {
	if s.run != nil {
		return hosted3(s, func(s *Service) (string, []string, error) { return s.ResolveArchive(base, paths) })
	}
	baseDir, err := s.Resolve(base)
	if err != nil {
		return "", nil, err
	}
	members := make([]string, 0, len(paths))
	for _, p := range paths {
		full, err := s.ResolveEntry(p)
		if err != nil {
			return "", nil, err
		}
		rel, err := filepath.Rel(baseDir, full)
		if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
			return "", nil, fmt.Errorf("%s is not inside %s", p, base)
		}
		members = append(members, full)
	}
	return baseDir, members, nil
}

// Compress writes an archive of the resolved members to w. Streaming rather
// than building the archive on disk first means a multi-gigabyte directory
// download costs no temporary space. Callers resolve through ResolveArchive
// first; nothing here checks a path.
func (s *Service) Compress(w io.Writer, baseDir string, members []string, format ArchiveFormat) error {
	if s.run != nil {
		return hosted1(s, func(s *Service) error { return s.Compress(w, baseDir, members, format) })
	}
	switch format {
	case FormatZip:
		return writeZip(w, baseDir, members)
	default:
		return writeTarGz(w, baseDir, members)
	}
}

// walkArchive walks root as an archive holds it: links as links, a Trash
// folder left out. WalkDir and not Walk, because Walk opens a folder to read
// its names without O_DIRECTORY, which a pipe swapped in for the folder
// holds waiting for a writer.
func walkArchive(root string, fn func(path string, info os.FileInfo) error) error {
	return filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return nil
		}
		if skipTrashFolder(root, path, info) {
			return filepath.SkipDir
		}
		return fn(path, info)
	})
}

// openMember opens a regular file the walk found, for its bytes: without
// following a link or waiting on a pipe swapped in since the walk looked,
// and only while what opened is still the file it found. nil leaves the
// member out.
func openMember(path string, walked os.FileInfo) (*os.File, os.FileInfo) {
	f, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, nil
	}
	opened, err := f.Stat()
	if err != nil || !opened.Mode().IsRegular() || !os.SameFile(walked, opened) {
		f.Close()
		return nil, nil
	}
	return f, opened
}

// A member's bytes are its size when it was opened and no more: a log that
// grows meanwhile no longer overruns its tar header (which failed the whole
// download), and a file that never ends is read no further than it said.
func writeTarGz(w io.Writer, baseDir string, paths []string) (err error) {
	gz := gzip.NewWriter(w)
	defer func() { err = errors.Join(err, gz.Close()) }()
	tw := tar.NewWriter(gz)
	defer func() { err = errors.Join(err, tw.Close()) }()

	for _, root := range paths {
		if err := walkArchive(root, func(path string, info os.FileInfo) error {
			// tar has no form for a socket and refused the whole archive
			// over one; tar(1) leaves it out, and so does this.
			if info.Mode()&os.ModeSocket != 0 {
				return nil
			}
			rel, err := filepath.Rel(baseDir, path)
			if err != nil {
				return err
			}
			link := ""
			if info.Mode()&os.ModeSymlink != 0 {
				link, _ = os.Readlink(path)
			}
			// A pipe or a device is held as the entry it is, and never read.
			var f *os.File
			if info.Mode().IsRegular() {
				if f, info = openMember(path, info); f == nil {
					return nil
				}
				defer f.Close()
			}
			hdr, err := tar.FileInfoHeader(info, link)
			if err != nil {
				return err
			}
			hdr.Name = filepath.ToSlash(rel)
			if err := tw.WriteHeader(hdr); err != nil {
				return err
			}
			if f == nil {
				return nil
			}
			_, err = io.Copy(tw, io.LimitReader(f, hdr.Size))
			return err
		}); err != nil {
			return err
		}
	}
	return nil
}

func writeZip(w io.Writer, baseDir string, paths []string) (err error) {
	zw := zip.NewWriter(w)
	defer func() { err = errors.Join(err, zw.Close()) }()

	for _, root := range paths {
		if err := walkArchive(root, func(path string, info os.FileInfo) error {
			if !info.Mode().IsRegular() {
				return nil
			}
			rel, err := filepath.Rel(baseDir, path)
			if err != nil {
				return err
			}
			f, opened := openMember(path, info)
			if f == nil {
				return nil
			}
			defer f.Close()
			hdr, err := zip.FileInfoHeader(opened)
			if err != nil {
				return err
			}
			hdr.Name = filepath.ToSlash(rel)
			hdr.Method = zip.Deflate
			out, err := zw.CreateHeader(hdr)
			if err != nil {
				return err
			}
			_, err = io.Copy(out, io.LimitReader(f, opened.Size()))
			return err
		}); err != nil {
			return err
		}
	}
	return nil
}

// Extract unpacks an archive into dest. Entry names are checked against the
// destination before anything is written: a crafted archive containing
// "../../etc/cron.d/evil" is the classic path-traversal write primitive, and
// refusing it is not optional.
func (s *Service) Extract(ctx context.Context, archivePath, dest string) ([]string, error) {
	if s.run != nil {
		return hosted2(s, func(s *Service) ([]string, error) { return s.Extract(ctx, archivePath, dest) })
	}
	// Serialising extraction keeps two requests from each reserving the same
	// free space and then consuming it together.
	s.extractMu.Lock()
	defer s.extractMu.Unlock()

	src, err := s.Resolve(archivePath)
	if err != nil {
		return nil, err
	}
	target, err := s.Resolve(dest)
	if err != nil {
		return nil, err
	}
	made := unmade(target)
	base := madeBase(target, made)
	if err := os.MkdirAll(target, 0o755); err != nil {
		return nil, err
	}
	byteLimit, err := extractByteLimit(target)
	if err != nil {
		return nil, errors.Join(err, handDown(base, made))
	}
	lower := strings.ToLower(src)
	budget := &extractBudget{ctx: ctx, maxBytes: byteLimit, maxEntries: maxExtractEntries}
	var written []string
	switch {
	case strings.HasSuffix(lower, ".zip"):
		written, err = extractZip(src, target, budget, &made)
	case strings.HasSuffix(lower, ".tar.gz"), strings.HasSuffix(lower, ".tgz"):
		written, err = extractTar(src, target, true, budget, &made)
	case strings.HasSuffix(lower, ".tar"):
		written, err = extractTar(src, target, false, budget, &made)
	default:
		err = fmt.Errorf("unsupported archive format: %s", filepath.Base(src))
	}
	return written, errors.Join(err, handDown(base, made))
}

func extractByteLimit(dest string) (int64, error) {
	var st syscall.Statfs_t
	if err := syscall.Statfs(dest, &st); err != nil {
		return 0, err
	}
	available := int64(st.Bavail) * int64(st.Bsize)
	if available <= minExtractFreeBytes {
		return 0, ErrArchiveNoSpace
	}
	limit := available - minExtractFreeBytes
	if limit > maxExtractBytes {
		limit = maxExtractBytes
	}
	return limit, nil
}

type extractBudget struct {
	ctx        context.Context
	maxBytes   int64
	written    int64
	maxEntries int
	entries    int
}

func (b *extractBudget) nextEntry() error {
	if err := b.ctx.Err(); err != nil {
		return err
	}
	if b.entries >= b.maxEntries {
		return ErrArchiveTooManyEntries
	}
	b.entries++
	return nil
}

func (b *extractBudget) copy(dst io.Writer, src io.Reader) error {
	_, err := io.Copy(&extractWriter{budget: b, dst: dst}, src)
	return err
}

type extractWriter struct {
	budget *extractBudget
	dst    io.Writer
}

func (w *extractWriter) Write(p []byte) (int, error) {
	if err := w.budget.ctx.Err(); err != nil {
		return 0, err
	}
	remaining := w.budget.maxBytes - w.budget.written
	if remaining <= 0 {
		return 0, ErrArchiveTooLarge
	}
	tooLarge := int64(len(p)) > remaining
	if tooLarge {
		p = p[:int(remaining)]
	}
	n, err := w.dst.Write(p)
	w.budget.written += int64(n)
	if err != nil {
		return n, err
	}
	if tooLarge {
		return n, ErrArchiveTooLarge
	}
	return n, nil
}

// extractTar and extractZip record in made each folder and file they create,
// rather than replace, for handDown.
func extractTar(src, dest string, compressed bool, budget *extractBudget, made *[]string) ([]string, error) {
	// A pipe named like an archive held the extraction lock, and with it
	// every other extraction, waiting for a writer.
	f, _, err := openRegular(src, src)
	if err != nil {
		return nil, err
	}
	defer f.Close()

	var reader io.Reader = f
	if compressed {
		gz, err := gzip.NewReader(f)
		if err != nil {
			return nil, err
		}
		defer gz.Close()
		reader = gz
	}
	written := []string{}
	tr := tar.NewReader(reader)
	for {
		if err := budget.ctx.Err(); err != nil {
			return written, err
		}
		hdr, err := tr.Next()
		if err == io.EOF {
			return written, nil
		}
		if err != nil {
			return written, err
		}
		if err := budget.nextEntry(); err != nil {
			return written, err
		}
		path, err := safepath.Join(dest, hdr.Name)
		if err != nil {
			return written, err
		}
		if path == filepath.Clean(dest) && hdr.Typeflag != tar.TypeDir {
			return written, errors.New("a non-directory entry cannot replace the extraction root")
		}
		switch hdr.Typeflag {
		case tar.TypeDir:
			*made = append(*made, unmade(path)...)
			if err := safepath.Mkdir(path, os.FileMode(hdr.Mode).Perm()); err != nil {
				return written, err
			}
		case tar.TypeSymlink:
			// A symlink whose target escapes the destination turns into an
			// arbitrary write the next time anything follows it.
			if err := safepath.CheckLinkTarget(dest, hdr.Name, hdr.Linkname); err != nil {
				return written, err
			}
			// GiveBack opens entries without following links. Only their
			// newly created parents participate in ownership handoff.
			*made = append(*made, unmade(filepath.Dir(path))...)
			if err := safepath.Symlink(hdr.Linkname, path); err != nil {
				return written, err
			}
		case tar.TypeReg:
			*made = append(*made, unmade(path)...)
			if err := safepath.MkdirParents(path); err != nil {
				return written, err
			}
			out, err := safepath.Create(path, os.FileMode(hdr.Mode).Perm())
			if err != nil {
				return written, err
			}
			if err := budget.copy(out, tr); err != nil {
				out.Close()
				os.Remove(path)
				return written, err
			}
			if err := out.Close(); err != nil {
				os.Remove(path)
				return written, err
			}
		default:
			continue
		}
		written = append(written, path)
	}
}

func extractZip(src, dest string, budget *extractBudget, made *[]string) ([]string, error) {
	f, st, err := openRegular(src, src)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	zr, err := zip.NewReader(f, st.Size())
	if err != nil {
		return nil, err
	}

	written := []string{}
	for _, entry := range zr.File {
		if err := budget.nextEntry(); err != nil {
			return written, err
		}
		path, err := safepath.Join(dest, entry.Name)
		if err != nil {
			return written, err
		}
		*made = append(*made, unmade(path)...)
		if entry.FileInfo().IsDir() {
			if err := safepath.Mkdir(path, entry.Mode().Perm()); err != nil {
				return written, err
			}
			written = append(written, path)
			continue
		}
		if err := safepath.MkdirParents(path); err != nil {
			return written, err
		}
		rc, err := entry.Open()
		if err != nil {
			return written, err
		}
		out, err := safepath.Create(path, entry.Mode().Perm())
		if err != nil {
			rc.Close()
			return written, err
		}
		copyErr := budget.copy(out, rc)
		closeOutErr := out.Close()
		closeReadErr := rc.Close()
		if copyErr != nil {
			os.Remove(path)
			return written, copyErr
		}
		if closeOutErr != nil {
			os.Remove(path)
			return written, closeOutErr
		}
		if closeReadErr != nil {
			os.Remove(path)
			return written, closeReadErr
		}
		written = append(written, path)
	}
	return written, nil
}

// skipTrashFolder leaves a Trash folder out of an archive of a folder above
// it: what was deleted is not part of what is being downloaded.
func skipTrashFolder(root, path string, info os.FileInfo) bool {
	return path != root && info.IsDir() && IsTrashFolderName(info.Name())
}
