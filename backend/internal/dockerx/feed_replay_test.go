package dockerx

import (
	"encoding/json"
	"os"
	"slices"
	"testing"
	"time"
)

// A reader that joins is handed the feed's latest frames only while they are
// fresh for the feed's own pace: during a daemon's hang nothing new is
// published, and the pair from before it is not the figures now.
func TestFeedReplaysItsLatestOnlyWhileFresh(t *testing.T) {
	latest := []ContainerUpdate{{Kind: "containers"}, {Kind: "stats"}}
	s := time.Second
	for _, tc := range []struct {
		name string
		age  time.Duration
		gaps []time.Duration
		want int
	}{
		{"a healthy two-second feed", s, []time.Duration{2 * s, 40 * time.Millisecond}, 2},
		{"three two-second beats and more of silence", 7 * s, []time.Duration{2 * s}, 0},
		{"a slow host's pace stretches the window", 20 * s, []time.Duration{8 * s, 4 * s}, 2},
		// Four-second gaps: the overview calls the feed stopped after twelve,
		// and a pair older than that is not handed back to it.
		{"no wider than the overview's own silence", 13 * s, []time.Duration{4 * s, 4 * s}, 0},
		{"never past thirty seconds", 31 * s, []time.Duration{20 * s}, 0},
		{"before a beat is known, thirty seconds", 25 * s, nil, 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := &containerFeed{
				cancel:   func() {},
				readers:  map[chan ContainerUpdate]struct{}{},
				latest:   latest,
				latestAt: time.Now().Add(-tc.age),
				gaps:     tc.gaps,
			}
			c := &Client{feed: f}
			ch, unsubscribe := c.SubscribeContainers()
			defer unsubscribe()
			if got := len(ch); got != tc.want {
				t.Fatalf("handed %d frames, want %d", got, tc.want)
			}
		})
	}
}

// The gaps are read as the frames are published, the latest few kept.
func TestFeedKeepsTheGapsBetweenItsFrames(t *testing.T) {
	f := &containerFeed{cancel: func() {}, readers: map[chan ContainerUpdate]struct{}{}}
	c := &Client{feed: f}
	c.publishContainers(f, ContainerUpdate{Kind: "containers"})
	if len(f.gaps) != 0 {
		t.Fatalf("one frame gave gaps %v", f.gaps)
	}
	// The sample took three seconds, and the rest of the cycle one.
	f.latestAt = time.Now().Add(-3 * time.Second)
	c.publishContainers(f, ContainerUpdate{Kind: "stats"})
	f.latestAt = time.Now().Add(-time.Second)
	c.publishContainers(f, ContainerUpdate{Kind: "containers"})
	if len(f.gaps) != 2 || f.gaps[0] < 3*time.Second || f.gaps[1] < time.Second ||
		f.gaps[0] > 4*time.Second || f.gaps[1] > 2*time.Second {
		t.Fatalf("gaps = %v", f.gaps)
	}
	if got := silenceAfter(f.gaps); got < 9*time.Second || got > 12*time.Second {
		t.Fatalf("a three-second gap gave a window of %v", got)
	}
}

// The feed and the overview read a quiet feed by one rule, and one table
// holds both to the same answers; frontend/src/lib/feed-pace.test.js reads it
// too.
func TestFeedPaceIsTheOverviewsRule(t *testing.T) {
	raw, err := os.ReadFile("../../../frontend/src/lib/feed-pace-cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases struct {
		Floor, Ceiling, Kept, Together int64
		SilenceAfter                   []struct {
			Why   string
			Gaps  []int64
			After int64
		} `json:"silenceAfter"`
		WithGap struct {
			Adds, Keeps []int64
		} `json:"withGap"`
	}
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	if len(cases.SilenceAfter) < 7 {
		t.Fatalf("only %d cases in the shared table", len(cases.SilenceAfter))
	}
	ms := func(v int64) time.Duration { return time.Duration(v) * time.Millisecond }
	if ms(cases.Floor) != silenceFloor || ms(cases.Ceiling) != silenceCeiling ||
		cases.Kept != paceGapsKept || ms(cases.Together) != paceTogether {
		t.Fatalf("the constants differ from the shared cases: %+v", cases)
	}
	for _, each := range cases.SilenceAfter {
		gaps := make([]time.Duration, 0, len(each.Gaps))
		for _, gap := range each.Gaps {
			gaps = append(gaps, ms(gap))
		}
		if got := silenceAfter(gaps); got != ms(each.After) {
			t.Errorf("%s: silenceAfter(%v) = %v, want %v", each.Why, gaps, got, ms(each.After))
		}
	}
	var gaps []time.Duration
	for _, gap := range cases.WithGap.Adds {
		gaps = withGap(gaps, ms(gap))
	}
	want := []time.Duration{}
	for _, gap := range cases.WithGap.Keeps {
		want = append(want, ms(gap))
	}
	if !slices.Equal(gaps, want) {
		t.Errorf("withGap kept %v, want %v", gaps, want)
	}
}
