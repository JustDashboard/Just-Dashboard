package netsec

import (
	"bytes"
	"context"
	"strings"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
)

// fail2ban-client is a Python program, and starting it is nearly all a
// question costs: a page over four jails started seven of them on every poll.
// The client also takes its questions one a line (`-i`), so a page's are put
// to one of them. What it answers is recognised by its shape, and a question
// it did not answer as expected is asked on its own as before, which is also
// where a refusal gets its words from.
//
// Only questions go this way, and only a read request's. A ban, a release and
// a reload are each one run of the client with their arguments spelled out.

// fail2banPrompt is what the client prints before it reads each line.
const fail2banPrompt = "fail2ban> "

// fail2banSession puts the lines to one client and returns what it printed.
// It is a variable for tests.
var fail2banSession = func(ctx context.Context, lines []string) string {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	cmd := hostexec.CommandOnHost(ctx, fail2banClient, "-i")
	cmd.Stdin = strings.NewReader(strings.Join(lines, "\n") + "\nexit\n")
	var out bytes.Buffer
	cmd.Stdout = &out
	// How it ends says nothing about any one answer.
	_, _ = hostexec.RunGroup(ctx, cmd, 200*time.Millisecond)
	return out.String()
}

// f2bAnswers are the answers of a session by their question.
type f2bAnswers map[string]string

// ask is the answer a session gave, or the client's on its own.
func (a f2bAnswers) ask(ctx context.Context, args ...string) (string, error) {
	if out, ok := a[strings.Join(args, " ")]; ok {
		return out, nil
	}
	return run(ctx, fail2banClient, args...)
}

// together asks what is not answered yet in one session. An answer that is not
// one is left out, for ask to put again.
func (a f2bAnswers) together(ctx context.Context, questions ...string) {
	var lines []string
	for _, q := range questions {
		if _, ok := a[q]; !ok {
			lines = append(lines, q)
		}
	}
	// One question is one start either way.
	if len(lines) < 2 || !hostexec.SharesReads(ctx) {
		return
	}
	for i, out := range splitSession(fail2banSession(ctx, lines), len(lines)) {
		if isAnswer(lines[i], out) {
			a[lines[i]] = out
		}
	}
}

// splitSession is what was printed after each of the first n prompts, or
// nothing where the prompts do not add up to the lines sent.
func splitSession(out string, n int) []string {
	parts := strings.Split(out, fail2banPrompt)
	// A greeting, an answer for each line, and nothing after `exit`.
	if len(parts) != n+2 {
		return nil
	}
	return parts[1 : n+1]
}

// isAnswer says whether out is what the client prints when it has an answer to
// question, and not a refusal.
func isAnswer(question, out string) bool {
	words := strings.Fields(question)
	switch {
	case question == "status":
		return strings.Contains(out, "Jail list:")
	case words[0] == "status":
		return strings.HasPrefix(out, "Status for the jail: "+words[1]+"\n")
	case question == "get logtarget":
		return strings.HasPrefix(out, "Current logging target is:")
	case len(words) == 3:
		value := strings.TrimSpace(out)
		return value != "" && strings.Trim(value, "-0123456789") == ""
	case len(words) == 4 && words[3] == "--with-time":
		// One ban a line, each with an address first. Only jails that hold
		// one are asked about, so nothing at all is no answer.
		bans := 0
		for line := range strings.Lines(out) {
			f := strings.Fields(line)
			if len(f) == 0 {
				continue
			}
			if !IsBanTarget(f[0]) {
				return false
			}
			bans++
		}
		return bans > 0
	}
	return false
}
