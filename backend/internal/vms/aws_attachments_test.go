package vms

import (
	"encoding/xml"
	"net/url"
	"slices"
	"strings"
	"testing"
)

func TestAWSAttachmentReviewIsStableAndRequiresVerifiedPolicies(t *testing.T) {
	var inst awsInstance
	if err := xml.Unmarshal([]byte(awsTestMachine), &inst); err != nil {
		t.Fatal(err)
	}
	inst.State = "stopped"
	rev, ok := inst.attachmentRevision()
	if !ok || rev == "" {
		t.Fatal("expected a complete EC2 storage review")
	}
	slices.Reverse(inst.Devices)
	if other, ok := inst.attachmentRevision(); !ok || rev != other {
		t.Fatal("reordered EBS response invalidated approval")
	}
	for _, policy := range []awsValues{nil, {"true", "false"}, {"unknown"}} {
		inst.Devices[0].Delete = policy
		if slices.Contains(inst.machine("eu-west-2").Actions, "delete") {
			t.Fatal("unverified termination policy permitted deletion")
		}
	}
	inst.Devices[0].Delete = awsValues{"false"}
	inst.Devices[0].ID = inst.Devices[1].ID
	if slices.Contains(inst.machine("eu-west-2").Actions, "delete") {
		t.Fatal("duplicated volume permitted deletion")
	}
}

func TestAWSTerminationRequiresVerifiedNetworkAttachments(t *testing.T) {
	const secondary = `<item><networkInterfaceId>eni-87654321</networkInterfaceId><attachment>
	<attachmentId>eni-attach-87654321</attachmentId><deviceIndex>1</deviceIndex><status>attached</status>
	<deleteOnTermination>false</deleteOnTermination></attachment></item>`
	guest := strings.Replace(awsTestMachine, "</networkInterfaceSet>", secondary+"</networkInterfaceSet>", 1)
	for _, tc := range []struct{ name, old, replacement string }{
		{"complete", "", ""},
		{"no interfaces", "networkInterfaceSet", "missingInterfaces"},
		{"no primary", "<deviceIndex>0", "<deviceIndex>2"},
		{"two primary", "<deviceIndex>1", "<deviceIndex>0"},
		{"unknown position", "<deviceIndex>1</deviceIndex>", ""},
		{"missing ID", "eni-87654321", ""},
		{"conflicting IDs", "eni-87654321", "eni-aaaaaaaa</networkInterfaceId><networkInterfaceId>eni-87654321"},
		{"repeated attachment", "eni-attach-87654321", "eni-attach-12345678"},
		{"transition", "1</deviceIndex><status>attached", "1</deviceIndex><status>detaching"},
		{"missing policy", "<deleteOnTermination>false</deleteOnTermination></attachment>", "</attachment>"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var inst awsInstance
			if err := xml.Unmarshal([]byte(strings.ReplaceAll(guest, tc.old, tc.replacement)), &inst); err != nil {
				t.Fatal(err)
			}
			inst.State = "stopped"
			m := inst.machine("eu-west-2")
			if slices.Contains(m.Actions, "delete") != (tc.name == "complete") || !slices.Contains(m.Actions, "start") {
				t.Fatalf("unexpected controls for %s: %v", tc.name, m.Actions)
			}
		})
	}
}

func TestAWSTerminationRechecksDiskAndNetworkDependencies(t *testing.T) {
	guest := strings.Replace(awsTestMachine, "running", "stopped", 1)
	for _, tc := range []struct{ name, old, changed string }{
		{"flag", "false</deleteOnTermination>", "true</deleteOnTermination>"},
		{"disk", "vol-bbbbbbbb", "vol-cccccccc"},
		{"attach", "</blockDeviceMapping>", `<item><deviceName>/dev/xvdc</deviceName><ebs><volumeId>vol-cccccccc</volumeId><status>attached</status><deleteOnTermination>true</deleteOnTermination></ebs></item></blockDeviceMapping>`},
		{"network", "eni-attach-12345678", "eni-attach-87654321"},
	} {
		for _, phase := range []string{"detail", "dispatch"} {
			t.Run(tc.name+"/"+phase, func(t *testing.T) {
				ctx := t.Context()
				st := vmAccountsFixture(t)
				local := newService(testRunner{})
				t.Cleanup(local.Close)
				cloud := newCloud(NewAccounts(st.Store, st.Sealer), local, awsDriver{})
				t.Cleanup(cloud.Close)
				changing, lookups, writes := false, 0, 0
				c := awsTestClient(t, func(f url.Values) string {
					action := f.Get("Action")
					switch action {
					case "DescribeInstances":
						body := guest
						if changing && f.Get("InstanceId.1") != "" {
							lookups++
							if phase == "detail" || lookups > 1 {
								body = strings.Replace(body, tc.old, tc.changed, 1)
							}
						}
						return awsTestXML(action, awsTestReservation(body))
					case "DescribeInstanceTypes":
						return awsTestXML(action, awsTestPlan)
					case "DescribeVolumes":
						return awsTestXML(action, "<volumeSet/>")
					default:
						writes++
						return awsTestXML(action, "<instancesSet/>")
					}
				})
				cloud.client = c.client
				view := cloud.For(1)
				if err := view.Save(ctx, "aws", "", c.credentials); err != nil {
					t.Fatal(err)
				}
				inv := view.Inventory(ctx, "aws")
				if len(inv.Machines) != 1 {
					t.Fatal("missing fixture")
				}
				m, err := view.Detail(ctx, "aws", inv.Machines[0].ID)
				if err != nil || !slices.Contains(m.Actions, "delete") {
					t.Fatal("fixture is not eligible", err, m.Actions)
				}
				changing = true
				err = view.Change(ctx, "aws", m.ID, Change{Action: "delete", TargetToken: m.TargetToken})
				if err != errConflict || writes != 0 || (phase == "dispatch" && lookups != 2) || (phase == "detail" && lookups != 1) {
					t.Fatalf("termination crossed a change in dependencies: err=%v reads=%d writes=%d", err, lookups, writes)
				}
			})
		}
	}
}
