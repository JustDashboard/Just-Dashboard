package netsec

import (
	"context"
	"errors"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
)

// f2bClient is a client that answers alone and in a session, and says how
// often each was started.
type f2bClient struct {
	mu       sync.Mutex
	answers  map[string]string
	alone    []string
	sessions [][]string
	// garbled is a client whose session prints no prompts.
	garbled bool
}

func (c *f2bClient) install(t *testing.T) {
	t.Helper()
	prevRun, prevHas, prevStat, prevSession := run, hasTool, statOnHost, fail2banSession
	t.Cleanup(func() { run, hasTool, statOnHost, fail2banSession = prevRun, prevHas, prevStat, prevSession })
	hasTool = func(string) bool { return true }
	statOnHost = func(string) (os.FileInfo, error) { return nil, nil }
	run = func(_ context.Context, name string, args ...string) (string, error) {
		if name != fail2banClient {
			return "", errors.New("no " + name + " in this test")
		}
		line := strings.Join(args, " ")
		c.mu.Lock()
		defer c.mu.Unlock()
		c.alone = append(c.alone, line)
		if out, ok := c.answers[line]; ok {
			return out, nil
		}
		return "Sorry but the jail '" + args[len(args)-1] + "' does not exist\n", errors.New("exit status 255")
	}
	fail2banSession = func(_ context.Context, lines []string) string {
		c.mu.Lock()
		defer c.mu.Unlock()
		c.sessions = append(c.sessions, lines)
		var out strings.Builder
		out.WriteString("Fail2Ban v1.0.2 reads log file that contains password failure report\nand bans the corresponding IP addresses using firewall rules.\n\n")
		for _, line := range lines {
			if !c.garbled {
				out.WriteString(fail2banPrompt)
			}
			if answer, ok := c.answers[line]; ok {
				out.WriteString(answer)
			} else {
				out.WriteString("Sorry but the jail '" + line + "' does not exist\n")
			}
		}
		if !c.garbled {
			out.WriteString(fail2banPrompt)
		}
		return out.String()
	}
}

func (c *f2bClient) starts() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	n := len(c.alone) + len(c.sessions)
	c.alone, c.sessions = nil, nil
	return n
}

func f2bAnswering(t *testing.T) *f2bClient {
	banned := testdata(t, "fail2ban/debian-12/status-sshd-banned.txt")
	return &f2bClient{answers: map[string]string{
		"--version":                      "Fail2Ban v1.0.2\n",
		"status":                         "Status\n|- Number of jail:\t3\n`- Jail list:\tnginx, recidive, sshd\n",
		"get logtarget":                  testdata(t, "fail2ban/debian-12/get-logtarget.txt"),
		"status sshd":                    banned,
		"status nginx":                   strings.Replace(banned, "jail: sshd", "jail: nginx", 1),
		"status recidive":                strings.Replace(banned, "jail: sshd", "jail: recidive", 1),
		"get sshd bantime":               "600\n",
		"get sshd findtime":              "300\n",
		"get sshd maxretry":              "5\n",
		"get nginx bantime":              "-1\n",
		"get nginx findtime":             "60\n",
		"get nginx maxretry":             "3\n",
		"get recidive bantime":           "604800\n",
		"get recidive findtime":          "86400\n",
		"get recidive maxretry":          "4\n",
		"get sshd banip --with-time":     "203.0.113.9 \t2026-12-11 12:46:38 + 600 = 2026-12-11 12:56:38\n",
		"get nginx banip --with-time":    "2001:db8::7 \t2026-12-11 12:46:39 + -1 = 9999-12-31 23:59:59\n",
		"get recidive banip --with-time": "198.51.100.0/24 \t2026-12-11 12:46:39 + 600 = 2026-12-11 12:56:39\n",
	}}
}

// A poll over three jails starts the client once, and says what it said when
// each question was a start of its own.
func TestAPagesFail2banQuestionsGoToOneClient(t *testing.T) {
	client := f2bAnswering(t)
	client.install(t)
	alone, err := New().Fail2banStatus(t.Context())
	if err != nil || len(alone.Jails) != 3 {
		t.Fatalf("%+v, %v", alone, err)
	}
	if n := client.starts(); n != 15 {
		t.Fatalf("outside a page the client was started %d times", n)
	}

	s, ctx := New(), hostexec.WithSharedReads(t.Context())
	read := func() *Fail2banStatus {
		s.f2b.at = time.Time{}
		st, err := s.Fail2banStatus(ctx)
		if err != nil {
			t.Fatal(err)
		}
		return st
	}
	same := func(st *Fail2banStatus) {
		t.Helper()
		if st.LogTarget != alone.LogTarget || st.LogTarget == "" || len(st.Jails) != 3 {
			t.Fatalf("%+v", st)
		}
		for i := range st.Jails {
			a, b := alone.Jails[i], st.Jails[i]
			if a.Name != b.Name || a.Error != "" || b.Error != "" || a.BanTime != b.BanTime || a.MaxRetry != b.MaxRetry || a.FindTime != b.FindTime ||
				a.CurrentlyBan != b.CurrentlyBan || !slices.Equal(a.BannedIPs, b.BannedIPs) || !slices.Equal(a.FileList, b.FileList) {
				t.Fatalf("alone %+v\ntogether %+v", a, b)
			}
		}
	}
	same(read())
	// The version, the list of jails, and everything about them.
	if n := client.starts(); n != 3 {
		t.Fatalf("the first look started the client %d times", n)
	}
	same(read())
	if n := client.starts(); n != 1 {
		t.Fatalf("a poll started the client %d times", n)
	}
	times := s.Fail2banBanTimes(ctx, []string{"nginx", "recidive", "sshd"})
	if n := client.starts(); n != 1 || !times["nginx"]["2001:db8::7"].Permanent || times["recidive"]["198.51.100.0/24"].Until.IsZero() || len(times) != 3 {
		t.Fatalf("%d starts for %+v", n, times)
	}

	// A jail that has gone and one that has come.
	client.answers["status"] = "Status\n|- Number of jail:\t2\n`- Jail list:\tpostfix, sshd\n"
	client.answers["status postfix"] = strings.Replace(client.answers["status sshd"], "jail: sshd", "jail: postfix", 1)
	delete(client.answers, "status nginx")
	st := read()
	if len(st.Jails) != 2 || st.Jails[0].Name != "postfix" || st.Jails[0].CurrentlyBan != st.Jails[1].CurrentlyBan {
		t.Fatalf("%+v", st.Jails)
	}
	// One that will not report keeps the client's own words.
	delete(client.answers, "status postfix")
	st = read()
	if len(st.Jails) != 2 || !strings.Contains(st.Jails[0].Error, "does not exist") || st.Jails[1].Error != "" {
		t.Fatalf("%+v", st.Jails)
	}
}

func TestAClientWithoutASessionIsAskedOneByOne(t *testing.T) {
	client := f2bAnswering(t)
	client.garbled = true
	client.install(t)
	st, err := New().Fail2banStatus(hostexec.WithSharedReads(t.Context()))
	if err != nil || len(st.Jails) != 3 || st.Jails[2].BanTime != 600 || st.LogTarget == "" {
		t.Fatalf("%+v, %v", st, err)
	}
}

func TestOnlyWhatFail2banPrintsIsAnAnswer(t *testing.T) {
	for _, c := range []struct {
		question, out string
		want          bool
	}{
		{"status", "Status\n|- Number of jail:\t0\n`- Jail list:\t\n", true},
		{"status", "", false},
		{"status sshd", "Status for the jail: sshd\n|- Filter\n", true},
		{"status sshd", "Status for the jail: sshd-ddos\n", false},
		{"status sshd", "Sorry but the jail 'sshd' does not exist\n", false},
		{"get logtarget", "Current logging target is:\n`- SYSTEMD-JOURNAL\n", true},
		{"get sshd bantime", "-1\n", true},
		{"get sshd bantime", "\n", false},
		{"get sshd bantime", "Sorry but the jail 'sshd' does not exist\n", false},
		{"get sshd banip --with-time", "203.0.113.9 \t2026-12-11 12:46:38 + 600 = 2026-12-11 12:56:38\n", true},
		{"get sshd banip --with-time", "\n", false},
		{"get sshd banip --with-time", "Sorry but the jail 'sshd' does not exist\n", false},
	} {
		if got := isAnswer(c.question, c.out); got != c.want {
			t.Errorf("%s: %q is an answer: %t", c.question, c.out, got)
		}
	}
}

// A ban or a new policy made while a page is reading forgets what was
// remembered before that reading is over: it says what was so before the
// change, and is not remembered after it, the numbers for minutes.
func TestAFail2banReadingAChangeOvertookIsNotRemembered(t *testing.T) {
	client := f2bAnswering(t)
	client.install(t)
	s := New()
	answer := run
	// overtake makes a change once the client has answered line.
	overtake := func(line string, answers map[string]string) {
		changed := false
		run = func(ctx context.Context, name string, args ...string) (string, error) {
			out, err := answer(ctx, name, args...)
			if strings.Join(args, " ") == line && !changed {
				changed = true
				client.mu.Lock()
				for question, now := range answers {
					client.answers[question] = now
				}
				client.mu.Unlock()
				s.forgetFail2ban("sshd")
			}
			return out, err
		}
	}
	sshd := func() Jail {
		t.Helper()
		st, err := s.Fail2banStatus(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		i := slices.IndexFunc(st.Jails, func(j Jail) bool { return j.Name == "sshd" })
		if i < 0 {
			t.Fatalf("%+v", st)
		}
		return st.Jails[i]
	}
	overtake("get sshd maxretry", map[string]string{"get sshd bantime": "3600\n", "status sshd": "Status for the jail: sshd\n`- Actions\n   `- Currently banned:\t0\n"})
	if j := sshd(); j.BanTime != 600 || j.CurrentlyBan == 0 {
		t.Fatalf("the reading itself: %+v", j)
	}
	if j := sshd(); j.BanTime != 3600 || j.CurrentlyBan != 0 {
		t.Fatalf("after the change: banned %d for %d s", j.CurrentlyBan, j.BanTime)
	}

	overtake("get sshd banip --with-time", map[string]string{"get sshd banip --with-time": ""})
	if times := s.Fail2banBanTimes(t.Context(), []string{"sshd"}); len(times["sshd"]) != 1 {
		t.Fatalf("the reading itself: %v", times)
	}
	if times := s.Fail2banBanTimes(t.Context(), []string{"sshd"}); len(times["sshd"]) != 0 {
		t.Fatalf("after the release: %v", times)
	}
}
