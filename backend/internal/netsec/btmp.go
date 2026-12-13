package netsec

import (
	"bytes"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"strings"
	"syscall"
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
	// sshd writes ut_host as the peer's address unless UseDNS names it. When
	// it is an address it is the truer of the two: an IPv6 peer whose last
	// twelve bytes are zero (2001:db8::) has the same ut_addr_v6 as the IPv4
	// address in its first four, and the bytes alone cannot tell them apart.
	if ip := net.ParseIP(rec.Host); ip != nil || rec.Address == "" {
		rec.Address = rec.Host
		if ip != nil {
			rec.Address = ip.String()
		}
	}
	return rec, true
}

// btmpChunk is how many records are read at a time, walking back from the end.
const btmpChunk = 4096

// btmpMaxRecords bounds one read of the failed-login record, as
// journalMaxLines bounds the journal's: every attempt in the window is held in
// memory to be folded, and a host taking a million attempts a day asked for
// ninety days would otherwise hold ninety million of them. Past it the read
// stops and says it was cut, so the counts are floors rather than totals.
var btmpMaxRecords = 200000

// readBtmpWindow reads one btmp file from its end back to cutoff, newest
// first, and reports whether it reached a record older than the cutoff (so
// the window is wholly inside the file), whether visit asked it to stop, and
// the oldest record it handed visit.
//
// btmp is appended in time order and its records are fixed-size, so the
// window is read and nothing else: on a host taking fifty thousand attempts a
// day the file runs to gigabytes, and `lastb -n 5000` had read the newest five
// thousand of them and called the week's count that. Reading back to the
// cutoff makes the count the count.
//
// A file that ends partway through a record (a write cut short by a full
// disk, or one landing as the file is read) keeps every whole record before
// it: the torn tail is left out, as glibc's own reader does, rather than the
// whole record refused. A file smaller than one record is not btmp.
func readBtmpWindow(f io.ReaderAt, size int64, cutoff time.Time, visit func(utmpRecord) bool) (reached, stopped bool, oldest time.Time, err error) {
	if size > 0 && size < utmpRecordSize {
		return false, false, time.Time{}, errUtmpShape
	}
	records := size / utmpRecordSize
	buf := make([]byte, btmpChunk*utmpRecordSize)
	for end := records; end > 0; {
		start := end - btmpChunk
		if start < 0 {
			start = 0
		}
		chunk := buf[:(end-start)*utmpRecordSize]
		n, err := f.ReadAt(chunk, start*utmpRecordSize)
		if err != nil && !errors.Is(err, io.EOF) {
			return false, false, oldest, err
		}
		// A file truncated since it was measured (logrotate's copytruncate)
		// reads short: only the records read are decoded, never what the
		// buffer held from the chunk before.
		for i := int64(n)/utmpRecordSize - 1; i >= 0; i-- {
			rec, ok := decodeUtmp(chunk[i*utmpRecordSize : (i+1)*utmpRecordSize])
			if !ok {
				continue
			}
			if rec.At.Before(cutoff) {
				return true, false, rec.At, nil
			}
			if !visit(rec) {
				return false, true, oldest, nil
			}
			oldest = rec.At
		}
		end = start
	}
	return false, false, oldest, nil
}

// btmpFiles are the failed-login record and the rotations logrotate keeps of
// it, newest first: Debian and Ubuntu rotate monthly to btmp.1, the RHEL
// family to btmp-YYYYMMDD. A compressed rotation (logrotate's `compress`) is
// left out: it is not a file of records until it is unpacked, and read as one
// it fails the shape check.
func btmpFiles() []string {
	files := []string{hostPathOf("/var/log/btmp")}
	for _, path := range rotations(hostPathOf("/var/log"), "btmp") {
		if !strings.HasSuffix(path, ".gz") {
			files = append(files, path)
		}
	}
	return files
}

// readBtmp walks the record and its rotations back to cutoff, handing visit
// at most btmpMaxRecords records; capped reports that the bound stopped it.
// ok is false when there is no btmp at all, or it is not the shape this
// reader knows — the caller then has other sources to try.
func readBtmp(cutoff time.Time, visit func(utmpRecord)) (covered, capped bool, oldest time.Time, ok bool) {
	taken := 0
	take := func(rec utmpRecord) bool {
		if taken >= btmpMaxRecords {
			return false
		}
		taken++
		visit(rec)
		return true
	}
	// Each file once, though a rotation as they are listed gives it two
	// names.
	seen := map[[2]uint64]bool{}
	for _, path := range btmpFiles() {
		// Only a regular file is opened, as the auth log is: /var/log is
		// writable by the syslog daemon's group, and a pipe left at btmp
		// held every read of the Logins page, a link to a device was opened
		// by root (/dev/watchdog arms the machine's watchdog when opened).
		f, st, err := openRegularNoWait(path, false)
		if err != nil {
			continue
		}
		if sys, ok := st.Sys().(*syscall.Stat_t); ok {
			id := [2]uint64{uint64(sys.Dev), sys.Ino}
			if seen[id] {
				f.Close()
				continue
			}
			seen[id] = true
		}
		reached, stopped, first, err := readBtmpWindow(f, st.Size(), cutoff, take)
		f.Close()
		if !reached && !first.IsZero() {
			oldest = first
		}
		switch {
		case err != nil:
			// A rotation this reader cannot read ends the walk where it is:
			// what the newer files held still counts, and the record is said
			// to begin where they did.
			return false, false, oldest, ok
		case stopped:
			return false, true, oldest, true
		case reached:
			return true, false, oldest, true
		}
		ok = true
	}
	return false, false, oldest, ok
}
