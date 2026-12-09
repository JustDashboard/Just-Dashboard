package api

import (
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
)

// The alert's "stopped on purpose" is the rule the container, stack and
// deployment pages draw (dockerx/events_asked.go). The times are Docker
// 29.9's own, read off a restart, a reload and an image's stop signal on a
// throwaway container: the finish is the runtime's clock, the events the
// daemon's, and the stop is written a few milliseconds before the die.
func TestJudgeStopReadsAnExitAsAskedForOnlyByAStopsSignals(t *testing.T) {
	base := time.Date(2026, 12, 9, 5, 7, 0, 0, time.UTC)
	at := func(ms int) time.Time { return base.Add(time.Duration(ms) * time.Millisecond) }
	for _, c := range []struct {
		name   string
		exit   dockerx.ContainerExit
		events []map[string]any
		want   bool
	}{
		{
			name: "a reload's HUP, and the crash four seconds on",
			exit: dockerx.ContainerExit{ExitCode: 1, StartedAt: at(4698), FinishedAt: at(11504)},
			events: []map[string]any{
				shopContainerEvent(at(5565), "start", eventsWebID, "shop-web-1"),
				shopContainerEvent(at(7827), "kill", eventsWebID, "shop-web-1", "signal", "1"),
				shopContainerEvent(at(12242), "die", eventsWebID, "shop-web-1", "exitCode", "1"),
			},
		},
		{
			name: "a restart whose new process crashed on boot",
			exit: dockerx.ContainerExit{ExitCode: 1, StartedAt: at(17951), FinishedAt: at(19318)},
			events: []map[string]any{
				shopContainerEvent(at(17224), "kill", eventsWebID, "shop-web-1", "signal", "15"),
				shopContainerEvent(at(17904), "stop", eventsWebID, "shop-web-1"),
				shopContainerEvent(at(17911), "die", eventsWebID, "shop-web-1", "exitCode", "143"),
				shopContainerEvent(at(18352), "start", eventsWebID, "shop-web-1"),
				shopContainerEvent(at(19814), "die", eventsWebID, "shop-web-1", "exitCode", "1"),
			},
		},
		{
			name: "an image's own stop signal, a WINCH",
			exit: dockerx.ContainerExit{ExitCode: 130, StartedAt: at(23044), FinishedAt: at(26379)},
			events: []map[string]any{
				shopContainerEvent(at(23387), "start", eventsWebID, "shop-web-1"),
				shopContainerEvent(at(25571), "kill", eventsWebID, "shop-web-1", "signal", "28"),
				shopContainerEvent(at(26897), "stop", eventsWebID, "shop-web-1"),
				shopContainerEvent(at(26914), "die", eventsWebID, "shop-web-1", "exitCode", "130"),
			},
			want: true,
		},
		{
			name: "docker stop's TERM, answered",
			exit: dockerx.ContainerExit{ExitCode: 1, StartedAt: at(0), FinishedAt: at(31000)},
			events: []map[string]any{
				shopContainerEvent(at(30000), "kill", eventsWebID, "shop-web-1", "signal", "15"),
				shopContainerEvent(at(31400), "die", eventsWebID, "shop-web-1", "exitCode", "1"),
			},
			want: true,
		},
		{
			name: "docker kill, stamped a moment after the runtime saw the exit",
			exit: dockerx.ContainerExit{ExitCode: 137, StartedAt: at(0), FinishedAt: at(40000)},
			events: []map[string]any{
				shopContainerEvent(at(40020), "kill", eventsWebID, "shop-web-1", "signal", "9"),
				shopContainerEvent(at(40500), "die", eventsWebID, "shop-web-1", "exitCode", "137"),
			},
			want: true,
		},
		{
			name: "a TERM the process ignored for a minute before it crashed",
			exit: dockerx.ContainerExit{ExitCode: 1, StartedAt: at(0), FinishedAt: at(100000)},
			events: []map[string]any{
				shopContainerEvent(at(40000), "kill", eventsWebID, "shop-web-1", "signal", "SIGTERM"),
				shopContainerEvent(at(100500), "die", eventsWebID, "shop-web-1", "exitCode", "1"),
			},
		},
		{
			name: "another container's stop",
			exit: dockerx.ContainerExit{ExitCode: 1, StartedAt: at(0), FinishedAt: at(50000)},
			events: []map[string]any{
				shopContainerEvent(at(49000), "kill", eventsDBID, "shop-db-1", "signal", "15"),
				shopContainerEvent(at(50100), "stop", eventsDBID, "shop-db-1"),
				shopContainerEvent(at(50500), "die", eventsWebID, "shop-web-1", "exitCode", "1"),
			},
		},
	} {
		t.Run(c.name, func(t *testing.T) {
			s := testServer(t)
			serveFakeEventEngine(t, s, c.events...)
			got := s.judgeStop(eventsWebID, c.exit)
			if got.Requested != c.want {
				t.Fatalf("requested = %v, want %v", got.Requested, c.want)
			}
		})
	}
}
