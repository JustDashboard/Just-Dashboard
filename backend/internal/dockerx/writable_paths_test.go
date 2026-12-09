package dockerx

import (
	"fmt"
	"reflect"
	"testing"
)

func TestWrittenPathsMeasureOnlyWhatTheContainerWrote(t *testing.T) {
	changes := []FileChange{
		{Path: "/home", Kind: "modified"},
		{Path: "/home/node/.cache", Kind: "added"},
		{Path: "/etc/app.conf", Kind: "modified"},
		{Path: "/usr/bin/gone", Kind: "deleted"},
		{Path: "/srv/odd\tname", Kind: "added"},
	}
	asked := []string{
		"/home/node/.cache/",   // cleaned to the written path
		"/home/node/.cache",    // the same path twice is measured once
		"/etc/app.conf",        // a written file
		"/etc/shadow",          // never written: not walked, whatever was asked
		"/usr/bin/gone",        // deleted: nothing there to measure
		"relative/path",        // not absolute: could be read as an option
		"-x",                   // an option, not a path
		"/",                    // the whole filesystem is not a written path
		"/srv/odd\tname",       // could not be read back from du's output
		" /home/node/.cache  ", // spaces around are not part of the path
	}
	got := writtenPaths(asked, changes)
	want := []string{"/home/node/.cache", "/etc/app.conf"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("writtenPaths = %q, want %q", got, want)
	}
}

func TestWrittenPathsAreBounded(t *testing.T) {
	changes := []FileChange{}
	asked := []string{}
	for i := 0; i < maxMeasuredPaths+50; i++ {
		p := fmt.Sprintf("/data/%d", i)
		changes = append(changes, FileChange{Path: p, Kind: "added"})
		asked = append(asked, p)
	}
	if got := writtenPaths(asked, changes); len(got) != maxMeasuredPaths {
		t.Fatalf("measured %d paths, want at most %d", len(got), maxMeasuredPaths)
	}
}
