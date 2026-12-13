package netsec

import (
	"sort"
	"strings"
)

// PerSourcePenalties (OpenSSH 9.8 and later) is neither a first-line keyword
// nor one that adds up. servconf.c reads each line's words as sub-keys
// (crash:, authfail:, noauth:, grace-exceeded:, refuseconnection:, max:,
// min:, max-sources4:, max-sources6:, overflow:, overflow6:) and keeps each
// sub-key's first value across every line, so two lines merge. A lone yes or
// no sets whether penalties are on, first line wins, but any sub-key turns
// them on whatever an earlier no said. It is global only: sshd refuses it in
// a Match block. Read as a first-line keyword, a line behind another one
// counted as not in force, so the fold commented out sub-keys sshd was
// using, and a move that changed a later sub-key went unseen.
const penaltiesKey = "persourcepenalties"

// penaltyWord is one word of a PerSourcePenalties line: the sub-key it sets
// and its value, or the switch ("" key) for a lone yes or no.
func penaltyWord(word string) (key, value string) {
	if w := strings.ToLower(word); w == "yes" || w == "no" {
		return "", w
	}
	key, value, ok := strings.Cut(word, ":")
	if !ok {
		// sshd refuses the line; read the word whole so a change to it shows.
		return word, ""
	}
	return key, value
}

// penaltiesDecided is what sshd makes of every PerSourcePenalties line, in
// the order it reads them: each sub-key's first value, and whether penalties
// are on.
func penaltiesDecided(vs []sshValue) string {
	sub := map[string]string{}
	enabled := ""
	for _, v := range vs {
		for _, word := range strings.Fields(v.Value) {
			key, value := penaltyWord(word)
			if key == "" {
				if enabled == "" {
					enabled = value
				}
				continue
			}
			if _, ok := sub[key]; !ok {
				sub[key] = value
			}
		}
	}
	if len(sub) > 0 {
		enabled = "yes"
	}
	parts := []string{"enabled=" + enabled}
	keys := make([]string, 0, len(sub))
	for k := range sub {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		parts = append(parts, k+"="+sub[k])
	}
	return strings.Join(parts, "; ")
}

// penaltiesLineInForce says whether some word of the line at file:line is
// one sshd uses: a sub-key no earlier line set, or a lone yes or no with no
// earlier one and no sub-key anywhere to turn penalties on over it.
func penaltiesLineInForce(vs []sshValue, file string, line int) bool {
	earlier := map[string]bool{}
	switched := false
	anySub := false
	for _, v := range vs {
		for _, word := range strings.Fields(v.Value) {
			if key, _ := penaltyWord(word); key != "" {
				anySub = true
			}
		}
	}
	for _, v := range vs {
		mine := v.File == file && v.Line == line
		for _, word := range strings.Fields(v.Value) {
			key, _ := penaltyWord(word)
			switch {
			case mine && key == "" && !switched && !anySub:
				return true
			case mine && key != "" && !earlier[key]:
				return true
			case key == "":
				switched = true
			default:
				earlier[key] = true
			}
		}
		if mine {
			return false
		}
	}
	return false
}
