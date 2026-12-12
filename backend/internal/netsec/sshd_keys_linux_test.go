//go:build linux

package netsec

import (
	"path/filepath"
	"syscall"
	"testing"
	"time"
)

// Anyone with a home directory can put a FIFO where their key file goes. A
// plain open waits for a writer that never comes.
func TestKeyFileFIFODoesNotBlock(t *testing.T) {
	p := filepath.Join(t.TempDir(), "authorized_keys")
	if err := syscall.Mkfifo(p, 0o600); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() {
		keys, err := readAuthorizedKeys(p, p)
		if err == nil && len(keys) > 0 {
			t.Errorf("keys from a FIFO: %v", keys)
		}
		done <- err
	}()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("reading a FIFO blocked")
	}
}
