package netsec

import (
	"os"
	"syscall"
	"time"
)

// accessTime is when a terminal device was last read from, which is when its
// user last typed: `who` and `w` measure idle the same way.
func accessTime(info os.FileInfo) time.Time {
	if st, ok := info.Sys().(*syscall.Stat_t); ok {
		return time.Unix(st.Atim.Sec, st.Atim.Nsec)
	}
	return info.ModTime()
}
