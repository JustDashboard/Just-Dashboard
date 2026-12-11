package netsec

import (
	"bytes"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"os"
	"time"
)

// utmpRecordSize is glibc's struct utmp on x86-64 and arm64, the two
// architectures the dashboard ships for: both keep the 32-bit time fields of
// __WORDSIZE_TIME64_COMPAT32, so the file is the same 384-byte records on
// each.
const utmpRecordSize = 384

var errUtmpShape = errors.New("not a file of utmp records")

// utmpRecord is the part of a record the failed-login record uses.
type utmpRecord struct {
	User    string
	Line    string
	Host    string
	Address string
	At      time.Time
}

func cString(b []byte) string {
	if i := bytes.IndexByte(b, 0); i >= 0 {
		b = b[:i]
	}
	return string(b)
}

// decodeUtmp reads one record. ut_addr_v6 is preferred to ut_host for the
// address: sshd writes the peer's address there whatever UseDNS says, and an
// address is what a firewall rule can hold.
func decodeUtmp(b []byte) (utmpRecord, bool) {
	if len(b) < utmpRecordSize {
		return utmpRecord{}, false
	}
	kind := binary.LittleEndian.Uint16(b[0:2])
	sec := int64(int32(binary.LittleEndian.Uint32(b[340:344])))
	usec := int64(int32(binary.LittleEndian.Uint32(b[344:348])))
	if kind == 0 || sec <= 0 {
		return utmpRecord{}, false
	}
	rec := utmpRecord{
		Line: cString(b[8:40]),
		User: cString(b[44:76]),
		Host: cString(b[76:332]),
		At:   time.Unix(sec, usec*1000).UTC(),
	}
	addr := b[348:364]
	switch {
	case bytes.Equal(addr[4:], make([]byte, 12)) && !bytes.Equal(addr[:4], make([]byte, 4)):
		rec.Address = net.IP(addr[:4]).String()
	case !bytes.Equal(addr, make([]byte, 16)):
		rec.Address = net.IP(addr).String()
	}
	if rec.Address == "" {
		rec.Address = rec.Host
	}
	return rec, true
}

// btmpChunk is how many records are read at a time, walking back from the end.
const btmpChunk = 4096

// readBtmpWindow reads one btmp file from its end back to cutoff, newest
// first, and reports whether it reached a record older than the cutoff (so
// the window is wholly inside the file) and the oldest record it holds.
//
// btmp is appended in time order and its records are fixed-size, so the
// window is read and nothing else: on a host taking fifty thousand attempts a
// day the file runs to gigabytes, and `lastb -n 5000` had read the newest five
// thousand of them and called the week's count that. Reading back to the
// cutoff makes the count the count.
func readBtmpWindow(f io.ReaderAt, size int64, cutoff time.Time, visit func(utmpRecord)) (reached bool, oldest time.Time, err error) {
	if size%utmpRecordSize != 0 {
		return false, time.Time{}, errUtmpShape
	}
	records := size / utmpRecordSize
	buf := make([]byte, btmpChunk*utmpRecordSize)
	for end := records; end > 0; {
		start := end - btmpChunk
		if start < 0 {
			start = 0
		}
		chunk := buf[:(end-start)*utmpRecordSize]
		if _, err := f.ReadAt(chunk, start*utmpRecordSize); err != nil && !errors.Is(err, io.EOF) {
			return reached, oldest, err
		}
		for i := end - start - 1; i >= 0; i-- {
			rec, ok := decodeUtmp(chunk[i*utmpRecordSize : (i+1)*utmpRecordSize])
			if !ok {
				continue
			}
			oldest = rec.At
			if rec.At.Before(cutoff) {
				return true, oldest, nil
			}
			visit(rec)
		}
		end = start
	}
	return false, oldest, nil
}

// btmpFiles are the failed-login record and the rotation logrotate keeps of
// it, newest first: Debian and Ubuntu rotate monthly to btmp.1, the RHEL
// family to btmp-YYYYMMDD.
func btmpFiles() []string {
	files := []string{hostPathOf("/var/log/btmp")}
	files = append(files, rotations(hostPathOf("/var/log"), "btmp")...)
	return files
}

// readBtmp walks the record and its rotations back to cutoff. ok is false when
// there is no btmp at all, or it is not the shape this reader knows — the
// caller then has other sources to try.
func readBtmp(cutoff time.Time, visit func(utmpRecord)) (covered bool, oldest time.Time, ok bool) {
	for _, path := range btmpFiles() {
		f, err := os.Open(path)
		if err != nil {
			continue
		}
		st, err := f.Stat()
		if err != nil || !st.Mode().IsRegular() {
			f.Close()
			continue
		}
		reached, first, err := readBtmpWindow(f, st.Size(), cutoff, visit)
		f.Close()
		if err != nil {
			return false, oldest, false
		}
		ok = true
		if !first.IsZero() {
			oldest = first
		}
		if reached {
			return true, oldest, true
		}
	}
	return false, oldest, ok
}
