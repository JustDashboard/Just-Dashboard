package netsec

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

// The suricata-<distro>-* fixtures were captured from each distribution's own
// Suricata package installed in a throwaway container: `suricata -V`,
// `suricata --dump-config`, `systemctl show -p ExecStart -p EnvironmentFiles
// -p Environment suricata` (the unit file read back as systemd prints it),
// the environment file that unit reads, and a minute of eve.json from
// Suricata capturing on the container's interface with the package's own
// rules or none. Container addresses were replaced with documentation ones.

type suricataDistro struct {
	name       string
	version    string
	envFile    string // the environment file the unit reads, "" where none
	ruleDir    string
	mode       string
	modeSource string
	iface      string // the interface the unit itself names, "" for suricata.yaml's
	ifaceFrom  string
}

var suricataDistros = []suricataDistro{
	// Ubuntu 22.04 loads its rules from /etc/suricata/rules while
	// suricata-update writes /var/lib/suricata/rules.
	{"ubuntu2204", "6.0.4", "", "/etc/suricata/rules", "ids", "the service's command line", "", ""},
	{"ubuntu2404", "7.0.3", "", "/var/lib/suricata/rules", "ids", "the service's command line", "", ""},
	{"ubuntu2604", "8.0.3", "", "/var/lib/suricata/rules", "ids", "the service's command line", "", ""},
	{"debian13", "7.0.10", "", "/var/lib/suricata/rules", "ids", "the service's command line", "", ""},
	// The RHEL family names the interface in OPTIONS of /etc/sysconfig/suricata.
	{"rocky9", "7.0.17", "/etc/sysconfig/suricata", "/var/lib/suricata/rules", "ids", "OPTIONS in /etc/sysconfig/suricata", "eth0", "OPTIONS"},
	{"fedora", "8.0.8", "/etc/sysconfig/suricata", "/var/lib/suricata/rules", "ids", "OPTIONS in /etc/sysconfig/suricata", "eth0", "OPTIONS"},
	// openSUSE puts even -c in SURICATA_OPTIONS.
	{"tumbleweed", "8.0.8", "/etc/sysconfig/suricata", "/var/lib/suricata/rules", "ids", "SURICATA_OPTIONS in /etc/sysconfig/suricata", "eth0", "SURICATA_OPTIONS"},
}

func distroService(t *testing.T, d suricataDistro) suricataService {
	t.Helper()
	env, _ := os.ReadFile(filepath.Join("testdata", "suricata-"+d.name+"-envfile.txt"))
	return parseSuricataService(testdata(t, "suricata-"+d.name+"-show.txt"), func(path string) (string, error) {
		if path == d.envFile && env != nil {
			return string(env), nil
		}
		return "", os.ErrNotExist
	})
}

func TestSuricataReadsEveryDistributionsLayout(t *testing.T) {
	for _, d := range suricataDistros {
		t.Run(d.name, func(t *testing.T) {
			if m := versionRe.FindStringSubmatch(testdata(t, "suricata-"+d.name+"-version.txt")); m == nil || m[1] != d.version {
				t.Fatalf("version = %v", m)
			}
			layout := parseDumpConfig(testdata(t, "suricata-"+d.name+"-dump-config.txt"))
			if layout.Eve != "/var/log/suricata/eve.json" || layout.EveNote != "" {
				t.Fatalf("eve = %q (%s)", layout.Eve, layout.EveNote)
			}
			if layout.RuleDir != d.ruleDir || fmt.Sprint(layout.RuleFiles) != "["+d.ruleDir+"/suricata.rules]" {
				t.Fatalf("rules = %q %v", layout.RuleDir, layout.RuleFiles)
			}
			if fmt.Sprint(layout.AfPacket) != "[eth0]" || layout.AfPacketIPS {
				t.Fatalf("af-packet = %v ips=%v", layout.AfPacket, layout.AfPacketIPS)
			}

			svc := distroService(t, d)
			if !svc.Read || svc.Config != "/etc/suricata/suricata.yaml" || svc.Capture != "af-packet" || svc.Queue {
				t.Fatalf("service = %+v", svc)
			}
			if svc.Iface != d.iface || svc.IfaceVar != d.ifaceFrom || (d.iface != "" && svc.IfaceFile != d.envFile) {
				t.Fatalf("interface %q from %q in %q", svc.Iface, svc.IfaceVar, svc.IfaceFile)
			}
			mode, source, via := suricataModeOf(svc, layout)
			if mode != d.mode || source != d.modeSource || via != "" {
				t.Fatalf("mode %q from %q via %q", mode, source, via)
			}
		})
	}
}

// What the page offers each distribution: where the choice of interface is
// written, and that it is offered at all.
func TestSuricataInterfaceChoiceOnEveryDistribution(t *testing.T) {
	for _, d := range suricataDistros {
		t.Run(d.name, func(t *testing.T) {
			h := newSuricataHost(t)
			h.file("suricata.yaml", testdata(t, "suricata-yaml-afpacket.txt"))
			svc := distroService(t, d)
			svc.Config = suricataYAML
			layout := parseDumpConfig(testdata(t, "suricata-"+d.name+"-dump-config.txt"))
			in := suricataInterfaces(svc, layout, "ids")
			if !in.Editable || fmt.Sprint(in.Configured) != "[eth0]" || len(in.Missing) != 0 || len(in.Down) != 0 {
				t.Fatalf("interfaces = %+v", in)
			}
			want := "suricata.yaml"
			if d.envFile != "" {
				want = d.ifaceFrom + " in " + d.envFile
			}
			if in.Source != want {
				t.Fatalf("source = %q, want %q", in.Source, want)
			}
			// The containers' ends of veth pairs are not offered.
			for _, hi := range in.Host {
				if hi.Kind == "virtual" {
					t.Fatalf("offered %s", hi.Name)
				}
			}
		})
	}
}

// The RHEL family's interface is moved in the environment file, word for
// word, and suricata.yaml is left alone.
func TestPlanSuricataInterfaceRewritesTheEnvironmentFile(t *testing.T) {
	for _, d := range suricataDistros {
		if d.envFile == "" {
			continue
		}
		t.Run(d.name, func(t *testing.T) {
			h := newSuricataHost(t)
			h.file("suricata.yaml", testdata(t, "suricata-yaml-afpacket.txt"))
			env := strings.ReplaceAll(testdata(t, "suricata-"+d.name+"-envfile.txt"), "/etc/suricata/suricata.yaml", suricataYAML)
			h.file("sysconfig-suricata", env)
			envPath := filepath.Join(h.dir, "sysconfig-suricata")
			h.execs = strings.ReplaceAll(testdata(t, "suricata-"+d.name+"-show.txt"), d.envFile, envPath)
			plan, err := New().PlanSuricataInterface(t.Context(), "ens4")
			if err != nil {
				t.Fatal(err)
			}
			if plan.File != envPath || plan.Previous != "eth0" {
				t.Fatalf("plan = %+v", plan)
			}
			before, after := strings.Split(env, "\n"), strings.Split(plan.content, "\n")
			changed := 0
			for i := range before {
				if before[i] != after[i] {
					changed++
					if !strings.Contains(after[i], "-i ens4") || strings.Contains(after[i], "eth0") {
						t.Fatalf("line = %q", after[i])
					}
				}
			}
			if len(before) != len(after) || changed != 1 {
				t.Fatalf("%d lines changed", changed)
			}
			// Applied, it is the environment file that changes.
			calls := longHost(t, h, nil, nil)
			if err := New().ApplySuricataInterface(t.Context(), plan, &recordingLines{}); err != nil {
				t.Fatal(err)
			}
			got, _ := os.ReadFile(envPath)
			if !strings.Contains(string(got), "-i ens4") {
				t.Fatalf("file = %q", got)
			}
			if yaml, _ := os.ReadFile(suricataYAML); string(yaml) != testdata(t, "suricata-yaml-afpacket.txt") {
				t.Fatal("suricata.yaml changed")
			}
			if strings.Join(*calls, "\n") != "suricata -T -c "+suricataYAML+"\nsystemctl restart suricata" {
				t.Fatalf("calls = %q", *calls)
			}
		})
	}
}

// The environment file the unit names behind an absolute link is changed
// where the link leads on the host, as the page read it: before, the plan
// read the path in the dashboard's own filesystem, where the link led
// nowhere, and the rename that writes the file would have put a file in the
// link's place. The link stays a link.
func TestSuricataInterfaceChangeWritesWhereTheHostsLinkLeads(t *testing.T) {
	d := suricataDistros[4]
	h := newSuricataHost(t)
	h.file("suricata.yaml", testdata(t, "suricata-yaml-afpacket.txt"))
	root := t.TempDir()
	prev := hostRoots
	hostRoots = []string{"", root}
	t.Cleanup(func() { hostRoots = prev })
	const named, target = "/etc/jd-r5b-sysconfig/suricata", "/usr/share/jd-r5b-suricata/sysconfig"
	for _, d := range []string{filepath.Dir(named), filepath.Dir(target)} {
		if err := os.MkdirAll(root+d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	env := strings.ReplaceAll(testdata(t, "suricata-"+d.name+"-envfile.txt"), "/etc/suricata/suricata.yaml", suricataYAML)
	if err := os.WriteFile(root+target, []byte(env), 0o640); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, root+named); err != nil {
		t.Fatal(err)
	}
	h.execs = strings.ReplaceAll(testdata(t, "suricata-"+d.name+"-show.txt"), d.envFile, named)
	plan, err := New().PlanSuricataInterface(t.Context(), "ens4")
	if err != nil {
		t.Fatal(err)
	}
	if plan.File != named || plan.Previous != "eth0" {
		t.Fatalf("plan = %+v", plan)
	}
	longHost(t, h, nil, nil)
	out := &recordingLines{}
	if err := New().ApplySuricataInterface(t.Context(), plan, out); err != nil {
		t.Fatal(err)
	}
	if st, err := os.Lstat(root + named); err != nil || st.Mode()&os.ModeSymlink == 0 {
		t.Fatalf("the link was replaced: %v %v", st, err)
	}
	got, _ := os.ReadFile(root + target)
	if !strings.Contains(string(got), "-i ens4") {
		t.Fatalf("where the link leads = %q", got)
	}
	if st, _ := os.Stat(root + target); st.Mode().Perm() != 0o640 {
		t.Fatalf("mode = %v", st.Mode())
	}
	if said := strings.Join(out.status, "\n"); !strings.Contains(said, "Writing "+target+", where "+named+" leads") {
		t.Fatalf("said %q", said)
	}
}

// The interface change writes over the file only while it holds what the
// plan read, and puts it back only while it holds what the job wrote: an
// edit made between the request and the job, or during the minutes of the
// test and the restart, is kept rather than written over. The file keeps its
// group as it keeps its mode.
func TestSuricataInterfaceChangeKeepsAnEditMadeMeanwhile(t *testing.T) {
	d := suricataDistros[4]
	h := newSuricataHost(t)
	h.file("suricata.yaml", testdata(t, "suricata-yaml-afpacket.txt"))
	env := strings.ReplaceAll(testdata(t, "suricata-"+d.name+"-envfile.txt"), "/etc/suricata/suricata.yaml", suricataYAML)
	h.file("sysconfig-suricata", env)
	envPath := filepath.Join(h.dir, "sysconfig-suricata")
	h.execs = strings.ReplaceAll(testdata(t, "suricata-"+d.name+"-show.txt"), d.envFile, envPath)
	// Edited between the plan and the job: nothing is written or run.
	plan, err := New().PlanSuricataInterface(t.Context(), "ens4")
	if err != nil {
		t.Fatal(err)
	}
	edited := env + "# an operator's line\n"
	if err := os.WriteFile(envPath, []byte(edited), 0o640); err != nil {
		t.Fatal(err)
	}
	calls := longHost(t, h, nil, nil)
	err = New().ApplySuricataInterface(t.Context(), plan, &recordingLines{})
	if err == nil || !strings.Contains(err.Error(), "changed since the page read it") || len(*calls) != 0 {
		t.Fatalf("err %v, calls %q", err, *calls)
	}
	if got, _ := os.ReadFile(envPath); string(got) != edited {
		t.Fatalf("the edit was written over: %q", got)
	}
	// Edited while suricata -T runs, which then refuses: the put-back
	// leaves the edit.
	plan, err = New().PlanSuricataInterface(t.Context(), "ens4")
	if err != nil {
		t.Fatal(err)
	}
	during := edited + "# and another, made during the test\n"
	longHost(t, h, map[string]error{"suricata -T": errors.New("exit status 1")}, func(call string) {
		if strings.HasPrefix(call, "suricata -T") {
			if err := os.WriteFile(envPath, []byte(during), 0o640); err != nil {
				t.Fatal(err)
			}
		}
	})
	err = New().ApplySuricataInterface(t.Context(), plan, &recordingLines{})
	if err == nil || !strings.Contains(err.Error(), "changed by something else meanwhile") {
		t.Fatalf("err %v", err)
	}
	if got, _ := os.ReadFile(envPath); string(got) != during {
		t.Fatalf("the put-back wrote over the edit: %q", got)
	}
	// Its group is kept: one of this account's other groups stands for
	// RHEL's suricata group.
	groups, _ := os.Getgroups()
	other := -1
	for _, g := range groups {
		if g != os.Getgid() {
			other = g
			break
		}
	}
	if other < 0 {
		t.Skip("this account has no second group to keep")
	}
	if err := os.Chown(envPath, -1, other); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(envPath, 0o640); err != nil {
		t.Fatal(err)
	}
	plan, err = New().PlanSuricataInterface(t.Context(), "ens4")
	if err != nil {
		t.Fatal(err)
	}
	longHost(t, h, nil, nil)
	if err := New().ApplySuricataInterface(t.Context(), plan, &recordingLines{}); err != nil {
		t.Fatal(err)
	}
	st, err := os.Stat(envPath)
	if err != nil {
		t.Fatal(err)
	}
	if gid := int(st.Sys().(*syscall.Stat_t).Gid); gid != other || st.Mode().Perm() != 0o640 {
		t.Fatalf("group %d mode %v, want %d and 0640", gid, st.Mode().Perm(), other)
	}
}

// The owner and mode are set on the written file itself, never by its name:
// on the RHEL family /etc/suricata is the suricata account's, which can put a
// link where the temporary file was, and a chmod by name followed it to
// whatever it named.
func TestSuricataInterfaceWriteNeverChangesWhatALinkNames(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "suricata.yaml")
	if err := os.WriteFile(path, []byte("before\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	victim := filepath.Join(t.TempDir(), "shadow")
	if err := os.WriteFile(victim, []byte("secret\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	prev := suricataTempWritten
	suricataTempWritten = func(tmp string) {
		if err := os.Remove(tmp); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(victim, tmp); err != nil {
			t.Fatal(err)
		}
	}
	t.Cleanup(func() { suricataTempWritten = prev })
	_ = writeFileKeepingOwner(path, []byte("after\n"), 0o644, -1, -1)
	st, err := os.Stat(victim)
	if err != nil {
		t.Fatal(err)
	}
	if st.Mode().Perm() != 0o600 {
		t.Fatalf("the file a link named became %v", st.Mode().Perm())
	}
	// Without a link swapped in, the file is written with its mode.
	suricataTempWritten = prev
	if err := writeFileKeepingOwner(path, []byte("after\n"), 0o640, -1, -1); err != nil {
		t.Fatal(err)
	}
	if st, err := os.Lstat(path); err != nil || !st.Mode().IsRegular() || st.Mode().Perm() != 0o640 {
		t.Fatalf("written as %v, %v", st.Mode(), err)
	}
}

// Each distribution's eve.json, as its own Suricata wrote it, reads.
func TestSuricataReadsEveryDistributionsEve(t *testing.T) {
	for _, d := range suricataDistros {
		path := filepath.Join("testdata", "suricata-"+d.name+"-eve.json")
		if _, err := os.Stat(path); err != nil {
			continue
		}
		t.Run(d.name, func(t *testing.T) {
			eve := []byte(testdata(t, "suricata-"+d.name+"-eve.json"))
			c := latestCapture(eve)
			if c == nil || c.At == "" {
				t.Fatalf("capture = %+v", c)
			}
			for _, a := range parseEveAlerts(eve) {
				if a.SignatureID == 0 || a.Signature == "" || a.Time == "" || a.SrcIP == "" || a.Severity == 0 {
					t.Fatalf("alert = %+v", a)
				}
				if a.Action != "allowed" && a.Action != "blocked" {
					t.Fatalf("action = %q", a.Action)
				}
			}
		})
	}
}

func TestParseDumpConfigFindsTheEveOutput(t *testing.T) {
	tests := []struct {
		name, dump, eve, note string
	}{
		{"absolute filename", "default-log-dir = /var/log/suricata/\noutputs.0.eve-log.enabled = yes\noutputs.0.eve-log.filetype = regular\noutputs.0.eve-log.filename = /srv/ids/eve.json\n", "/srv/ids/eve.json", ""},
		{"no filetype is a regular file", "default-log-dir = /var/log/suricata\noutputs.0.eve-log.enabled = yes\noutputs.0.eve-log.filename = alerts.json\n", "/var/log/suricata/alerts.json", ""},
		{"first enabled wins", "default-log-dir = /l\noutputs.0.eve-log.enabled = no\noutputs.0.eve-log.filename = a.json\noutputs.1.eve-log.enabled = yes\noutputs.1.eve-log.filename = b.json\n", "/l/b.json", ""},
		{"sent to syslog", "default-log-dir = /l\noutputs.0.eve-log.enabled = yes\noutputs.0.eve-log.filetype = syslog\n", "", "syslog"},
		{"named per hour", "default-log-dir = /l\noutputs.0.eve-log.enabled = yes\noutputs.0.eve-log.filename = eve-%Y%m%d%H.json\n", "", "%"},
		{"disabled", "default-log-dir = /l\noutputs.0.eve-log.enabled = no\n", "", "enables no eve-log"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			l := parseDumpConfig(tc.dump)
			if l.Eve != tc.eve || (tc.note != "" && !strings.Contains(l.EveNote, tc.note)) {
				t.Fatalf("eve %q note %q", l.Eve, l.EveNote)
			}
		})
	}
	l := parseDumpConfig("default-rule-path = /r\nrule-files.0 = a.rules\nrule-files.1 = /abs/b.rules\naf-packet.0.interface = ens4\naf-packet.0.copy-mode = ips\naf-packet.1.interface = default\n")
	if fmt.Sprint(l.RuleFiles) != "[/r/a.rules /abs/b.rules]" || fmt.Sprint(l.AfPacket) != "[ens4]" || !l.AfPacketIPS {
		t.Fatalf("layout = %+v", l)
	}
}

func TestParseSuricataServiceExpandsAsSystemdDoes(t *testing.T) {
	read := func(files map[string]string) func(string) (string, error) {
		return func(p string) (string, error) {
			if b, ok := files[p]; ok {
				return b, nil
			}
			return "", errors.New("no such file")
		}
	}
	tests := []struct {
		name, show string
		files      map[string]string
		check      func(suricataService) bool
	}{
		{"queue in the environment file", "ExecStart={ argv[]=/sbin/suricata -c /etc/suricata/suricata.yaml $OPTIONS ; }\nEnvironmentFiles=/etc/sysconfig/suricata (ignore_errors=yes)\n",
			map[string]string{"/etc/sysconfig/suricata": `OPTIONS="-q 0 --user suricata"`},
			func(s suricataService) bool {
				return s.Read && s.Queue && s.QueueFrom == "OPTIONS in /etc/sysconfig/suricata"
			}},
		{"-q1 glued", "ExecStart={ argv[]=/usr/bin/suricata -q1 -c /e.yaml ; }\n", nil,
			func(s suricataService) bool { return s.Queue && s.Config == "/e.yaml" }},
		{"--af-packet=ens4 on the unit", "ExecStart={ argv[]=/usr/bin/suricata --af-packet=ens4 ; }\n", nil,
			func(s suricataService) bool {
				return s.Iface == "ens4" && s.IfaceFile == "" && s.Capture == "af-packet"
			}},
		{"${VAR} stays one word", "ExecStart={ argv[]=/usr/bin/suricata -c ${CONF} -i eth0 ; }\nEnvironment=CONF=/etc/s/suricata.yaml\n", nil,
			func(s suricataService) bool { return s.Config == "/etc/s/suricata.yaml" && s.Iface == "eth0" }},
		{"unread environment file is not known", "ExecStart={ argv[]=/sbin/suricata -c /etc/suricata/suricata.yaml $OPTIONS ; }\nEnvironmentFiles=/etc/sysconfig/suricata (ignore_errors=yes)\n", nil,
			func(s suricataService) bool { return !s.Read && s.Config == "/etc/suricata/suricata.yaml" }},
		{"-c whose value did not expand", "ExecStart={ argv[]=/usr/bin/suricata -c $SURCONF --pidfile /run/s.pid ; }\n", nil,
			func(s suricataService) bool { return !s.Read && s.Config == "" }},
		{"pcap is not af-packet", "ExecStart={ argv[]=/usr/bin/suricata --pcap=eth0 ; }\n", nil,
			func(s suricataService) bool { return s.Capture == "pcap" && s.Iface == "eth0" }},
		// systemd reads the file over the unit's Environment=, whichever
		// systemctl prints last, and quotes an assignment with a space.
		{"the environment file wins", "ExecStart={ argv[]=/sbin/suricata $OPTIONS ; }\nEnvironmentFiles=/etc/sysconfig/suricata (ignore_errors=yes)\nEnvironment=\"OPTIONS=-i ens9 --user suricata\"\n",
			map[string]string{"/etc/sysconfig/suricata": `OPTIONS="-i eth0"`},
			func(s suricataService) bool { return s.Iface == "eth0" && s.IfaceFile == "/etc/sysconfig/suricata" }},
		{"a quoted Environment= alone", "ExecStart={ argv[]=/sbin/suricata $OPTIONS ; }\nEnvironment=A=1 \"OPTIONS=-i ens9 --user suricata\"\n", nil,
			func(s suricataService) bool { return s.Read && s.Iface == "ens9" && s.IfaceFile == "" }},
		{"no unit", "", nil, func(s suricataService) bool { return !s.Read && s.Capture == "" }},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if s := parseSuricataService(tc.show, read(tc.files)); !tc.check(s) {
				t.Fatalf("service = %+v", s)
			}
		})
	}
}

// An environment file is read as systemd reads it: a line ending in a
// backslash goes on to the next, an escaped backslash does not, and the read
// is linear and bounded however the file is made.
func TestSuricataEnvFileContinuesAndIsBounded(t *testing.T) {
	got := parseEnvFile("# a comment \\\n  that goes on\nOPTIONS=\"-i eth1 \\\n  --user suricata\"\nPATHS=C:\\\\\nLAST=1\n")
	if got["OPTIONS"] != "-i eth1   --user suricata" || got["PATHS"] != "C:\\" || got["LAST"] != "1" || len(got) != 3 {
		t.Fatalf("got %q", got)
	}
	// systemd's env-file.c, case by case.
	for _, tc := range []struct{ body, name, want string }{
		// Since systemd 254 a comment ending in a backslash ends at its
		// newline; the line after it is read.
		{"# one \\\nA=1\n", "A", "1"},
		// A quoted value spans lines; inside '…' a backslash is itself.
		{"B='x\\\ny'\n", "B", "x\\\ny"},
		{"C=\"p\nq\"\n", "C", "p\nq"},
		// Inside "…" a backslash keeps \" \\ ` $ and stays before anything else.
		{`D="a\"b\$c\qd"`, "D", `a"b$c\qd`},
		// An unterminated quote runs to the end of the file.
		{`E="abc`, "E", "abc"},
		// Unquoted, a backslash keeps the next character, an escaped
		// space too, and trailing whitespace is dropped.
		{"F=a\\ b  \n", "F", "a b"},
		{"G=v\\ \n", "G", "v "},
		// \r ends a line.
		{"H=1\r\nI=2", "I", "2"},
		{"H=1\r\nI=2", "H", "1"},
		// A backslash at the end of the file is dropped.
		{"J=end\\", "J", "end"},
		// The forms follow one another.
		{`K="a"'b'c`, "K", "abc"},
		// Spaces around the name and after = go.
		{"  L  =  1\n", "L", "1"},
	} {
		if got := parseEnvFile(tc.body); got[tc.name] != tc.want {
			t.Errorf("%q: %s = %q, want %q (all %q)", tc.body, tc.name, got[tc.name], tc.want, got)
		}
	}
	if got := parseEnvFile("no equals here\n=x\nexport M=1\n1BAD=x\nA-B=x\nR S=x\n"); len(got) != 0 {
		t.Errorf("lines without a name and = read as %q", got)
	}
	big := strings.Repeat("A=\\\n", 200000) + strings.Repeat("\\", 300000) + "\n" + strings.Repeat(`B="\"'`, 200000)
	began := time.Now()
	parseEnvFile(big)
	if took := time.Since(began); took > time.Second {
		t.Fatalf("a %d-byte file took %v", len(big), took)
	}
	dir := t.TempDir()
	prev := hostRoots
	hostRoots = []string{dir}
	t.Cleanup(func() { hostRoots = prev })
	if err := os.MkdirAll(filepath.Join(dir, "etc/default"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "etc/default/suricata"), make([]byte, envFileMax+1), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := readEnvFile("/etc/default/suricata"); err == nil {
		t.Fatal("a file past the bound was read")
	}
}

// One file through systemd 259 (Ubuntu 26.04) and 252 (Debian 12), each
// running a unit with EnvironmentFile= and ExecStart=/usr/bin/env in a
// throwaway machine; want is what env printed. 252 differs only in H: before
// 254 a comment ending in a backslash ran on to the next line.
func TestSuricataEnvFileAsSystemdReadsIt(t *testing.T) {
	body := strings.Join([]string{
		`A=plain`,
		`B = spaced   `,
		`C="dq \" \\ \` + "`" + ` \$ \x end"`,
		`D='sq \ " $x'`,
		`E=un\x\\y`,
		`F=cont\`,
		`inued`,
		`G="multi`,
		`line"`,
		`# comment \`,
		`H=after_comment_escape`,
		`export I=exported`,
		`J="a"b'c'd`,
		`K=`,
		`L`,
		`M=trail   # not comment`,
		` N=leadspace`,
		`1BAD=x`,
		`A-B=x`,
		`R S=x`,
		`T="a" "b"`,
		`U=a "b"`,
		`V=x\ `,
		`W=\`,
		`X=last`,
		"P=cr\rQ=x",
		`Y="unterminated`,
	}, "\n")
	want := map[string]string{
		"A": "plain", "B": "spaced", "C": "dq \" \\ ` $ \\x end", "D": `sq \ " $x`,
		"E": `unx\y`, "F": "continued", "G": "multi\nline", "H": "after_comment_escape",
		"J": "ab'c'd", "K": "", "M": "trail   # not comment", "N": "leadspace",
		"T": "ab", "U": `a "b"`, "V": "x ", "W": "X=last", "P": "cr", "Q": "x", "Y": "unterminated",
	}
	got := parseEnvFile(body)
	for name, v := range want {
		if got[name] != v {
			t.Errorf("%s = %q, systemd gives %q", name, got[name], v)
		}
	}
	for name := range got {
		if _, ok := want[name]; !ok {
			t.Errorf("%s = %q, which systemd does not set", name, got[name])
		}
	}
}

// A name or a value that is not valid UTF-8 makes systemd refuse the whole
// file, its valid lines too: what systemd 252 (Debian 12) and 259 (Ubuntu
// 26.04) did with each body in a throwaway machine, a unit with
// EnvironmentFile= and ExecStart=/usr/bin/env. Without "-" the unit failed
// to start ("Failed to load environment files: Invalid argument"); with "-"
// it started with nothing from the file. A comment or a line without = is
// never checked.
func TestSuricataEnvFileNotUTF8IsRefusedAsSystemdRefusesIt(t *testing.T) {
	for _, tc := range []struct {
		name, body string
		refused    bool
	}{
		{"value", "A=1\nB=x\xff\xfey\nC=3\n", true},
		{"key", "\xffK=1\nA=1\n", true},
		{"quoted", "A='x\xff'\nC=3\n", true},
		{"continued", "A=1\nB=x\\\n\xff\nC=3\n", true},
		{"export", "export B=\xff\nA=1\n", true},
		{"badname", "1X=\xff\nA=1\n", true},
		{"hash", "A=ok # \xff\nC=3\n", true},
		{"comment", "# c\xffmment\nA=1\n", false},
		{"noeq", "\xff no equals\nA=1\n", false},
	} {
		vars, ok := parseEnvFileChecked(tc.body)
		if ok == tc.refused {
			t.Errorf("%s: taken %v, systemd refuses it: %v", tc.name, ok, tc.refused)
		}
		if !tc.refused && (len(vars) != 1 || vars["A"] != "1") {
			t.Errorf("%s: %q, systemd sets A=1 alone", tc.name, vars)
		}
	}
	// The unit's own words say which: "(ignore_errors=yes)" is "-".
	show := testdata(t, "suricata-rocky9-show.txt")
	bad := func(string) (string, error) { return "OPTIONS=\"-i eth1\xff\"\n", nil }
	svc := parseSuricataService(show, bad)
	if svc.Refused != "/etc/sysconfig/suricata" || svc.RefusedStops || svc.Iface != "" || svc.IfaceFile != "" {
		t.Fatalf("with -: %+v, want the file refused and nothing read from it", svc)
	}
	svc = parseSuricataService(strings.ReplaceAll(show, "ignore_errors=yes", "ignore_errors=no"), bad)
	if svc.Refused != "/etc/sysconfig/suricata" || !svc.RefusedStops {
		t.Fatalf("without -: %+v, want the file refused and the unit stopped by it", svc)
	}
	if svc := distroService(t, suricataDistros[4]); svc.Refused != "" {
		t.Fatalf("a valid file was refused: %+v", svc)
	}
	// The page is told.
	h := newSuricataHost(t)
	envPath := filepath.Join(h.dir, "sysconfig-suricata")
	h.file("sysconfig-suricata", "OPTIONS=\"-i eth0 \xff\"\n")
	h.execs = strings.ReplaceAll(show, "/etc/sysconfig/suricata", envPath)
	v, err := New().Suricata(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	if v.Refused == nil || v.Refused.Path != envPath || v.Refused.Stops {
		t.Fatalf("view refused = %+v", v.Refused)
	}
}

// While systemd refuses the settings file without "-", the capture is not
// moved: a move restarts a running Suricata, systemd refuses that start, and
// the put-back's restart too, so the engine was left stopped. Named with
// "-", the file is left out of a start and the move goes on.
func TestSuricataInterfaceHeldWhileTheSettingsFileStopsTheUnit(t *testing.T) {
	show := testdata(t, "suricata-rocky9-show.txt")
	for _, tc := range []struct {
		name, show string
		held       bool
	}{
		{"without -", strings.ReplaceAll(show, "ignore_errors=yes", "ignore_errors=no"), true},
		{"with -", show, false},
	} {
		h := newSuricataHost(t)
		h.file("suricata.yaml", testdata(t, "suricata-yaml-afpacket.txt"))
		envPath := filepath.Join(h.dir, "sysconfig-suricata")
		h.file("sysconfig-suricata", "OPTIONS=\"-i eth0 \xff\"\n")
		h.execs = strings.ReplaceAll(tc.show, "/etc/sysconfig/suricata", envPath)
		v, err := New().Suricata(t.Context(), nil)
		if err != nil {
			t.Fatal(err)
		}
		if v.Refused == nil || v.Refused.Stops != tc.held {
			t.Fatalf("%s: refused %+v", tc.name, v.Refused)
		}
		if v.Interfaces.Editable == tc.held || tc.held != strings.Contains(v.Interfaces.Reason, "settings file") {
			t.Fatalf("%s: editable %v, reason %q", tc.name, v.Interfaces.Editable, v.Interfaces.Reason)
		}
		_, err = New().PlanSuricataInterface(t.Context(), "ens4")
		if tc.held != (err != nil && strings.Contains(err.Error(), "settings file")) {
			t.Fatalf("%s: plan %v", tc.name, err)
		}
	}
}

// The environment file is read where the host's links lead: an absolute
// link resolves under the host's root, never in the dashboard's own files,
// and a pipe at the path is refused rather than waited on.
func TestSuricataEnvFileThroughTheHostRoot(t *testing.T) {
	dir := t.TempDir()
	prev := hostRoots
	hostRoots = []string{dir}
	t.Cleanup(func() { hostRoots = prev })
	for _, d := range []string{"etc/default", "usr/share/suricata"} {
		if err := os.MkdirAll(filepath.Join(dir, d), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(dir, "usr/share/suricata/defaults"), []byte("IFACE=eth1\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("/usr/share/suricata/defaults", filepath.Join(dir, "etc/default/suricata")); err != nil {
		t.Fatal(err)
	}
	if body, err := readEnvFile("/etc/default/suricata"); err != nil || body != "IFACE=eth1\n" {
		t.Fatalf("read %q, %v: want the host's file behind its absolute link", body, err)
	}
	if err := syscall.Mkfifo(filepath.Join(dir, "etc/default/piped"), 0o600); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { _, err := readEnvFile("/etc/default/piped"); done <- err }()
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("a pipe was read as an environment file")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("a pipe at the path held the read")
	}
}

func TestSetEnvInterface(t *testing.T) {
	tests := []struct{ body, name, old, want string }{
		{`OPTIONS="-i eth0 --user suricata "`, "OPTIONS", "eth0", `OPTIONS="-i ens4 --user suricata "`},
		{`SURICATA_OPTIONS="-c /etc/suricata/suricata.yaml -i eth0"`, "SURICATA_OPTIONS", "eth0", `SURICATA_OPTIONS="-c /etc/suricata/suricata.yaml -i ens4"`},
		{"# OPTIONS=\"-i eth0\"\nOPTIONS=\"--af-packet=eth0\"", "OPTIONS", "eth0", "# OPTIONS=\"-i eth0\"\nOPTIONS=\"--af-packet=ens4\""},
		// eth0 inside eth01 is not eth0.
		{`OPTIONS="-i eth01"`, "OPTIONS", "eth0", ""},
	}
	for _, tc := range tests {
		got, err := setEnvInterface(tc.body, tc.name, tc.old, "ens4")
		if tc.want == "" {
			if err == nil {
				t.Errorf("%q: rewrote to %q", tc.body, got)
			}
			continue
		}
		if err != nil || got != tc.want {
			t.Errorf("%q: got %q, %v", tc.body, got, err)
		}
	}
}

func TestSystemdTime(t *testing.T) {
	for in, want := range map[string]string{
		"Thu 2026-12-10 08:14:31 UTC":   "2026-12-10T08:14:31Z",
		"Thu 2026-12-10 10:14:31 +0200": "2026-12-10T08:14:31Z",
		"n/a":                           "0001-01-01T00:00:00Z",
		"":                              "0001-01-01T00:00:00Z",
	} {
		if got := systemdTime(in).Format("2006-01-02T15:04:05Z07:00"); got != want {
			t.Errorf("systemdTime(%q) = %s, want %s", in, got, want)
		}
	}
}

// parseEnvFile is parseEnvFileChecked without whether systemd takes the file.
func parseEnvFile(body string) map[string]string {
	vars, _ := parseEnvFileChecked(body)
	return vars
}
