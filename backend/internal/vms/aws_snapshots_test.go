package vms

import (
	"encoding/json"
	"net/url"
	"slices"
	"strings"
	"testing"
)

const awsEBSGuest = `<reservationSet><item><ownerId>123456789012</ownerId><instancesSet><item>
	<instanceId>i-12345678</instanceId><instanceState><name>stopped</name></instanceState>
	<instanceType>m6i.large</instanceType><placement><availabilityZone>eu-west-2a</availabilityZone><tenancy>default</tenancy></placement>
	<cpuOptions><coreCount>1</coreCount><threadsPerCore>2</threadsPerCore></cpuOptions>
	<architecture>x86_64</architecture><virtualizationType>hvm</virtualizationType><currentInstanceBootMode>uefi</currentInstanceBootMode>
	<rootDeviceType>ebs</rootDeviceType><rootDeviceName>/dev/xvda</rootDeviceName>
	<blockDeviceMapping><item><deviceName>/dev/xvda</deviceName><ebs>
		<volumeId>vol-aaaaaaaa</volumeId><volumeOwnerId>123456789012</volumeOwnerId><status>attached</status>
	</ebs></item></blockDeviceMapping>
	<networkInterfaceSet><item><networkInterfaceId>eni-12345678</networkInterfaceId><interfaceType>interface</interfaceType>
		<privateIpAddress>10.0.0.7</privateIpAddress><attachment><networkCardIndex>0</networkCardIndex></attachment>
	</item></networkInterfaceSet>
</item></instancesSet></item></reservationSet>`

const awsEBSVolume = `<volumeSet><item><volumeId>vol-aaaaaaaa</volumeId><size>16</size>
	<ownerId>123456789012</ownerId><availabilityZone>eu-west-2a</availabilityZone><status>in-use</status>
	<attachmentSet><item><volumeId>vol-aaaaaaaa</volumeId><instanceId>i-12345678</instanceId>
		<device>/dev/xvda</device><status>attached</status></item></attachmentSet>
</item></volumeSet>`

const awsEBSSnapshot = `<snapshotId>snap-1234567890abcdef0</snapshotId><volumeId>vol-aaaaaaaa</volumeId>
	<ownerId>123456789012</ownerId><status>completed</status><startTime>2025-02-03T23:53:18.195Z</startTime>
	<description>Just Dashboard root snapshot for i-12345678 before-update</description>
	<statusMessage>private-sentinel</statusMessage><tagSet><item><key>Name</key><value>private-sentinel</value></item></tagSet>`

func awsSnapshotSet(row string) string { return "<snapshotSet><item>" + row + "</item></snapshotSet>" }

func awsEBSTestRead(t *testing.T, f url.Values, guest, volume, snapshots string) string {
	t.Helper()
	action := f.Get("Action")
	switch action {
	case "DescribeInstances":
		if len(f) != 3 || f.Get("InstanceId.1") != "i-12345678" {
			t.Fatal("unscoped instance read")
		}
		return awsTestXML(action, guest)
	case "DescribeInstanceTypes":
		return awsTestXML(action, awsTestPlan)
	case "DescribeVolumes":
		if len(f) != 3 || f.Get("VolumeId.1") != "vol-aaaaaaaa" {
			t.Fatal("unscoped volume read")
		}
		return awsTestXML(action, volume)
	case "DescribeSnapshots":
		if f.Get("Owner.1") != "self" || f.Get("MaxResults") != "100" ||
			f.Get("Filter.1.Name") != "volume-id" || f.Get("Filter.1.Value.1") != "vol-aaaaaaaa" ||
			f.Get("Filter.2.Name") != "description" || f.Get("Filter.2.Value.1") != "Just Dashboard root snapshot for i-12345678 *" {
			t.Fatal("unscoped snapshot read")
		}
		return awsTestXML(action, snapshots)
	default:
		t.Fatalf("unexpected EC2 action %q", action)
		return ""
	}
}

func TestAWSEBSSnapshotLifecycle(t *testing.T) {
	driver := awsDriver{}
	var creates, deletes, pages int
	phase := "detail"
	c := awsTestClient(t, func(f url.Values) string {
		action := f.Get("Action")
		snapshots := awsSnapshotSet(awsEBSSnapshot)
		switch action {
		case "DescribeSnapshots":
			if phase == "delete" {
				if f.Get("Filter.3.Name") != "snapshot-id" || f.Get("Filter.3.Value.1") != "snap-1234567890abcdef0" {
					t.Fatal("deletion did not look up the exact snapshot ID")
				}
			} else if f.Has("Filter.3.Name") {
				t.Fatal("incomplete snapshot inventory")
			}
			pages++
			if f.Get("NextToken") == "" {
				snapshots = "<snapshotSet/><nextToken>opaque+/=&amp;</nextToken>"
			} else if f.Get("NextToken") != "opaque+/=&" {
				t.Fatal("lost snapshot cursor")
			}
		case "CreateSnapshot":
			creates++
			if phase != "create" || pages != 4 || len(f) != 7 || f.Get("VolumeId") != "vol-aaaaaaaa" ||
				f.Get("TagSpecification.1.ResourceType") != "snapshot" || f.Get("TagSpecification.1.Tag.1.Key") != "Name" ||
				f.Get("TagSpecification.1.Tag.1.Value") != "before-patch" ||
				f.Get("Description") != "Just Dashboard root snapshot for i-12345678 before-patch" {
				t.Fatal("unexpected root snapshot creation")
			}
			return awsTestXML(action, strings.NewReplacer("before-update", "before-patch", "completed", "pending",
				"snap-1234567890abcdef0", "snap-87654321").Replace(awsEBSSnapshot))
		case "DeleteSnapshot":
			deletes++
			if phase != "delete" || pages != 6 || len(f) != 3 || f.Get("SnapshotId") != "snap-1234567890abcdef0" {
				t.Fatal("deleted a different or unverified snapshot")
			}
			return awsTestXML(action, "<return>true</return>")
		}
		return awsEBSTestRead(t, f, awsEBSGuest, awsEBSVolume, snapshots)
	})
	m, err := driver.detail(t.Context(), c, Machine{ID: "i-12345678"})
	want := Snapshot{ID: "snap-1234567890abcdef0", Name: "before-update", Created: "2025-02-03T23:53:18.195Z"}
	if err != nil || !slices.Equal(m.Snapshots, []Snapshot{want}) || !slices.Contains(m.Actions, "snapshot") ||
		!slices.Contains(m.Actions, "delete-snapshot") || slices.Contains(m.Actions, "restore") {
		t.Fatalf("snapshot detail %+v, %v", m, err)
	}
	if raw, _ := json.Marshal(m); strings.Contains(string(raw), "private-sentinel") || strings.Contains(string(raw), "123456789012") {
		t.Fatal("arbitrary snapshot metadata left the adapter")
	}
	for _, change := range []Change{
		{Action: "snapshot", Snapshot: "before-update"}, {Action: "snapshot", Snapshot: "name&VolumeId=other"},
		{Action: "delete-snapshot", Snapshot: "snap-87654321"}, {Action: "restore", Snapshot: want.ID},
	} {
		if driver.change(t.Context(), c, m, change) == nil {
			t.Fatal("unsafe request accepted")
		}
	}
	phase = "create"
	if err := driver.change(t.Context(), c, m, Change{Action: "snapshot", Snapshot: "before-patch"}); err != nil {
		t.Fatal(err)
	}
	phase = "delete"
	if err := driver.change(t.Context(), c, m, Change{Action: "delete-snapshot", Snapshot: want.ID}); err != nil {
		t.Fatal(err)
	}
	if creates != 1 || deletes != 1 {
		t.Fatalf("got %d creates and %d deletions", creates, deletes)
	}
}

func TestAWSRequiresOwnedRootAndSnapshot(t *testing.T) {
	for _, tc := range []struct{ area, from, to string }{
		{"guest", "<ownerId>123456789012</ownerId>", ""},
		{"guest", "<ownerId>", "<ownerId>111111111111</ownerId><ownerId>"},
		{"guest", "eu-west-2a", "eu-west-2-lax-1a"},
		{"guest", "<rootDeviceName>/dev/xvda", "<rootDeviceName>/dev/xvdb"},
		{"guest", "attached", "detaching"},
		{"guest", "<volumeOwnerId>123456789012", "<volumeOwnerId>111111111111"},
		{"guest", "<volumeId>", "<volumeId>vol-bbbbbbbb</volumeId><volumeId>"},
		{"guest", "</ebs>", "<operator><managed>true</managed></operator></ebs>"},
		{"guest", "</blockDeviceMapping>", "<item><ebs><volumeId>vol-aaaaaaaa</volumeId></ebs></item></blockDeviceMapping>"},
		{"volume", "123456789012", "999999999999"},
		{"volume", "vol-aaaaaaaa", "vol-bbbbbbbb"},
		{"volume", "<volumeId>", "<volumeId>vol-bbbbbbbb</volumeId><volumeId>"},
		{"volume", "<instanceId>", "<instanceId>i-bbbbbbbb</instanceId><instanceId>"},
		{"volume", "<ownerId>", "<ownerId>111111111111</ownerId><ownerId>"},
		{"volume", "i-12345678", "i-11223344"},
		{"volume", "eu-west-2a", "eu-west-2b"},
		{"volume", "in-use", "available"},
		{"volume", "/dev/xvda", "/dev/xvdb"},
		{"volume", "attached", "busy"},
		{"volume", "<attachmentSet>", "<multiAttachEnabled>true</multiAttachEnabled><attachmentSet>"},
		{"volume", "</attachmentSet>", "<item/></attachmentSet>"},
		{"volume", "</volumeSet>", "</volumeSet><nextToken>more</nextToken>"},
		{"snapshot", "vol-aaaaaaaa", "vol-bbbbbbbb"},
		{"snapshot", "123456789012", "888888888888"},
		{"snapshot", "i-12345678", "i-11223344"},
		{"snapshot", "snap-1234567890abcdef0", "snap-invalid"},
		{"snapshot", "completed", "unknown"},
		{"snapshot", "before-update", "private-sentinel/other"},
		{"snapshot", "2025-02-03", "invalid-date"},
		{"snapshot", "<snapshotId>", "<snapshotId>snap-aaaa1111</snapshotId><snapshotId>"},
		{"snapshot", "</snapshotSet>", "<item>" + awsEBSSnapshot + "</item></snapshotSet>"},
		{"snapshot", "</snapshotSet>", "</snapshotSet><nextToken>again</nextToken>"},
	} {
		t.Run(tc.area+" "+tc.from, func(t *testing.T) {
			data := map[string]string{"guest": awsEBSGuest, "volume": awsEBSVolume, "snapshot": awsSnapshotSet(awsEBSSnapshot)}
			data[tc.area] = strings.Replace(data[tc.area], tc.from, tc.to, 1)
			c := awsTestClient(t, func(f url.Values) string {
				return awsEBSTestRead(t, f, data["guest"], data["volume"], data["snapshot"])
			})
			driver := awsDriver{}
			m, err := driver.detail(t.Context(), c, Machine{ID: "i-12345678"})
			if err != nil || !slices.Equal(m.Actions, []string{"start"}) || len(m.Snapshots) != 0 || m.Note == "" {
				t.Fatalf("unverified snapshots should not affect power controls, %+v, %v", m, err)
			}
			// Simulate a valid detail just before the provider's state changed.
			m.Actions = []string{"delete-snapshot"}
			m.Snapshots = []Snapshot{{ID: "snap-1234567890abcdef0"}}
			if driver.change(t.Context(), c, m, Change{Action: "delete-snapshot", Snapshot: m.Snapshots[0].ID}) == nil {
				t.Fatal("deletion skipped the fresh association check")
			}
		})
	}
}

func TestAWSNoPendingOrRunningSnapshotCreation(t *testing.T) {
	for _, state := range []string{"pending", "running"} {
		t.Run(state, func(t *testing.T) {
			guest, snapshot := awsEBSGuest, awsEBSSnapshot
			if state == "running" {
				guest = strings.Replace(guest, "stopped", "running", 1)
			} else {
				snapshot = strings.Replace(snapshot, "completed", "pending", 1)
			}
			c := awsTestClient(t, func(f url.Values) string {
				return awsEBSTestRead(t, f, guest, awsEBSVolume, awsSnapshotSet(snapshot))
			})
			m, err := (awsDriver{}).detail(t.Context(), c, Machine{ID: "i-12345678"})
			if err != nil || slices.Contains(m.Actions, "snapshot") || (state == "pending" && len(m.Snapshots) != 0) ||
				(state == "running" && !slices.Contains(m.Actions, "delete-snapshot")) {
				t.Fatalf("unexpected snapshot availability %+v, %v", m, err)
			}
		})
	}
}

func TestAWSInactiveSnapshotsDoNotHideCompletedRecords(t *testing.T) {
	const goodID = "snap-1234567890abcdef0"
	const inactiveID = "snap-abcdef12"
	for _, state := range []string{"error", "recoverable", "recovering"} {
		t.Run(state, func(t *testing.T) {
			// Reusing a description after an unsuccessful snapshot is legal.
			// A record in the Recycle Bin may also have its old description.
			inactive := strings.NewReplacer("completed", state, goodID, inactiveID).Replace(awsEBSSnapshot)
			if state == "error" {
				inactive = strings.Replace(inactive, "<startTime>2025-02-03T23:53:18.195Z</startTime>", "", 1)
			}
			writes, lookups := 0, 0
			c := awsTestClient(t, func(f url.Values) string {
				action := f.Get("Action")
				snapshots := awsSnapshotSet(inactive + "</item><item>" + awsEBSSnapshot)
				switch action {
				case "DescribeSnapshots":
					switch f.Get("Filter.3.Value.1") {
					case inactiveID:
						lookups++
						snapshots = awsSnapshotSet(inactive)
					case goodID:
						lookups++
						snapshots = awsSnapshotSet(awsEBSSnapshot)
					}
				case "DeleteSnapshot":
					if f.Get("SnapshotId") != goodID || lookups != 2 {
						t.Fatal("deleted an unavailable or unverified snapshot")
					}
					writes++
					return awsTestXML(action, "<return>true</return>")
				}
				return awsEBSTestRead(t, f, awsEBSGuest, awsEBSVolume, snapshots)
			})
			d := awsDriver{}
			m, err := d.detail(t.Context(), c, Machine{ID: "i-12345678"})
			if err != nil || len(m.Snapshots) != 1 || m.Snapshots[0].ID != goodID || !slices.Contains(m.Actions, "delete-snapshot") ||
				!slices.Contains(m.Actions, "snapshot") || strings.Contains(m.Note, "private-sentinel") {
				t.Fatalf("lost healthy snapshot or exposed an unusable record: %+v, %v", m, err)
			}
			bad := Change{Action: "delete-snapshot", Snapshot: inactiveID}
			if err := d.change(t.Context(), c, m, bad); err != errConflict || lookups != 0 {
				t.Fatal("unlisted snapshot reached the provider")
			}
			stale := m
			stale.Snapshots = []Snapshot{{ID: inactiveID, Name: "before-update"}}
			if err := d.change(t.Context(), c, stale, bad); err != errConflict || lookups != 1 || writes != 0 {
				t.Fatal("inactive snapshot could be deleted from a stale review")
			}
			if err := d.change(t.Context(), c, m, Change{Action: "delete-snapshot", Snapshot: goodID}); err != nil || writes != 1 {
				t.Fatalf("completed snapshot unavailable: %v, %d writes", err, writes)
			}
		})
	}
}

func TestAWSRejectsStaleAndUnconfirmedSnapshotWrites(t *testing.T) {
	const id = "snap-1234567890abcdef0"
	created := strings.NewReplacer("before-update", "new-snapshot", id, "snap-abcdef12").Replace(awsEBSSnapshot)
	for _, tc := range []struct {
		name, action, reply string
		write               bool
	}{
		{"invalid id", "delete-snapshot", "", false},
		{"running", "snapshot", "", false},
		{"unreadable guest", "snapshot", "", false},
		{"root replaced", "snapshot", "", false},
		{"owner changed", "delete-snapshot", "", false},
		{"started during lookup", "snapshot", "", false},
		{"new duplicate name", "snapshot", "", false},
		{"recovery in progress", "snapshot", "", false},
		{"no matching snapshot", "delete-snapshot", "", false},
		{"different exact id", "delete-snapshot", "", false},
		{"pending", "delete-snapshot", "", false},
		{"delete not confirmed", "delete-snapshot", "<return>false</return>", true},
		{"ambiguous deletion", "delete-snapshot", "<return>true</return><return>true</return>", true},
		{"delete rejected", "delete-snapshot", "<private-sentinel>", true},
		{"create rejected", "snapshot", "<private-sentinel>", true},
		{"failed creation", "snapshot", strings.Replace(created, "completed", "error", 1), true},
		{"recycled creation", "snapshot", strings.Replace(created, "completed", "recoverable", 1), true},
		{"recovering creation", "snapshot", strings.Replace(created, "completed", "recovering", 1), true},
		{"incorrect volume", "snapshot", strings.Replace(created, "vol-aaaaaaaa", "vol-bbbbbbbb", 1), true},
		{"incorrect account", "snapshot", strings.Replace(created, "123456789012", "999999999999", 1), true},
		{"incorrect name", "snapshot", strings.Replace(created, "new-snapshot", "different", 1), true},
		{"reused id", "snapshot", strings.Replace(created, "snap-abcdef12", id, 1), true},
		{"multiple ids", "snapshot", created + "<snapshotId>snap-abcdef13</snapshotId>", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := Machine{ID: "i-12345678", State: "stopped", Disks: []Disk{{Name: "vol-aaaaaaaa"}},
				Actions: []string{tc.action}, Snapshots: []Snapshot{{ID: id, Name: "before-update"}}}
			change := Change{Action: tc.action, Snapshot: "new-snapshot"}
			if change.Action == "delete-snapshot" {
				change.Snapshot = id
			}
			if tc.name == "invalid id" {
				change.Snapshot = "snap-foo&other=1"
				m.Snapshots[0].ID = change.Snapshot
			}
			if tc.name == "running" {
				m.State = "running"
			}
			writes := 0
			listed := false
			c := awsTestClient(t, func(f url.Values) string {
				action := f.Get("Action")
				guest, volume := awsEBSGuest, awsEBSVolume
				if tc.name == "invalid id" || tc.name == "running" {
					t.Fatal("invalid request reached EC2")
				}
				if listed {
					switch tc.name {
					case "root replaced":
						guest = strings.Replace(guest, "vol-aaaaaaaa", "vol-bbbbbbbb", 1)
					case "owner changed":
						guest = strings.ReplaceAll(guest, "123456789012", "999999999999")
						volume = strings.ReplaceAll(volume, "123456789012", "999999999999")
					case "started during lookup":
						guest = strings.Replace(guest, "stopped", "running", 1)
					}
				}
				snapshots := awsSnapshotSet(awsEBSSnapshot)
				switch action {
				case "DescribeInstances":
					if tc.name == "unreadable guest" {
						return "<Error>private-sentinel</Error>"
					}
				case "DescribeSnapshots":
					listed = true
					switch tc.name {
					case "no matching snapshot":
						snapshots = "<snapshotSet/>"
					case "different exact id":
						snapshots = strings.Replace(snapshots, id, "snap-12341234", 1)
					case "new duplicate name":
						snapshots = awsSnapshotSet(created)
					case "recovery in progress":
						snapshots = awsSnapshotSet(strings.Replace(created, "completed", "recovering", 1))
					case "pending":
						snapshots = strings.Replace(snapshots, "completed", "pending", 1)
					}
				case "DeleteSnapshot", "CreateSnapshot":
					writes++
					return awsTestXML(action, tc.reply)
				}
				return awsEBSTestRead(t, f, guest, volume, snapshots)
			})
			err := (awsDriver{}).change(t.Context(), c, m, change)
			if err == nil || strings.Contains(err.Error(), "private-sentinel") || (writes == 1) != tc.write || writes > 1 {
				t.Fatalf("got %d writes, %v", writes, err)
			}
		})
	}
}

func TestAWSOrdersSnapshotsByTimeAndHonoursEitherOwnershipRecord(t *testing.T) {
	newer := strings.NewReplacer("2025-02", "2026-02", "snap-1234567890abcdef0", "snap-abcdef12",
		"before-update", "snap-1234567890abcdef0").Replace(awsEBSSnapshot)
	for _, omit := range []string{"volume", "mapping", "both"} {
		guest, volume := awsEBSGuest, awsEBSVolume
		if omit != "volume" {
			guest = strings.Replace(guest, "<volumeOwnerId>123456789012</volumeOwnerId>", "", 1)
		}
		if omit != "mapping" {
			volume = strings.Replace(volume, "<ownerId>123456789012</ownerId>", "", 1)
		}
		c := awsTestClient(t, func(f url.Values) string {
			if omit == "both" && f.Get("Action") == "DescribeSnapshots" {
				t.Fatal("read snapshots of an unverified volume")
			}
			return awsEBSTestRead(t, f, guest, volume, awsSnapshotSet(awsEBSSnapshot+"</item><item>"+newer))
		})
		m, err := (awsDriver{}).detail(t.Context(), c, Machine{ID: "i-12345678"})
		if err != nil || (omit == "both" && len(m.Snapshots) != 0) ||
			(omit != "both" && (len(m.Snapshots) != 2 || m.Snapshots[0].ID != "snap-abcdef12")) {
			t.Fatalf("omitting owner on %s, %+v, %v", omit, m, err)
		}
	}
}
