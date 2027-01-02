package hostexec

import (
	"fmt"
	"os"
	"slices"

	"golang.org/x/sys/unix"
)

// A reader that keeps an answer while the files it came from are unchanged
// looks at those files with Mark and Marks. Opened through HostPath, a link
// among them that starts at the root would lead into this container: to
// nothing, which reads as a file that is not there and stays so whatever is
// done to it. Here a path is resolved as the host resolves it, and one that
// cannot be looked at is an error, never an absence.

// HostRoot is the host's root folder as this process can open it.
func HostRoot() string {
	if !hostReachable() {
		return "/"
	}
	return hostRoot
}

// FileMark tells a file from what it was before: replaced, edited, grown or
// given another mode, it has another mark. The zero mark is no file.
type FileMark struct {
	inode      uint64
	size, time int64
	mode       uint32
}

func (m FileMark) There() bool  { return m.mode != 0 }
func (m FileMark) IsDir() bool  { return m.mode&unix.S_IFMT == unix.S_IFDIR }
func (m FileMark) IsLink() bool { return m.mode&unix.S_IFMT == unix.S_IFLNK }

func (m FileMark) String() string {
	if !m.There() {
		return "-"
	}
	return fmt.Sprintf("%d %d %d %o", m.inode, m.size, m.time, m.mode)
}

func markOf(stat *unix.Stat_t) FileMark {
	return FileMark{inode: stat.Ino, size: stat.Size, time: stat.Mtim.Nano(), mode: stat.Mode}
}

// EntryMark is what a folder holds under one name.
type EntryMark struct {
	Name string
	FileMark
}

// Mark is the mark of what is at an absolute path under root, any link on the
// way and at its end followed.
func Mark(root, path string) (FileMark, error) {
	fd, err := openUnder(root, path, unix.O_PATH)
	switch err {
	case nil:
	case unix.ENOENT, unix.ENOTDIR, unix.ELOOP:
		return FileMark{}, nil
	default:
		return FileMark{}, &os.PathError{Op: "look at", Path: path, Err: err}
	}
	defer unix.Close(fd)
	var stat unix.Stat_t
	if err := unix.Fstat(fd, &stat); err != nil {
		return FileMark{}, &os.PathError{Op: "look at", Path: path, Err: err}
	}
	return markOf(&stat), nil
}

// Marks are the marks of what the folder at path under root holds, by name. A
// link among them is itself and not what it leads to. there is false where
// there is no such folder.
func Marks(root, path string) (entries []EntryMark, there bool, err error) {
	fd, err := openUnder(root, path, unix.O_RDONLY|unix.O_DIRECTORY)
	if err == unix.ENOENT {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, &os.PathError{Op: "read", Path: path, Err: err}
	}
	folder := os.NewFile(uintptr(fd), path)
	defer folder.Close()
	names, err := folder.Readdirnames(-1)
	if err != nil {
		return nil, false, err
	}
	slices.Sort(names)
	entries = make([]EntryMark, len(names))
	for i, name := range names {
		entries[i].Name = name
		var stat unix.Stat_t
		// One that went since its name was read has no mark.
		if err := unix.Fstatat(fd, name, &stat, unix.AT_SYMLINK_NOFOLLOW); err == nil {
			entries[i].FileMark = markOf(&stat)
		} else if err != unix.ENOENT {
			return nil, false, &os.PathError{Op: "look at", Path: path + "/" + name, Err: err}
		}
	}
	return entries, true, nil
}

func openUnder(root, path string, flags uint64) (int, error) {
	at, err := unix.Open(root, unix.O_PATH|unix.O_DIRECTORY|unix.O_CLOEXEC, 0)
	if err != nil {
		// Not the path's own absence.
		return -1, fmt.Errorf("%s: %w", root, err)
	}
	defer unix.Close(at)
	return openIn(at, path, flags)
}
