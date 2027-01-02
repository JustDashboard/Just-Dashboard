package hostexec

import (
	"context"
	"errors"
	"fmt"
	"os/exec"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

func (s *readShare) combined(ctx context.Context, name string, args []string) (string, error) {
	out, _, err := s.ask(ctx, Read{Name: name, Args: args, merged: true})
	return out, err
}

// recorded is a share whose commands are counted and never run.
func recorded(run func(ctx context.Context, line string) (string, error)) (*readShare, func(line string) int) {
	var mu sync.Mutex
	seen := map[string]int{}
	share := &readShare{flights: map[string]*readFlight{}, now: time.Now}
	share.run = func(ctx context.Context, r Read) (string, string, error) {
		line := r.Name + " " + strings.Join(r.Args, " ")
		mu.Lock()
		seen[line]++
		mu.Unlock()
		out, err := run(ctx, line)
		return out, "", err
	}
	return share, func(line string) int {
		mu.Lock()
		defer mu.Unlock()
		return seen[line]
	}
}

func TestCancelledReadersStartNoCommands(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var started atomic.Int32
		share, _ := recorded(func(context.Context, string) (string, error) {
			started.Add(1)
			return "", nil
		})
		old := reads
		reads = share
		defer func() { reads = old }()
		ctx, cancel := context.WithCancel(t.Context())
		cancel()
		for _, caller := range []context.Context{ctx, WithSharedReads(ctx)} {
			for _, r := range []Read{
				{Near: true, Name: "systemctl", Args: []string{"is-active", "wg-quick@wg0"}},
				{Near: true, Name: "ss", Args: []string{"-tinpH"}},
			} {
				Ahead(caller, r)
				if _, _, err := r.Run(caller); !errors.Is(err, context.Canceled) {
					t.Errorf("%s returned %v", r.Name, err)
				}
			}
		}
		synctest.Wait()
		if got := started.Load(); got != 0 {
			t.Fatalf("cancelled callers started %d commands", got)
		}
	})
}

func TestAReadSlowerThanTheCacheLifetimeStillHasOneRun(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		share, ran := recorded(func(context.Context, string) (string, error) {
			time.Sleep(2 * readsKept)
			return "active", nil
		})
		ctx := WithSharedReads(t.Context())
		ask := func() {
			out, err := share.combined(ctx, "systemctl", []string{"is-active", "wg-quick@wg0"})
			if err != nil || out != "active" {
				t.Errorf("got %q, %v", out, err)
			}
		}
		var wg sync.WaitGroup
		wg.Go(ask)
		synctest.Wait()
		time.Sleep(readsKept + time.Millisecond)
		wg.Go(ask)
		wg.Wait()
		const query = "systemctl is-active wg-quick@wg0"
		if got := ran(query); got != 1 {
			t.Fatalf("two overlapping reads started %d runs", got)
		}
		ask()
		if got := ran(query); got != 2 {
			t.Fatalf("a slow answer was kept after completion, got %d runs", got)
		}
	})
}

func TestAheadBoundsOutstandingCommandsAcrossRequests(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var active atomic.Int32
		share, ran := recorded(func(context.Context, string) (string, error) {
			active.Add(1)
			defer active.Add(-1)
			time.Sleep(time.Second)
			return "active", nil
		})
		old := reads
		reads = share
		defer func() { reads = old }()
		ctx := WithSharedReads(t.Context())
		var questions []Read
		for i := range 100 {
			for _, verb := range []string{"is-enabled", "is-active"} {
				r := Question("systemctl", verb, fmt.Sprintf("wg-quick@wg%d", i))
				r.Near = true
				questions = append(questions, r)
			}
		}
		Ahead(ctx, questions...)
		synctest.Wait()
		peak := active.Load()
		if peak != maxAhead {
			t.Errorf("started %d speculative commands together, want %d", peak, maxAhead)
		}
		// Invalidation cannot release the slots of commands still running.
		ForgetReads()
		Ahead(ctx, questions...)
		synctest.Wait()
		if got := active.Load(); got != peak {
			t.Errorf("another request raised peak concurrency from %d to %d", peak, got)
		}
		// A hint skipped at capacity must still be answered on demand.
		if out, _, err := questions[len(questions)-1].Run(ctx); err != nil || out != "active" {
			t.Fatalf("on demand: %q, %v", out, err)
		}
		synctest.Wait()
		Ahead(ctx, questions[0])
		synctest.Wait()
		if got := ran("systemctl is-enabled wg-quick@wg0"); got != 2 {
			t.Errorf("completed commands did not release their slots, got %d runs", got)
		}
		_, _, _ = questions[0].Run(ctx)
	})
}

func TestReadRequestsShareARun(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		share, ran := recorded(func(context.Context, string) (string, error) {
			time.Sleep(time.Second)
			return "Status: active", nil
		})
		ctx := WithSharedReads(t.Context())
		var wg sync.WaitGroup
		for range 7 {
			wg.Go(func() {
				if out, err := share.combined(ctx, "ufw", []string{"status"}); out != "Status: active" || err != nil {
					t.Errorf("%q, %v", out, err)
				}
			})
		}
		wg.Wait()
		_, _ = share.combined(ctx, "ufw", []string{"status"})
		if n := ran("ufw status"); n != 1 {
			t.Fatalf("one page's questions ran the command %d times", n)
		}
		// Kept from when it began, and never into the next poll.
		time.Sleep(2 * time.Second)
		_, _ = share.combined(ctx, "ufw", []string{"status"})
		if n := ran("ufw status"); n != 2 {
			t.Fatalf("three seconds on it was run %d times", n)
		}
	})
}

// What a tool said is not left in memory for a page nobody opens again, and
// WireGuard's private keys are not left there at all.
func TestAnAnswerGoesByItselfAndKeysAreNeverKept(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		share, ran := recorded(func(_ context.Context, line string) (string, error) {
			time.Sleep(time.Second)
			if line == "nginx -T" {
				time.Sleep(readsKept)
			}
			return "wg0\tkey", nil
		})
		ctx := WithSharedReads(t.Context())
		held := func() int {
			synctest.Wait()
			share.mu.Lock()
			defer share.mu.Unlock()
			return len(share.flights)
		}
		_, _ = share.combined(ctx, "ip", []string{"-j", "addr", "show"})
		time.Sleep(readsKept - time.Second - time.Millisecond)
		if n := held(); n != 1 {
			t.Fatalf("%d answers held within their time", n)
		}
		time.Sleep(time.Millisecond)
		if n := held(); n != 0 {
			t.Fatalf("%d answers left with nobody asking", n)
		}
		_, _ = share.combined(ctx, "nginx", []string{"-T"})
		if n := held(); n != 0 {
			t.Fatalf("%d answers held that were too old when they came", n)
		}

		for _, dump := range [][]string{{"wg", "show", "all", "dump"}, {"nsenter", "--target", "7", "--net", "--", "wg", "show", "wg0", "private-key"}} {
			var wg sync.WaitGroup
			for range 3 {
				wg.Go(func() {
					if out, err := share.combined(ctx, dump[0], dump[1:]); out != "wg0\tkey" || err != nil {
						t.Errorf("%q, %v", out, err)
					}
				})
			}
			wg.Wait()
			if n, runs := held(), ran(strings.Join(dump, " ")); n != 0 || runs != 1 {
				t.Fatalf("%v: %d answers held after %d runs", dump, n, runs)
			}
		}
	})
}

// Whoever changes something, and every loop, asks the server itself.
func TestOnlyReadRequestsShare(t *testing.T) {
	share, ran := recorded(func(context.Context, string) (string, error) { return "", nil })
	for range 3 {
		_, _ = share.combined(t.Context(), "ufw", []string{"status"})
	}
	if n := ran("ufw status"); n != 3 {
		t.Fatalf("ran %d times", n)
	}
}

func TestAChangeIsNeverHiddenByAnEarlierRead(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var enabled atomic.Bool
		share, _ := recorded(func(_ context.Context, line string) (string, error) {
			if strings.HasPrefix(line, "ufw --force enable") {
				enabled.Store(true)
				return "", nil
			}
			was := enabled.Load()
			time.Sleep(time.Second)
			if was {
				return "active", nil
			}
			return "inactive", nil
		})
		ctx := WithSharedReads(t.Context())
		read := func() string {
			out, _ := share.combined(ctx, "ufw", []string{"status"})
			return out
		}
		if got := read(); got != "inactive" {
			t.Fatal(got)
		}
		// One read is on its way when the change is made.
		slow := make(chan string)
		go func() {
			time.Sleep(3 * time.Second)
			slow <- read()
		}()
		time.Sleep(3500 * time.Millisecond)
		if _, err := share.combined(t.Context(), "ufw", []string{"--force", "enable"}); err != nil {
			t.Fatal(err)
		}
		if got := read(); got != "active" {
			t.Fatalf("asked after the change: %s", got)
		}
		if got := <-slow; got != "inactive" {
			t.Fatalf("asked before the change: %s", got)
		}
		if got := read(); got != "active" {
			t.Fatalf("the overtaken read was kept: %s", got)
		}
		share.forget()
		if len(share.flights) != 0 {
			t.Fatal("forgetting left answers behind")
		}
	})
}

func TestAFailedReadIsNotKeptAndALeavingCallerEndsNobodyElses(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		fail := errors.New("exit status 1")
		share, ran := recorded(func(ctx context.Context, line string) (string, error) {
			time.Sleep(time.Second)
			if line == "ip route get 192.0.2.1" {
				return "unreachable", fail
			}
			return "here", ctx.Err()
		})
		ctx := WithSharedReads(t.Context())
		for range 2 {
			if out, err := share.combined(ctx, "ip", []string{"route", "get", "192.0.2.1"}); out != "unreachable" || !errors.Is(err, fail) {
				t.Fatalf("%q, %v", out, err)
			}
		}
		if n := ran("ip route get 192.0.2.1"); n != 2 {
			t.Fatalf("a command that could not be run was run %d times", n)
		}

		left, leave := context.WithCancel(ctx)
		go func() {
			time.Sleep(100 * time.Millisecond)
			leave()
		}()
		stays := make(chan string)
		go func() {
			time.Sleep(50 * time.Millisecond)
			out, _ := share.combined(ctx, "wg", []string{"show"})
			stays <- out
		}()
		if _, err := share.combined(left, "wg", []string{"show"}); !errors.Is(err, context.Canceled) {
			t.Fatalf("who left was answered %v", err)
		}
		if out := <-stays; out != "here" || ran("wg show") != 1 {
			t.Fatalf("who stayed read %q in %d runs", out, ran("wg show"))
		}
	})
}

// A chain of questions begun ahead takes as long as its slowest, asks each once
// and leaves alone what is not a read request's or not a question.
func TestAChainBegunAheadRunsTogether(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		share, ran := recorded(func(context.Context, string) (string, error) {
			time.Sleep(time.Second)
			return "", nil
		})
		old := reads
		reads = share
		defer func() { reads = old }()
		chain := []Read{Question("ip", "-j", "addr", "show"), Question("ip", "-j", "rule", "show"), Question("ip", "-j", "route", "show")}
		for i := range chain {
			chain[i].Near = true
		}
		ask := func(ctx context.Context) time.Duration {
			began := time.Now()
			Ahead(ctx, chain...)
			Ahead(ctx, Read{Near: true, Name: "ip", Args: []string{"link", "del", "x"}, merged: true})
			for _, r := range chain {
				_, _, _ = r.Run(ctx)
			}
			return time.Since(began)
		}
		if took := ask(WithSharedReads(t.Context())); took != time.Second || ran("ip -j rule show") != 1 {
			t.Fatalf("three questions of a second took %s and ran one %d times", took, ran("ip -j rule show"))
		}
		share.forget()
		if took := ask(t.Context()); took != 3*time.Second || ran("ip -j rule show") != 2 {
			t.Fatalf("a change's questions took %s and ran one %d times", took, ran("ip -j rule show"))
		}
		if ran("ip link del x") != 0 {
			t.Fatal("began a change ahead")
		}
	})
}

// "No such table" is an answer, and pages ask for tables that are not there.
func TestAToolSayingNoHasAnswered(t *testing.T) {
	no := exec.Command("sh", "-c", "exit 1").Run()
	killed := exec.Command("sh", "-c", "kill -9 $$").Run()
	share, ran := recorded(func(_ context.Context, line string) (string, error) {
		if line == "wg show" {
			return "", killed
		}
		return "No such file or directory", no
	})
	ctx := WithSharedReads(t.Context())
	for range 2 {
		if out, err := share.combined(ctx, "nft", []string{"list", "table", "inet", "x"}); out == "" || err == nil {
			t.Fatalf("%q, %v", out, err)
		}
		_, _ = share.combined(ctx, "wg", []string{"show"})
	}
	if ran("nft list table inet x") != 1 || ran("wg show") != 2 {
		t.Fatalf("said no: %d runs, killed: %d", ran("nft list table inet x"), ran("wg show"))
	}
}

// What a read request runs changes nothing, so it drops nothing either.
func TestAReadRequestForgetsNothing(t *testing.T) {
	share, ran := recorded(func(context.Context, string) (string, error) { return "", nil })
	ctx := WithSharedReads(t.Context())
	for range 2 {
		_, _ = share.combined(ctx, "ufw", []string{"status"})
		_, _ = share.combined(ctx, "fail2ban-client", []string{"status"})
	}
	if ran("ufw status") != 1 || ran("fail2ban-client status") != 2 {
		t.Fatalf("ufw %d, fail2ban %d", ran("ufw status"), ran("fail2ban-client status"))
	}
	_, _ = share.combined(t.Context(), "nft", []string{"-t", "-j", "list", "table", "inet", "jd_gateway"})
	_, _ = share.combined(ctx, "ufw", []string{"status"})
	if ran("ufw status") != 1 {
		t.Fatal("sampling gateway counters discarded unrelated answers")
	}
	_, _ = share.combined(t.Context(), "fail2ban-client", []string{"reload"})
	_, _ = share.combined(ctx, "ufw", []string{"status"})
	if ran("ufw status") != 2 {
		t.Fatal("a command from elsewhere left the answer standing")
	}
}

func TestWhatIsSharedIsAQuestion(t *testing.T) {
	for line, shared := range map[string]bool{
		"ip -j addr show":                              true,
		"ip -j -6 route get 2001:db8::1":               true,
		"ip -n blue -j addr show":                      true,
		"ip -j -d -s link show":                        false, // counters
		"ip route add default via 192.0.2.1":           false,
		"ip netns exec blue true":                      false,
		"ip monitor all":                               false,
		"nsenter --target 7 --net -- ip -j addr show":  true,
		"nsenter --target 7 --net -- ip link del x":    false,
		"nsenter --target 7 --net":                     false,
		"ip -batch changes":                            false,
		"wg show all dump":                             true,
		"wg set wg0 peer x remove":                     false,
		"ufw status numbered":                          true,
		"ufw app info OpenSSH":                         true,
		"ufw app update --add-new all":                 false,
		"ufw --force enable":                           false,
		"ufw allow 22/tcp":                             false,
		"firewall-cmd --state":                         true,
		"firewall-cmd --permanent --zone=x --list-all": true,
		"firewall-cmd --permanent --add-port=80/tcp":   false,
		"firewall-cmd --reload":                        false,
		"iptables -S DOCKER-USER":                      true,
		"iptables -L ufw-user-input -n":                true,
		"iptables -L -v -n":                            false,
		"iptables -I INPUT 1 -j DROP":                  false,
		"nft -t -j list ruleset":                       true,
		"nft -t -j list table inet jd_gateway":         false,
		"nft -j list table inet jd_gateway":            false,
		"nft list counters":                            false,
		"nft -f /tmp/rules":                            false,
		"nft delete table inet x":                      false,
		"nft reset counters":                           false,
		"ss -Htnp state established":                   true,
		"ss -tinpH state established":                  false,
		"ss -H -l -t -u -n":                            true,
		"ss -K dst 192.0.2.1":                          false,
		"sysctl -n net.ipv4.ip_forward":                true,
		"sysctl -w net.ipv4.ip_forward=1":              false,
		"sysctl net.ipv4.ip_forward=1":                 false,
		"sysctl --system":                              false,
		"systemctl is-active ssh.socket":               true,
		"systemctl restart ssh":                        false,
		"systemctl daemon-reload":                      false,
		"sshd -T":                                      true,
		"sshd -t":                                      false,
		"tailscale status --json":                      true,
		"tailscale set --accept-routes":                false,
		"resolvectl flush-caches":                      false,
		"apt-get -s upgrade":                           false,
		"nginx -V":                                     true,
		"nginx -T":                                     true,
		"nginx -T -c /tmp/trial.conf":                  false,
		"nginx -t":                                     false,
		"nginx -s reload":                              false,
		"who -u":                                       true,
		"loginctl show-session --no-pager -p Id 3":     true,
		"loginctl terminate-session 3":                 false,
	} {
		parts := strings.Fields(line)
		if got := sharedRead(parts[0], parts[1:]); got != shared {
			t.Errorf("%s: shared %t", line, got)
		}
	}
}

// The same words asked with another environment, on the other side, or with the
// outputs told apart are another question.
func TestOnlyTheSameQuestionIsShared(t *testing.T) {
	share, ran := recorded(func(context.Context, string) (string, error) { return "", nil })
	ctx := WithSharedReads(t.Context())
	for _, r := range []Read{
		{Name: "systemctl", Args: []string{"show", "a.service"}},
		{Name: "systemctl", Args: []string{"show", "a.service"}, merged: true},
		{Name: "systemctl", Args: []string{"show", "a.service"}, Near: true},
		{Name: "systemctl", Args: []string{"show", "a.service"}, Env: []string{"TZ=UTC"}},
	} {
		for range 2 {
			_, _, _ = share.ask(ctx, r)
		}
	}
	if n := ran("systemctl show a.service"); n != 4 {
		t.Fatalf("four questions asked twice ran %d times", n)
	}
}

func TestAReadKeepsItsOutputsApart(t *testing.T) {
	out, errOut, err := Read{Near: true, Name: "sh", Args: []string{"-c", `echo "$JD_ASKED"; echo no >&2; exit 3`}, Env: []string{"JD_ASKED=yes"}}.Run(t.Context())
	var exit *exec.ExitError
	if out != "yes\n" || errOut != "no\n" || !errors.As(err, &exit) || exit.ExitCode() != 3 {
		t.Fatalf("%q, %q, %v", out, errOut, err)
	}
}
