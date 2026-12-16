package accountlink

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"time"
)

// A kind set per link (hub-link-protocol.md 7.6). The nine kinds of protocol 1
// are the engine's own and every link runs them. One instance may run more:
// the kinds it is given in Options.Kinds, which only that instance knows. The
// account link is given none, so a kind of protocol 2 that reaches it, however
// well signed, is refused at step 10 as a kind it does not run (security
// invariants 12 and 17).

// Kind is one command kind an instance runs beside the nine of protocol 1.
type Kind struct {
	// Name is the kind as the peer sends it: "packages.upgrade".
	Name string
	// Scope is the least scope that runs it (step 11).
	Scope Scope
	// Capability, when set, must be on as well (step 11a): a kind whose
	// capability is off is refused with the reason capability_off.
	Capability string
	// Parse is step 12: exactly the keys the kind takes and the shape of each
	// value. What it returns is handed to Run and Target. An error is a
	// refusal with the reason invalid.
	Parse func(args map[string]any) (any, error)
	// Run does the work, under the 10-minute limit of a command. Its error
	// is a failure, unless it is a refusal (Refuse, RefuseWith); a reason
	// travels with either (RefuseWith, FailWith).
	Run func(ctx context.Context, c CommandContext, args any) (Answer, error)
	// Target is the audit entry's target: a job, a user, a key. Nil leaves it
	// empty.
	Target func(args any) string
	// AuditAction overrides the default action with a build-defined name.
	AuditAction string
	// SensitiveArgs omits even malformed or unsigned arguments from audit.
	SensitiveArgs bool
	// LargeData lets a result's data use 48 KiB rather than 8 (section 7.3.1).
	LargeData bool
}

// CommandContext is what a kind's Run knows of the command it runs.
type CommandContext struct {
	// ID is the command's id, which a long kind's job is keyed by.
	ID   string
	Kind string
	// Actor names who asked, for the records the dashboard's services keep,
	// and is the key the destructive budget is spent under: "hub:<hub name>".
	Actor string
	// IssuedBy is who the peer says asked. Recorded, never trusted.
	IssuedBy string
	// ServerID is the link's server id, and Scope the scope held now.
	ServerID string
	LinkedAt time.Time
	Scope    Scope
	// Received is when the command arrived, on the protocol's clock.
	Received time.Time
}

// Answer is what a kind's Run reports: output for a person, and data for
// the peer (section 7.3.1). Data travels as the result's "data" object: strings,
// integers, booleans, objects and arrays, never a float or a null.
type Answer struct {
	Output string
	Data   map[string]any
}

// The words of data.reason (hub-link-protocol.md 7.3.2). The list is closed: the
// peer acts on the word, and shows the sentence in error.
const (
	ReasonCapabilityOff = "capability_off"
	ReasonNotSupported  = "not_supported"
	ReasonNotFound      = "not_found"
	ReasonBusy          = "busy"
	ReasonInvalid       = "invalid"
	ReasonUnsafe        = "unsafe"
	ReasonTooLarge      = "too_large"
	ReasonBudget        = "budget"
)

var reasons = map[string]bool{
	ReasonCapabilityOff: true, ReasonNotSupported: true, ReasonNotFound: true, ReasonBusy: true,
	ReasonInvalid: true, ReasonUnsafe: true, ReasonTooLarge: true, ReasonBudget: true,
}

// KnownReason reports whether word is one of the closed list's.
func KnownReason(word string) bool { return reasons[word] }

// RefuseWith is a refusal that says why in a word: the result is refused,
// with data.reason and the sentence as its error.
func RefuseWith(reason, format string, a ...any) error {
	return refusal{reason: fmt.Sprintf(format, a...), word: checkedReason(reason)}
}

// FailWith is a failure that says why in a word: the result is failed, with
// data.reason and the sentence as its error.
func FailWith(reason, format string, a ...any) error {
	return &reasoned{msg: fmt.Sprintf(format, a...), word: checkedReason(reason)}
}

// checkedReason keeps a word only if it is the list's: a word the peer does
// not know is worse than none, which it reads as a failure like any other.
func checkedReason(word string) string {
	if reasons[word] {
		return word
	}
	return ""
}

// reasoned is a failure with a word.
type reasoned struct{ msg, word string }

func (r *reasoned) Error() string { return r.msg }

// ReasonOf is the word an error carries, or "" for none.
func ReasonOf(err error) string {
	var ref refusal
	if errors.As(err, &ref) {
		return ref.word
	}
	var r *reasoned
	if errors.As(err, &r) {
		return r.word
	}
	return ""
}

// CapabilitySource is how an instance's kinds find out whether their
// capability is on (step 11a). It is read for every command that names one.
type CapabilitySource interface {
	// On reports whether the capability name is on now.
	On(ctx context.Context, name string) (bool, error)
	// Words is what the switch says, for the refusal's sentence.
	Words(name string) string
}

// Size limits of a result (hub-link-protocol.md 7.3.1): the body under 60 KiB,
// inside the peer's 64; data at most 8 KiB, or 48 for a kind that says so.
const (
	maxResultBody   = 60 << 10
	maxData         = 8 << 10
	maxLargeData    = 48 << 10
	maxResultOutput = 8 << 10
	maxResultError  = 1000
	maxCommandKind  = 64
)

// EncodeData renders data in the value set a result's data takes: an object
// of strings, integers, booleans, objects and arrays. A float, a null, or an
// integer outside ±(2^53 − 1) is an error: no peer could be trusted to read
// it back the same way. Within, it is at most limit bytes.
func EncodeData(data map[string]any, limit int) (json.RawMessage, error) {
	if len(data) == 0 {
		return nil, nil
	}
	raw, err := json.Marshal(data)
	if err != nil {
		return nil, err
	}
	d := json.NewDecoder(bytes.NewReader(raw))
	d.UseNumber()
	var v any
	if err := d.Decode(&v); err != nil {
		return nil, err
	}
	if _, err := d.Token(); err != io.EOF {
		return nil, errors.New("data has trailing content")
	}
	if err := checkDataValue(v, 0); err != nil {
		return nil, err
	}
	if len(raw) > limit {
		return nil, fmt.Errorf("the answer is %d bytes, above the %d a result's data may hold", len(raw), limit)
	}
	return raw, nil
}

func checkDataValue(v any, depth int) error {
	if depth > 8 {
		return errors.New("data is nested too deeply")
	}
	switch t := v.(type) {
	case map[string]any:
		for _, child := range t {
			if err := checkDataValue(child, depth+1); err != nil {
				return err
			}
		}
	case []any:
		for _, child := range t {
			if err := checkDataValue(child, depth+1); err != nil {
				return err
			}
		}
	case string, bool:
	case json.Number:
		if !integerLiteral.MatchString(t.String()) {
			return fmt.Errorf("%s is not an integer, and data holds no fractions", t)
		}
		n, err := t.Int64()
		if err != nil || n > maxSafeInt || n < -maxSafeInt {
			return fmt.Errorf("%s is outside the range data may hold", t)
		}
	case nil:
		return errors.New("data holds no null: an absent key says not known")
	default:
		return fmt.Errorf("%T is not a value data may hold", v)
	}
	return nil
}

// extraKind is the instance's own kind of that name, if it has one.
func (s *Service) extraKind(name string) (Kind, bool) {
	k, ok := s.kinds[name]
	return k, ok
}

// requiredScope is RequiredScope over this instance's kind set: the nine of
// protocol 1 and its own.
func (s *Service) requiredScope(kind string) (Scope, bool) {
	if need, ok := RequiredScope(kind); ok {
		return need, true
	}
	if k, ok := s.extraKind(kind); ok {
		return k.Scope, true
	}
	return "", false
}

// HasKind reports whether this instance runs kind: one of protocol 1's, or one
// it was given.
func (s *Service) HasKind(kind string) bool {
	_, ok := s.requiredScope(kind)
	return ok
}

// indexKinds checks an instance's own kinds once, when it is made. A kind with
// no name, no scope, no Parse or no Run, one that shadows a kind of protocol 1
// or another of its own, is a mistake in the build, not something to run.
func indexKinds(kinds []Kind) map[string]Kind {
	out := map[string]Kind{}
	for _, k := range kinds {
		switch {
		case k.Name == "" || len(k.Name) > maxCommandKind:
			panic("accountlink: a kind needs a name of 1 to 64 characters")
		case k.Parse == nil || k.Run == nil:
			panic("accountlink: kind " + k.Name + " has no Parse or no Run")
		case k.Scope.rank() == 0:
			panic("accountlink: kind " + k.Name + " has no scope")
		}
		if _, v1 := kindScope[k.Name]; v1 {
			panic("accountlink: kind " + k.Name + " is one of protocol 1's")
		}
		if _, dup := out[k.Name]; dup {
			panic("accountlink: kind " + k.Name + " is given twice")
		}
		out[k.Name] = k
	}
	return out
}

// capabilityCheck is step 11a for a kind that names a capability: on, or a
// refusal with capability_off and the switch's words.
func (s *Service) capabilityCheck(ctx context.Context, k Kind) error {
	if k.Capability == "" {
		return nil
	}
	if s.capabilities == nil {
		return RefuseWith(ReasonCapabilityOff, "%s is turned off on this server", k.Name)
	}
	on, err := s.capabilities.On(ctx, k.Capability)
	if err != nil {
		return fmt.Errorf("read whether %s is on: %w", k.Capability, err)
	}
	if !on {
		return RefuseWith(ReasonCapabilityOff, "%s is turned off on this server; turn on \"%s\" in Settings, Hub",
			k.Name, s.capabilities.Words(k.Capability))
	}
	return nil
}
