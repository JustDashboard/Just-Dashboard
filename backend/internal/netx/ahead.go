package netx

import (
	"context"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
)

// A page's reading is a chain of small questions to ip, ss, nft and wg, and
// each waited for the one before it though none needs its answer. What a
// reading is sure to ask is begun at once here (hostexec.Ahead) and the code
// that asks stays the plain sequence it was. Whatever changes the network asks
// one thing at a time, as before: Ahead begins nothing outside a read request.

// ahead begins the commands given, each as run would run it.
func ahead(ctx context.Context, commands ...[]string) {
	if !hostexec.SharesReads(ctx) {
		return
	}
	questions := make([]hostexec.Read, len(commands))
	for i, c := range commands {
		questions[i] = hostexec.Question(c[0], c[1:]...)
	}
	hostexec.Ahead(ctx, questions...)
}

// aheadOfPath begins what clientPath asks for any client, but for WireGuard's
// dump: it prints private keys, so its answer is not there for who comes later.
func aheadOfPath(ctx context.Context) {
	commands := [][]string{{"tailscale", "status", "--json"}}
	for _, a := range anchorTargets {
		commands = append(commands, append([]string{"ip"}, a.args...))
	}
	ahead(ctx, commands...)
}

// BeginLinks begins what ReadLinks asks, for a handler that has Docker to ask
// first.
func BeginLinks(ctx context.Context) {
	aheadOfPath(ctx)
	ahead(ctx, []string{"ip", "-j", "addr", "show"},
		[]string{"ip", "-j", "route", "show", "default"}, []string{"ip", "-j", "-6", "route", "show", "default"})
}
