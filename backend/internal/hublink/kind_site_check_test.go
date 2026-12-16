package hublink

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/netip"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
)

type siteCheckVectors struct {
	Kind, Scope, Capability, Since string
	Args                           struct {
		Valid []struct {
			Name, Canonical string
			Args            json.RawMessage
		}
		Invalid []struct {
			Name, Field string
			Args        json.RawMessage
		}
	}
	Addresses []struct {
		Address string
		Public  bool
	}
	Expect []struct {
		Expect  string
		Status  int
		Matches bool
	}
	Results []struct {
		Name, Status, Stored, Reason, HubReads string
		Data                                   json.RawMessage
	}
}

func TestSiteCheckVectors(t *testing.T) {
	v := loadP2Vectors(t).Protocol2.SiteCheck
	k := siteCheckKinds(&siteTestHost{}, "test")[0]
	if k.Name != v.Kind || string(k.Scope) != v.Scope || k.Capability != v.Capability ||
		k.LargeData || k.Resume != nil || v.Since != "0.9.23" {
		t.Fatalf("site.check registry does not match the vectors: %+v", k)
	}
	if len(v.Args.Valid) < 4 || len(v.Args.Invalid) < 27 || len(v.Addresses) < 31 || len(v.Expect) < 8 || len(v.Results) < 9 {
		t.Fatal("incomplete site.check vectors")
	}
	decode := func(raw []byte) map[string]any {
		t.Helper()
		var args map[string]any
		d := json.NewDecoder(bytes.NewReader(raw))
		d.UseNumber()
		if err := d.Decode(&args); err != nil {
			t.Fatal(err)
		}
		return args
	}
	for _, c := range v.Args.Valid {
		if _, err := k.Parse(decode(c.Args)); err != nil {
			t.Errorf("%s: %v", c.Name, err)
		}
		if canonical, err := accountlink.CanonicalArgs(c.Args); err != nil || string(canonical) != c.Canonical {
			t.Errorf("%s: canonical = %s, %v", c.Name, canonical, err)
		}
	}
	for _, c := range v.Args.Invalid {
		if _, err := k.Parse(decode(c.Args)); err == nil || !strings.HasPrefix(err.Error(), c.Field) {
			t.Errorf("%s: %v, want a refusal on %q", c.Name, err, c.Field)
		}
	}
	for _, c := range v.Addresses {
		if publicSiteAddress(netip.MustParseAddr(c.Address)) != c.Public {
			t.Errorf("%s: want public %t", c.Address, c.Public)
		}
	}
	for _, c := range v.Expect {
		if siteStatusMatches(c.Expect, c.Status) != c.Matches {
			t.Errorf("%s against %d: want %t", c.Expect, c.Status, c.Matches)
		}
	}
	for _, c := range v.Results {
		data := decode(c.Data)
		stored := make(map[string]any)
		var reason string
		if c.Status == "succeeded" {
			for key, val := range data {
				if siteFieldValid(key, val) {
					stored[key] = val
				}
			}
		} else if c.Status == "refused" {
			reason, _ = data["reason"].(string)
			if !accountlink.KnownReason(reason) {
				t.Errorf("%s: unknown refusal %q", c.Name, reason)
			}
		}
		reading := "none"
		if stored["ok"] == true {
			reading = "up"
		} else if stored["ok"] == false && stored["failure"] != "blocked" {
			reading = "down"
		}
		got, err := json.Marshal(stored)
		if err != nil || string(got) != c.Stored || reason != c.Reason || reading != c.HubReads {
			t.Errorf("%s: hub keeps %s, reason %q, reads %s (%v)", c.Name, got, reason, reading, err)
		}
	}
}

// The hub drops each bad field independently (7.11), even on results
// that this dashboard would never write.
func siteFieldValid(key string, v any) bool {
	var ok bool
	switch key {
	case "ok", "word":
		_, ok = v.(bool)
	case "status":
		_, ok = p2Int(v, 100, 599)
	case "ms":
		_, ok = p2Int(v, 0, 30000)
	case "redirects":
		_, ok = p2Int(v, 0, 5)
	case "certExpiresAt":
		_, ok = p2Int(v, 1, 1<<53-1)
	case "failure":
		switch v {
		case "dns", "connect", "timeout", "tls", "certificate", "blocked", "redirects", "status", "word":
			ok = true
		}
	}
	return ok
}

func TestSiteCheckArgumentBoundaries(t *testing.T) {
	const base = "https://Example.COM.:65535/"
	args := map[string]any{
		"url": base + strings.Repeat("x", 2048-len(base)), "word": strings.Repeat("é", 128),
		"expect": "1xx", "timeout": json.Number("30"), "certValid": false,
	}
	if _, err := parseSiteCheck(args); err != nil {
		t.Fatal(err)
	}
	for field, bad := range map[string][]any{
		"url": {args["url"].(string) + "x", base + "#", base + "a b", base + "\u202e", "http://a.localhost./",
			"http://a.0Xaa./", "http://a.-com/", "https://é.example/", "https://[2606:4700::1111%25eth0]/",
			"http://host:65536/", "http://" + strings.Repeat("a", 64) + ".example/", "http://" + strings.Repeat("a.", 127) + "x"},
		"word":    {strings.Repeat("é", 129), "a\u2029b", "a\u200db", "a\x7fb", false},
		"expect":  {"0xx", "20x", "5999", " 200"},
		"timeout": {json.Number("1.1"), true},
	} {
		good := args[field]
		for _, value := range bad {
			args[field] = value
			if _, err := parseSiteCheck(args); err == nil {
				t.Errorf("accepted %s %v", field, value)
			}
		}
		args[field] = good
	}
}

func TestSiteCheckThroughTheHubLink(t *testing.T) {
	var lookups atomic.Int32
	h := &siteTestHost{
		lookup: func(_ context.Context, name string) ([]netip.Addr, error) {
			lookups.Add(1)
			if name == "unsupported.example" {
				return nil, errors.ErrUnsupported
			}
			return []netip.Addr{netip.MustParseAddr("1.1.1.1"), netip.MustParseAddr("100.100.100.100")}, nil
		},
		dial: func(context.Context, string) (net.Conn, error) {
			t.Error("a blocked request reached the dialer")
			return nil, errors.New("unexpected dial")
		},
	}
	e := newEnv(t, func(o *Options) { o.SiteCheck = h })
	e.link(accountlink.ScopeObserve)
	e.svc.Start(t.Context())
	ctx := t.Context()
	const args = `{"url":"https://unsupported.example/","expect":"2xx","word":"","timeout":10,"certValid":true}`
	const label = "Check public sites for the hub"
	const hint = "This server opens the addresses the hub names, from its own network, and says what it saw. It never opens a private, loopback or tailnet address."
	caps, err := e.svc.capabilityStatus(ctx)
	if err != nil || len(caps) != 1 || caps[0].On || caps[0].Words != label || caps[0].Honest != hint {
		t.Fatalf("switches = %+v (%v)", caps, err)
	}
	if res := send(t, e, ulid(1), KindSiteCheck, args); res.Status != "refused" || !strings.Contains(res.Error, "needs scope operate") {
		t.Fatalf("observe = %+v", res)
	}
	if err := e.svc.SetScope(ctx, accountlink.ScopeOperate); err != nil {
		t.Fatal(err)
	}
	if res := send(t, e, ulid(2), KindSiteCheck, `{}`); res.Status != "refused" || string(res.Data) != `{"reason":"capability_off"}` || !strings.Contains(res.Error, label) {
		t.Fatalf("switch off before parsing = %+v", res)
	}
	if _, err := e.svc.SetCapability(ctx, KindSiteCheck, true, "operator"); err != nil {
		t.Fatal(err)
	}
	beatWith(t, e, "capabilities", `["site.check"]`)
	if res := send(t, e, ulid(3), KindSiteCheck, strings.Replace(args, "unsupported.example", "127.0.0.1", 1)); res.Status != "refused" || string(res.Data) != `{"reason":"invalid"}` {
		t.Fatalf("invalid = %+v", res)
	}
	if res := send(t, e, ulid(4), KindSiteCheck, args); res.Status != "refused" || string(res.Data) != `{"reason":"not_supported"}` {
		t.Fatalf("unsupported = %+v", res)
	}
	for _, c := range loadP2Vectors(t).Protocol2.CommandSignatures {
		if c.Kind != KindSiteCheck || c.Scope != "operate" {
			continue
		}
		e.hub.queueCommands(accountlink.Command{
			ID: c.CommandID, Kind: c.Kind, Args: []byte(c.Args), IssuedBy: "owner", IssuedAt: c.ExpiresAt - 120,
			ExpiresAt: c.ExpiresAt, Kid: c.Kid, Signature: c.Signature,
		})
		waitFor(t, "signed site.check", func() bool { _, ok := e.hub.result(c.CommandID); return ok })
		res, _ := e.hub.result(c.CommandID)
		if res.Status != "succeeded" || string(res.Data) != `{"failure":"blocked","ok":false,"redirects":0}` || res.Error != "" {
			t.Fatalf("signed check = %+v, %s", res, res.Data)
		}
	}
	rows := e.auditRows("hub.command.site.check")
	if lookups.Load() != 2 || len(rows) != 5 || !rows[0].Success || rows[0].Actor != "hub:hub" || rows[0].Target != "xn--caf-dma.example" {
		t.Fatalf("lookups %d, audit %+v", lookups.Load(), rows)
	}
	if _, err := e.svc.SetCapability(ctx, KindSiteCheck, false, "operator"); err != nil {
		t.Fatal(err)
	}
	beatWith(t, e, "capabilities", `[]`)
	if res := send(t, e, ulid(5), KindSiteCheck, args); res.Status != "refused" || string(res.Data) != `{"reason":"capability_off"}` || lookups.Load() != 2 {
		t.Fatalf("turned off again = %+v", res)
	}
}
