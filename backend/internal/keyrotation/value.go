package keyrotation

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"hash"
	"strings"
	"unicode/utf8"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
)

// In the writing pass we record the precise plaintext each new token must
// open to, after substituting its children. In the checking pass we record
// what actually opened. Both walk in postorder and include the entire cell
// in the proof, so even two equal leaves cannot be misplaced.
type finder struct {
	open, seal, reject *auth.Sealer
	proof              hash.Hash
	rows               map[[sha256.Size]byte]int
	count              int
}

type edit struct {
	from, to int
	token    string
}

func applyEdits(s string, edits []edit) string {
	if len(edits) == 0 {
		return s
	}
	var b strings.Builder
	last := 0
	for _, e := range edits {
		b.WriteString(s[last:e.from])
		b.WriteString(e.token)
		last = e.to
	}
	b.WriteString(s[last:])
	return b.String()
}

func (f *finder) visit(s string, depth int) ([]edit, error) {
	// Even an empty plaintext needs a nonce and a tag. Open("") is a
	// convenience for optional fields and must never count as a match.
	if len(s) < 40 {
		return nil, nil
	}
	if depth > 64 {
		return nil, errors.New("too many nested documents to verify safely")
	}
	if f.reject != nil {
		if _, err := f.reject.Open(s); err == nil {
			return nil, errors.New("an old seal survived verification")
		}
	}
	if plain, err := f.open.Open(s); err == nil {
		edits, err := f.visit(plain, depth+1)
		if err != nil {
			return nil, err
		}
		plain = applyEdits(plain, edits)
		digest := sha256.Sum256([]byte(plain))
		f.proof.Write(digest[:])
		f.count++
		if f.seal == nil {
			return nil, nil
		}
		token, err := f.seal.Seal(plain)
		if err != nil {
			return nil, err
		}
		return []edit{{0, len(s), token}}, nil
	}
	if !strings.Contains(s, `"`) || !json.Valid([]byte(s)) {
		return nil, nil
	}
	// Scan the quoted spans of validated JSON, including object keys.
	// Decoding a map would lose duplicate members, formatting and numbers.
	var result []edit
	for i := 0; i < len(s); i++ {
		if s[i] != '"' {
			continue
		}
		from := i + 1
		escaped := false
		for i++; s[i] != '"'; i++ {
			if s[i] == '\\' {
				i++
				escaped = true
			}
		}
		raw := s[from:i]
		if len(raw) < 40 {
			continue
		}
		value := raw
		if escaped {
			if err := json.Unmarshal([]byte(s[from-1:i+1]), &value); err != nil {
				return nil, err
			}
		}
		nested, err := f.visit(value, depth+1)
		if err != nil {
			return nil, err
		}
		// The replacement alphabet (standard base64) needs no escaping,
		// even when this is a JSON document encoded as another string.
		at, decoded := 0, 0
		offset := func(n int) int {
			if !escaped {
				return from + n
			}
			for decoded < n {
				_, size := utf8.DecodeRuneInString(value[decoded:])
				decoded += size
				if raw[at] != '\\' {
					_, size = utf8.DecodeRuneInString(raw[at:])
					at += size
				} else if raw[at+1] != 'u' {
					at += 2
				} else if size == 4 {
					at += 12 // UTF-16 surrogate pair
				} else {
					at += 6
				}
			}
			return from + at
		}
		for _, e := range nested {
			result = append(result, edit{offset(e.from), offset(e.to), e.token})
		}
	}
	return result, nil
}
