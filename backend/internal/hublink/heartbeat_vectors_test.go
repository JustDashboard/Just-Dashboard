package hublink

import (
	"bytes"
	"encoding/json"
	"os"
	"reflect"
	"testing"
	"unicode"
	"unicode/utf8"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
)

// The heartbeatBodies vectors (hub-link-protocol.md section 12): a body as a
// dashboard sends it, and what a hub keeps of it after the rules of 5.3. The
// hub decodes these bodies and this dashboard only writes them, so the two
// tests here are the two halves a dashboard can hold: the stored forms follow
// from the rules as this repository's text states them (a second reading of
// 5.3, beside the hub's own decoder), and the fleet fields this dashboard
// really sends are, byte for byte, the ones the vectors carry.

type heartbeatBodyCase struct {
	Name, Scope, Body string
	Stored            json.RawMessage
}

func loadHeartbeatBodies(t *testing.T) []heartbeatBodyCase {
	t.Helper()
	raw, err := os.ReadFile("../../../docs/internal/backend/hub-link-vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var v struct {
		HeartbeatBodies []heartbeatBodyCase
	}
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	if len(v.HeartbeatBodies) == 0 {
		t.Fatal("the vectors file carries no heartbeatBodies")
	}
	return v.HeartbeatBodies
}

func heartbeatCase(t *testing.T, name string) heartbeatBodyCase {
	t.Helper()
	for _, c := range loadHeartbeatBodies(t) {
		if c.Name == name {
			return c
		}
	}
	t.Fatalf("the vectors file has no heartbeat body named %q", name)
	return heartbeatBodyCase{}
}

// decodeNumbers reads JSON keeping every number as its text, so an integer is
// told from a fraction and nothing is rounded.
func decodeNumbers(t *testing.T, raw []byte) map[string]any {
	t.Helper()
	d := json.NewDecoder(bytes.NewReader(raw))
	d.UseNumber()
	var v map[string]any
	if err := d.Decode(&v); err != nil {
		t.Fatal(err)
	}
	return v
}

const maxSafe = int64(1<<53 - 1)

// ruleInt is a 5.3 integer between lo and hi.
func ruleInt(v any, lo, hi int64) bool {
	n, ok := v.(json.Number)
	if !ok || !plainInteger.MatchString(n.String()) {
		return false
	}
	i, err := n.Int64()
	return err == nil && i >= lo && i <= hi
}

// ruleText is the text rule of 5.3 with 1 to max characters.
func ruleText(v any, max int) bool {
	s, ok := v.(string)
	if !ok || !utf8.ValidString(s) {
		return false
	}
	for _, r := range s {
		if unicode.In(r, unicode.Cc, unicode.Cf, unicode.Zl, unicode.Zp) {
			return false
		}
	}
	n := utf8.RuneCountInString(s)
	return n >= 1 && n <= max
}

// storedFleet is 5.3 for the fleet fields of 5.4, written from the text: what
// a hub keeps of a body whose protocol, sentAt and server pass their rules.
func storedFleet(top map[string]any) map[string]any {
	out := map[string]any{"protocol": top["protocol"], "sentAt": top["sentAt"], "server": top["server"]}
	server, _ := top["server"].(map[string]any)

	if o, ok := top["os"].(map[string]any); ok {
		if u, ok := o["updates"].(map[string]any); ok {
			_, reboot := u["rebootRequired"].(bool)
			if ruleInt(u["pending"], 0, maxSafe) && reboot && ruleInt(u["checkedAt"], 1, maxSafe) {
				kept := map[string]any{
					"pending": u["pending"], "rebootRequired": u["rebootRequired"], "checkedAt": u["checkedAt"],
				}
				if ruleInt(u["security"], 0, maxSafe) {
					kept["security"] = u["security"]
				}
				// An os left with nothing is not kept, so os is stored only
				// with its updates.
				out["os"] = map[string]any{"updates": kept}
			}
		}
	}
	if s, ok := top["signins"].(map[string]any); ok {
		if ruleInt(s["successes"], 0, maxSafe) && ruleInt(s["failures"], 0, maxSafe) {
			kept := map[string]any{"successes": s["successes"], "failures": s["failures"]}
			if ruleInt(s["lastFailureAt"], 1, maxSafe) {
				kept["lastFailureAt"] = s["lastFailureAt"]
			}
			out["signins"] = kept
		}
	}
	if server["scope"] == "observe" {
		return out
	}
	if list, ok := top["certificates"].([]any); ok {
		kept := []any{}
		for _, raw := range list {
			c, ok := raw.(map[string]any)
			if !ok || !ruleText(c["name"], 253) || !ruleInt(c["daysLeft"], -100000, 100000) {
				continue
			}
			one := map[string]any{"name": c["name"], "daysLeft": c["daysLeft"]}
			if ruleText(c["issuer"], 128) {
				one["issuer"] = c["issuer"]
			}
			if len(kept) < maxCertificates {
				kept = append(kept, one)
			}
		}
		out["certificates"] = kept
	}
	if list, ok := top["imageScans"].([]any); ok {
		kept := []any{}
		for _, raw := range list {
			s, ok := raw.(map[string]any)
			if !ok || !ruleText(s["deployment"], 128) || !ruleText(s["environment"], 128) ||
				!ruleInt(s["critical"], 0, maxSafe) || !ruleInt(s["high"], 0, maxSafe) ||
				!ruleInt(s["scannedAt"], 1, maxSafe) {
				continue
			}
			if len(kept) < maxImageScans {
				kept = append(kept, map[string]any{
					"deployment": s["deployment"], "environment": s["environment"],
					"critical": s["critical"], "high": s["high"], "scannedAt": s["scannedAt"],
				})
			}
		}
		out["imageScans"] = kept
	}
	return out
}

func TestVectorHeartbeatBodiesAreStoredAsTheRulesSay(t *testing.T) {
	for _, c := range loadHeartbeatBodies(t) {
		top := decodeNumbers(t, []byte(c.Body))
		server, _ := top["server"].(map[string]any)
		if server["scope"] != c.Scope {
			t.Errorf("%s: scope %q is not the body's server.scope %v", c.Name, c.Scope, server["scope"])
		}
		want := decodeNumbers(t, c.Stored)
		if got := storedFleet(top); !reflect.DeepEqual(got, want) {
			gotJSON, _ := json.Marshal(got)
			t.Errorf("%s:\n the rules keep %s\n the vector    %s", c.Name, gotJSON, c.Stored)
		}
		// The cases are about the fleet fields: nothing else in a body may
		// need a rule this test does not hold.
		for k := range top {
			switch k {
			case "protocol", "sentAt", "server", "os", "signins", "certificates", "imageScans":
			default:
				t.Errorf("%s: the body carries %q, which this test has no rule for", c.Name, k)
			}
		}
	}
}

// The fleet fields a linked dashboard sends are the vectors' own, at both
// scopes: what the hub's tests decode is what this code writes.
func TestVectorFleetFieldsAreWhatThisDashboardSends(t *testing.T) {
	sent := func(name string) map[string]json.RawMessage {
		var body map[string]json.RawMessage
		if err := json.Unmarshal([]byte(heartbeatCase(t, name).Body), &body); err != nil {
			t.Fatal(err)
		}
		return body
	}
	fleetKeys := []string{"os", "signins", "certificates", "imageScans"}

	e, _ := newFleetLink(t, accountlink.ScopeOperate)
	beat, want := lastBeat(t, e), sent("fleet fields at operate")
	for _, k := range fleetKeys {
		if string(beat[k]) != string(want[k]) {
			t.Errorf("operate sends %s = %s, the vector has %s", k, beat[k], want[k])
		}
	}

	// At observe this dashboard sends what the hub would keep of the vector's
	// body: os and signins, and neither list.
	e, _ = newFleetLink(t, accountlink.ScopeObserve)
	beat = lastBeat(t, e)
	var stored map[string]json.RawMessage
	if err := json.Unmarshal(heartbeatCase(t, "fleet fields at observe").Stored, &stored); err != nil {
		t.Fatal(err)
	}
	for _, k := range fleetKeys {
		var got, kept any
		if beat[k] != nil {
			if err := json.Unmarshal(beat[k], &got); err != nil {
				t.Fatal(err)
			}
		}
		if stored[k] != nil {
			if err := json.Unmarshal(stored[k], &kept); err != nil {
				t.Fatal(err)
			}
		}
		if !reflect.DeepEqual(got, kept) {
			t.Errorf("observe sends %s = %s, the hub keeps %s", k, beat[k], stored[k])
		}
	}

	// What is not known is absent, and "none" is an empty list.
	plain := sent("os.updates without security")
	if got, _ := json.Marshal(map[string]any{"updates": &OSUpdates{Pending: 3, CheckedAt: vectorNow}}); string(got) != string(plain["os"]) {
		t.Errorf("os without a security count = %s, the vector has %s", got, plain["os"])
	}
	if got, _ := json.Marshal(SignInCounts{Successes: 1}); string(got) != string(plain["signins"]) {
		t.Errorf("signins without a failure = %s, the vector has %s", got, plain["signins"])
	}
	none := sent("empty fleet lists")
	certs, scans := fitFleetLists([]CertificateFact{}, []ImageScanFact{})
	gotCerts, _ := json.Marshal(certs)
	gotScans, _ := json.Marshal(scans)
	if string(gotCerts) != string(none["certificates"]) || string(gotScans) != string(none["imageScans"]) {
		t.Errorf("empty lists = %s and %s, the vector has %s and %s", gotCerts, gotScans, none["certificates"], none["imageScans"])
	}
}
