package vms

import (
	"strings"
	"testing"
)

const (
	libvirtTestTime      = "2026-12-29T04:37:42Z"
	libvirtSnapshotTable = " Name             Creation Time               State\n-------------------------------------------------------\n before-upgrade   2026-12-29 04:37:42 +0000   shutoff\n\n"
)

func libvirtTestSnapshotXML(name, state string) string {
	return "<domainsnapshot><name>" + name + "</name><state>" + state + "</state><creationTime>1798519062</creationTime><memory snapshot='no'/><domain><uuid>" + hvUUID + "</uuid></domain></domainsnapshot>"
}

func libvirtSnapshotRead(table string) []hvCall {
	return []hvCall{
		virshCall(hvUUID+" web\n", "list", "--all", "--uuid", "--name"),
		virshCall("Domain: 'web'\n state.state=5\n", "domstats", "--state", "--vcpu", "--balloon", "--raw", "--nowait"),
		virshCall(strings.Replace(libvirtInfo, "running", "shut off", 1), "dominfo", hvUUID),
		virshCall(libvirtXML, "dumpxml", hvUUID),
		virshCall("", "domblkinfo", hvUUID, "--all"),
		virshCall("before-upgrade\n\n", "snapshot-list", hvUUID, "--name"),
		virshCall(table, "snapshot-list", hvUUID),
	}
}

func TestLibvirtSnapshotReusedNameInvalidatesReviewAndDispatch(t *testing.T) {
	for _, action := range []string{"restore", "delete-snapshot"} {
		t.Run(action, func(t *testing.T) {
			changed := strings.Replace(libvirtSnapshotTable, "04:37:42", "04:37:43", 1)
			calls := append(libvirtSnapshotRead(libvirtSnapshotTable), libvirtSnapshotRead(changed)...)
			s := newService(hvScript(t, calls...), libvirtDriver{})
			defer s.Close()
			m, err := s.Detail(t.Context(), "libvirt", hvUUID)
			if err != nil || len(m.Snapshots) != 1 || m.Snapshots[0].Created != libvirtTestTime {
				t.Fatalf("snapshot detail: %+v, %v", m, err)
			}
			hvCheckActions(t, m, []string{"restore", "delete-snapshot"}, nil)
			change := Change{Action: action, TargetToken: m.TargetToken, Snapshot: "before-upgrade"}
			if err := s.Change(t.Context(), "libvirt", hvUUID, change); err != errConflict {
				t.Fatalf("accepted old review for new snapshot: %v", err)
			}
			// A second replacement can also happen after the fresh detail
			// lookup, immediately before the selected operation.
			base := libvirtTestSnapshotXML("before-upgrade", "shutoff")
			for _, xml := range []string{
				strings.Replace(base, "1798519062", "1798519063", 1),
				strings.Replace(base, "1798519062", "0", 1),
				strings.Replace(base, hvUUID, hvSecondUUID, 1),
				strings.Replace(base, "before-upgrade", "other", 1),
				strings.Replace(base, "shutoff", "running", 1),
			} {
				r := hvScript(t, virshCall(xml, "snapshot-dumpxml", hvUUID, "--snapshotname=before-upgrade"))
				if err := (libvirtDriver{}).change(t.Context(), r, m, change); err != errConflict {
					t.Fatalf("changed XML accepted: %v", err)
				}
			}
			m.Snapshots[0].Created = ""
			if err := (libvirtDriver{}).change(t.Context(), hvScript(t), m, change); err != errConflict {
				t.Fatalf("snapshot without a creation time accepted: %v", err)
			}
		})
	}
}
