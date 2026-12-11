//go:build !linux

package netsec

import (
	"os"
	"time"
)

// accessTime falls back to the modification time where the access time is
// not read; the dashboard runs on Linux, and this keeps other builds working.
func accessTime(info os.FileInfo) time.Time { return info.ModTime() }
