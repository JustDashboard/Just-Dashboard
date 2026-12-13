package netsec

import (
	"net/netip"
	"slices"
	"strconv"
	"strings"
)

// The Match order rule asks of two swapped blocks whether one connection can
// match both. Criteria are a conjunction, so the blocks cannot both match
// when any criterion both carry cannot hold for one connection in both. Each
// is read the way servconf.c's match_cfg_line tests it (OpenSSH 10.0p1):
//
//   - User and Host are pattern lists of one value per connection (the
//     account; the client's name, or its address without UseDNS). Host is
//     compared in lower case (match_hostname). Lists of plain names that
//     share none cannot both hold.
//   - Address and LocalAddress are addr_match_list lists: an address matches
//     a positive CIDR or address entry and no negated (!) one. Two lists
//     cannot both hold when every overlap of a positive entry of each (the
//     narrower of the two, as CIDR ranges nest) lies inside one negated entry
//     of either.
//   - LocalPort is one port number (a2port; sshd has no port lists here).
//   - Group is never read as disjoint: one account is in many groups, so
//     `Match Group a` and `Match Group b` both hold for an account in both.
//
// Anything else, or a form not read here (a wildcard, a negated name, a
// quoted or escaped word, a repeated criterion, an IPv4-mapped or zoned
// address, a list past its bound), says nothing, and the blocks count as
// able to meet: a refusal, never a missed swap.

// matchUserLimit bounds the names one list is read for; a longer list is
// taken to match anybody, so a pair costs a bounded number of lookups.
const matchUserLimit = 64

// matchAddressLimit bounds the entries of one Address or LocalAddress list.
// A pair of lists costs at most limit² overlap checks, each against at most
// 2·limit negated entries, so the worst pairing stays well under a second.
const matchAddressLimit = 8

// matchReading is what the order rule needs of one block: the keywords it
// sets that go by their first value, and what it limits a connection to,
// with names as sorted sets of ids shared by the blocks compared.
type matchReading struct {
	firstWins []int
	// cut says Keys did not hold every keyword, so any could be shared.
	cut bool
	// users and hosts are the plain names the block is limited to, each set
	// only when known.
	users, hosts []int
	usersKnown   bool
	hostsKnown   bool
	addrs        addressList
	laddrs       addressList
	port         int
	portKnown    bool
}

// addressList is an Address or LocalAddress criterion read as prefixes.
type addressList struct {
	pos, neg []netip.Prefix
	known    bool
}

// matchCriteria is a block's criteria as read, before names become ids.
type matchCriteria struct {
	users, hosts  []string
	usersKnown    bool
	hostsKnown    bool
	addrs, laddrs addressList
	port          int
	portKnown     bool
}

// parseMatchCriteria reads a Match line's criteria as sshd's keyword and
// value pairs. ok is false for a keyword not known here, or one missing its
// value: the block then says nothing about whom it matches.
func parseMatchCriteria(criteria string) (c matchCriteria, ok bool) {
	fields := strings.Fields(criteria)
	seen := map[string]int{}
	for i := 0; i < len(fields); i++ {
		kind := strings.ToLower(fields[i])
		switch kind {
		case "all", "invalid-user":
			continue
		case "user", "group", "host", "address", "localaddress", "localport", "rdomain":
		default:
			return matchCriteria{}, false
		}
		if i+1 >= len(fields) {
			return matchCriteria{}, false
		}
		i++
		value := fields[i]
		seen[kind]++
		if seen[kind] > 1 {
			// Read twice, the block holds where both do; one reading would
			// still be sound, but neither is kept, for simplicity.
			switch kind {
			case "user":
				c.users, c.usersKnown = nil, false
			case "host":
				c.hosts, c.hostsKnown = nil, false
			case "address":
				c.addrs = addressList{}
			case "localaddress":
				c.laddrs = addressList{}
			case "localport":
				c.portKnown = false
			}
			continue
		}
		switch kind {
		case "user":
			c.users, c.usersKnown = plainNames(value, false)
		case "host":
			c.hosts, c.hostsKnown = plainNames(value, true)
		case "address":
			c.addrs = readAddressList(value)
		case "localaddress":
			c.laddrs = readAddressList(value)
		case "localport":
			if n, err := strconv.Atoi(value); err == nil && n > 0 && n <= 65535 && strconv.Itoa(n) == value {
				c.port, c.portKnown = n, true
			}
		}
	}
	return c, true
}

// plainNames is a pattern list of plain names, or not known: a wildcard, a
// negation, an empty entry, a quote, an escape or a comment reads as anybody,
// and so does a list past matchUserLimit.
func plainNames(list string, lower bool) ([]string, bool) {
	var names []string
	for _, n := range strings.Split(list, ",") {
		if n == "" || strings.ContainsAny(n, "*?!\"'\\#") {
			return nil, false
		}
		if lower {
			n = strings.ToLower(n)
		}
		names = append(names, n)
		if len(names) > matchUserLimit {
			return nil, false
		}
	}
	return names, len(names) > 0
}

// readAddressList reads an addr_match_list list. A negated entry not read as
// a prefix is left out: leaving out a negation only widens what the list is
// taken to match. A positive one not read makes the list unknown.
func readAddressList(list string) addressList {
	var l addressList
	entries := strings.Split(list, ",")
	if len(entries) > matchAddressLimit {
		return addressList{}
	}
	for _, e := range entries {
		neg := strings.HasPrefix(e, "!")
		p, ok := matchPrefix(strings.TrimPrefix(e, "!"))
		switch {
		case neg && ok:
			l.neg = append(l.neg, p)
		case neg:
		case !ok:
			return addressList{}
		default:
			l.pos = append(l.pos, p)
		}
	}
	l.known = len(l.pos) > 0
	return l
}

// matchPrefix reads one entry as addr_pton_cidr does: an address, or a
// network whose host bits are clear (sshd refuses one that sets them).
func matchPrefix(s string) (netip.Prefix, bool) {
	if strings.ContainsAny(s, "\"'\\#%") {
		return netip.Prefix{}, false
	}
	var p netip.Prefix
	if strings.Contains(s, "/") {
		var err error
		if p, err = netip.ParsePrefix(s); err != nil || p != p.Masked() {
			return netip.Prefix{}, false
		}
	} else {
		a, err := netip.ParseAddr(s)
		if err != nil {
			return netip.Prefix{}, false
		}
		p = netip.PrefixFrom(a, a.BitLen())
	}
	if p.Addr().Is4In6() {
		// sshd compares a mapped client as IPv4; whether a mapped entry
		// meets an IPv4 one is not read here.
		return netip.Prefix{}, false
	}
	return p, true
}

// addressesDisjoint says no address matches both lists: every overlap of
// their positive entries lies inside one negated entry of either. Two CIDR
// ranges overlap only by one containing the other, so the overlap is the
// narrower. An overlap covered only by several negations together counts as
// shared.
func addressesDisjoint(a, b addressList) bool {
	for _, x := range a.pos {
		for _, y := range b.pos {
			if !x.Overlaps(y) {
				continue
			}
			inner := x
			if y.Bits() > x.Bits() {
				inner = y
			}
			if !coveredBy(inner, a.neg) && !coveredBy(inner, b.neg) {
				return false
			}
		}
	}
	return true
}

func coveredBy(p netip.Prefix, negs []netip.Prefix) bool {
	for _, n := range negs {
		if n.Bits() <= p.Bits() && n.Contains(p.Addr()) {
			return true
		}
	}
	return false
}

func readMatch(m SSHMatch, ids map[string]int) matchReading {
	id := func(s string) int {
		n, ok := ids[s]
		if !ok {
			n = len(ids)
			ids[s] = n
		}
		return n
	}
	r := matchReading{cut: m.cut}
	for _, k := range m.Keys {
		if !accumulating[k] {
			r.firstWins = append(r.firstWins, id("k "+k))
		}
	}
	slices.Sort(r.firstWins)
	criteria, whole := m.fullCriteria()
	if !whole {
		return r
	}
	c, ok := parseMatchCriteria(criteria)
	if !ok {
		return r
	}
	names := func(list []string, prefix string) []int {
		out := make([]int, 0, len(list))
		for _, n := range list {
			out = append(out, id(prefix+n))
		}
		slices.Sort(out)
		return out
	}
	if c.usersKnown {
		r.users, r.usersKnown = names(c.users, "u "), true
	}
	if c.hostsKnown {
		r.hosts, r.hostsKnown = names(c.hosts, "h "), true
	}
	r.addrs, r.laddrs = c.addrs, c.laddrs
	r.port, r.portKnown = c.port, c.portKnown
	return r
}

// matchesInteract says two blocks' order can matter: they set a keyword that
// goes by its first value, and nothing shows they never match one connection.
func matchesInteract(a, b matchReading) bool {
	if !a.cut && !b.cut && !meet(a.firstWins, b.firstWins) {
		return false
	}
	return !matchesDisjoint(a, b)
}

// matchesDisjoint says no connection matches both blocks: some criterion
// both carry cannot hold for one connection in both.
func matchesDisjoint(a, b matchReading) bool {
	switch {
	case a.usersKnown && b.usersKnown && !meet(a.users, b.users):
		return true
	case a.hostsKnown && b.hostsKnown && !meet(a.hosts, b.hosts):
		return true
	case a.portKnown && b.portKnown && a.port != b.port:
		return true
	case a.addrs.known && b.addrs.known && addressesDisjoint(a.addrs, b.addrs):
		return true
	case a.laddrs.known && b.laddrs.known && addressesDisjoint(a.laddrs, b.laddrs):
		return true
	}
	return false
}

// meet says two sorted sets share a member.
func meet(x, y []int) bool {
	for i, j := 0, 0; i < len(x) && j < len(y); {
		switch {
		case x[i] == y[j]:
			return true
		case x[i] < y[j]:
			i++
		default:
			j++
		}
	}
	return false
}

// matchUsers is the account names a block's one User criterion lists, when
// every one is a plain name (parseMatchCriteria). sshd takes the quotes off a
// quoted name, so `"deploy"` is deploy, and reading it as another name would
// let a swap with a block for deploy through: it reads as anybody.
func matchUsers(criteria string) ([]string, bool) {
	c, ok := parseMatchCriteria(criteria)
	if !ok || !c.usersKnown {
		return nil, false
	}
	return c.users, true
}
