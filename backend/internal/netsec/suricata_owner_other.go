//go:build !linux

package netsec

// keepOwner keeps nothing where ownership is not read; the dashboard runs on
// Linux, and this keeps other builds working.
func keepOwner(tmp, path string) error { return nil }
