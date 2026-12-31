package vms

import (
	"fmt"
	"net/url"
	"slices"
	"strings"
	"testing"
)

const awsResizePlan = `<item><instanceType>m6i.large</instanceType><supportedInRegion>true</supportedInRegion>
	<processorInfo><supportedArchitectures><item>x86_64</item></supportedArchitectures></processorInfo>
	<vCpuInfo><defaultVCpus>2</defaultVCpus><defaultCores>1</defaultCores><defaultThreadsPerCore>2</defaultThreadsPerCore></vCpuInfo>
	<memoryInfo><sizeInMiB>8192</sizeInMiB></memoryInfo><bareMetal>false</bareMetal>
	<instanceStorageSupported>false</instanceStorageSupported><hypervisor>nitro</hypervisor>
	<ebsInfo><nvmeSupport>required</nvmeSupport><attachmentLimitType>shared</attachmentLimitType>
		<maximumEbsAttachments>28</maximumEbsAttachments></ebsInfo>
	<networkInfo><enaSupport>required</enaSupport><maximumNetworkInterfaces>3</maximumNetworkInterfaces>
		<ipv4AddressesPerInterface>10</ipv4AddressesPerInterface><ipv6AddressesPerInterface>10</ipv6AddressesPerInterface></networkInfo>
	<supportedRootDeviceTypes><item>ebs</item></supportedRootDeviceTypes>
	<supportedUsageClasses><item>on-demand</item></supportedUsageClasses>
	<supportedVirtualizationTypes><item>hvm</item></supportedVirtualizationTypes>
	<supportedBootModes><item>uefi</item></supportedBootModes></item>`

const awsResizeOffering = `<item><instanceType>m6i.xlarge</instanceType><locationType>availability-zone</locationType>
	<location>eu-west-2a</location></item>`

func awsLargerInstance(xml string) string {
	return strings.NewReplacer("m6i.large", "m6i.xlarge", "8192", "16384", "<defaultVCpus>2", "<defaultVCpus>4",
		"<defaultCores>1", "<defaultCores>2", "<coreCount>1", "<coreCount>2").Replace(xml)
}

func TestAWSResizeUsesOneZonalTypeAndVerifiesResult(t *testing.T) {
	var typePages, zonePages, reads, changes int
	c := awsTestClient(t, func(f url.Values) string {
		action := f.Get("Action")
		switch action {
		case "DescribeInstances":
			reads++
			if changes != 0 {
				return awsEBSTestRead(t, f, awsLargerInstance(awsEBSGuest), "", "")
			}
		case "DescribeInstanceTypes":
			if f.Get("InstanceType.1") == "m6i.large" {
				return awsTestXML(action, "<instanceTypeSet>"+awsResizePlan+"</instanceTypeSet>")
			}
			typePages++
			if f.Get("Filter.1.Name") != "instance-type" || f.Get("Filter.1.Value.1") != "m6i.*" || f.Get("MaxResults") != "100" {
				t.Fatal("unscoped regional type query")
			}
			if typePages == 1 {
				return awsTestXML(action, "<instanceTypeSet>"+awsResizePlan+"</instanceTypeSet><nextToken>types</nextToken>")
			}
			if f.Get("NextToken") != "types" {
				t.Fatal("lost type page")
			}
			target := awsLargerInstance(awsResizePlan)
			otherZone := strings.Replace(target, "m6i.xlarge", "m6i.other", 1)
			return awsTestXML(action, "<instanceTypeSet>"+target+otherZone+"</instanceTypeSet>")
		case "DescribeInstanceTypeOfferings":
			zonePages++
			if f.Get("LocationType") != "availability-zone" || f.Get("Filter.1.Name") != "location" ||
				f.Get("Filter.1.Value.1") != "eu-west-2a" || f.Get("Filter.2.Name") != "instance-type" ||
				f.Get("Filter.2.Value.1") != "m6i.*" || f.Get("MaxResults") != "100" {
				t.Fatal("unscoped Availability Zone query")
			}
			if zonePages == 1 {
				return awsTestXML(action, "<instanceTypeOfferingSet/><nextToken>zones</nextToken>")
			}
			if f.Get("NextToken") != "zones" {
				t.Fatal("lost zone page")
			}
			return awsTestXML(action, "<instanceTypeOfferingSet>"+awsResizeOffering+"</instanceTypeOfferingSet>")
		case "ModifyInstanceAttribute":
			changes++
			if len(f) != 4 || f.Get("InstanceId") != "i-12345678" || f.Get("InstanceType.Value") != "m6i.xlarge" ||
				typePages != 2 || zonePages != 2 || reads != 3 {
				t.Fatal("resize was not limited to the verified type and stopped instance")
			}
			return awsTestXML(action, "<return>true</return>")
		}
		return awsEBSTestRead(t, f, awsEBSGuest, awsEBSVolume, "<snapshotSet/>")
	})
	driver := awsDriver{}
	m, err := driver.detail(t.Context(), c, Machine{ID: "i-12345678"})
	if err != nil || !slices.Contains(m.Actions, "resize") || !slices.Contains(m.Actions, "snapshot") {
		t.Fatalf("stopped machine %+v, %v", m, err)
	}
	if err := driver.change(t.Context(), c, m, Change{Action: "resize", CPUs: 4, MemoryMiB: 16384}); err != nil {
		t.Fatal(err)
	}
	if reads != 4 || changes != 1 {
		t.Fatalf("expected one type change with verification, got %d changes and %d reads", changes, reads)
	}
}

func awsReviewedResize(t *testing.T, guest string, memory int) Machine {
	t.Helper()
	c := awsTestClient(t, func(f url.Values) string {
		return awsEBSTestRead(t, f, guest, "", "")
	})
	inst, err := awsReadInstance(t.Context(), c, "i-12345678")
	if err != nil {
		t.Fatal(err)
	}
	m := inst.machine(c.credentials["region"])
	m.MemoryMiB, m.Actions = memory, []string{"resize"}
	return m
}

func TestAWSResizeRefusals(t *testing.T) {
	other := func(s string) string { return strings.Replace(s, "m6i.xlarge", "m6i.other", 1) }
	for _, tc := range []struct{ name, area, from, to string }{
		{"unreadable instance", "instance", "<reservationSet>", "<bad>"},
		{"conflicting instance IDs", "instance", "<instanceId>", "<instanceId>i-87654321</instanceId><instanceId>"},
		{"already running", "instance", "stopped", "running"},
		{"changed type", "instance", "m6i.large", "m6a.large"},
		{"service control", "instance", "<architecture>", "<operator><managed>true</managed></operator><architecture>"},
		{"spot", "instance", "<architecture>", "<instanceLifecycle>spot</instanceLifecycle><architecture>"},
		{"host tenancy", "instance", "default", "host"},
		{"local zone", "instance", "eu-west-2a", "eu-west-2-lax-1a"},
		{"instance store", "instance", ">ebs<", ">instance-store<"},
		{"managed disk", "instance", "</ebs>", "<operator><managed>true</managed></operator></ebs>"},
		{"custom CPU", "instance", "<threadsPerCore>2", "<threadsPerCore>1"},
		{"hibernation", "instance", "<cpuOptions>", "<hibernationOptions><configured>true</configured></hibernationOptions><cpuOptions>"},
		{"ENA Express", "instance", "<attachment>", "<attachment><enaSrdSpecification><enaSrdEnabled>true</enaSrdEnabled></enaSrdSpecification>"},
		{"custom queue allocation", "instance", "<attachment>", "<attachment><enaQueueCount>1</enaQueueCount>"},
		{"wrong memory", "target", "16384", "32768"},
		{"wrong CPU", "target", "<defaultVCpus>4", "<defaultVCpus>8"},
		{"wrong family", "target", "m6i.xlarge", "m6id.xlarge"},
		{"wrong architecture", "target", "x86_64", "arm64"},
		{"wrong virtualization", "target", "hvm", "paravirtual"},
		{"wrong boot mode", "target", "uefi", "legacy-bios"},
		{"wrong hypervisor", "target", "nitro", "xen"},
		{"network adapter", "target", "<enaSupport>required", "<enaSupport>unsupported"},
		{"storage driver", "target", "<nvmeSupport>required", "<nvmeSupport>unsupported"},
		{"no attachment space", "target", "<maximumEbsAttachments>28", "<maximumEbsAttachments>1"},
		{"unknown attachment limit", "target", "shared", "unknown"},
		{"no interface space", "target", "<maximumNetworkInterfaces>3", "<maximumNetworkInterfaces>0"},
		{"no address space", "target", "<ipv4AddressesPerInterface>10", "<ipv4AddressesPerInterface>0"},
		{"local storage", "target", "<instanceStorageSupported>false", "<instanceStorageSupported>true"},
		{"accelerator", "target", "<networkInfo>", "<gpuInfo/><networkInfo>"},
		{"bare metal", "target", "<bareMetal>false", "<bareMetal>true"},
		{"not on demand", "target", "on-demand", "spot"},
		{"not in region", "target", "<supportedInRegion>true", "<supportedInRegion>false"},
		{"missing zone", "zones", awsResizeOffering, ""},
		{"different zone", "zones", "eu-west-2a", "eu-west-2b"},
		{"conflicting zone", "zones", "<location>", "<location>eu-west-2b</location><location>"},
		{"conflicting offering", "zones", "<instanceType>", "<instanceType>m6i.2xlarge</instanceType><instanceType>"},
		{"regional offering", "zones", "availability-zone", "region"},
		{"repeated offering", "zones", awsResizeOffering, awsResizeOffering + awsResizeOffering},
		{"ambiguous types", "zones", awsResizeOffering, awsResizeOffering + other(awsResizeOffering)},
		{"stale state", "fresh", "stopped", "running"},
		{"replaced disk", "fresh", "vol-aaaaaaaa", "vol-bbbbbbbb"},
		{"replaced interface", "fresh", "eni-12345678", "eni-87654321"},
		{"unreadable final state", "fresh", "<reservationSet>", "<bad>"},
		{"incomplete types", "typeEnd", "</instanceTypeSet>", "</instanceTypeSet><nextToken>cycle</nextToken>"},
		{"incomplete offerings", "zoneEnd", "</instanceTypeOfferingSet>", "</instanceTypeOfferingSet><nextToken>cycle</nextToken>"},
		{"missing confirmation", "reply", "<return>true</return>", ""},
		{"invalid response", "reply", "<return>true</return>", "<bad>"},
		{"ambiguous confirmation", "reply", "<return>true</return>", "<return>false</return><return>true</return>"},
		{"wrong result", "after", "m6i.xlarge", "m6i.large"},
		{"wrong final topology", "after", "<coreCount>2", "<coreCount>1"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			data := map[string]string{
				"instance": awsEBSGuest, "fresh": awsEBSGuest, "after": awsLargerInstance(awsEBSGuest),
				"target": awsLargerInstance(awsResizePlan), "zones": awsResizeOffering, "reply": "<return>true</return>",
				"typeEnd": "</instanceTypeSet>", "zoneEnd": "</instanceTypeOfferingSet>",
			}
			data[tc.area] = strings.Replace(data[tc.area], tc.from, tc.to, 1)
			if tc.name == "ambiguous types" {
				data["target"] += other(data["target"])
			}
			mutates := tc.area == "reply" || tc.area == "after"
			reads, changes := 0, 0
			c := awsTestClient(t, func(f url.Values) string {
				action := f.Get("Action")
				switch action {
				case "DescribeInstances":
					reads++
					if changes > 0 {
						return awsTestXML(action, data["after"])
					}
					if reads > 1 {
						return awsTestXML(action, data["fresh"])
					}
					return awsTestXML(action, data["instance"])
				case "DescribeInstanceTypes":
					return awsTestXML(action, "<instanceTypeSet>"+awsResizePlan+data["target"]+data["typeEnd"])
				case "DescribeInstanceTypeOfferings":
					return awsTestXML(action, "<instanceTypeOfferingSet>"+data["zones"]+data["zoneEnd"])
				case "ModifyInstanceAttribute":
					changes++
					return awsTestXML(action, data["reply"])
				default:
					t.Fatalf("unexpected operation %q", action)
					return ""
				}
			})
			m := awsReviewedResize(t, awsEBSGuest, 8192)
			err := (awsDriver{}).change(t.Context(), c, m, Change{Action: "resize", CPUs: 4, MemoryMiB: 16384})
			if err == nil || (changes == 1) != mutates || changes > 1 {
				t.Fatalf("got %d writes, %v", changes, err)
			}
		})
	}
}

func TestAWSResizeNoImplicitChange(t *testing.T) {
	c := awsTestClient(t, func(url.Values) string { t.Fatal("unexpected request"); return "" })
	m := Machine{ID: "i-12345678", State: "stopped", CPUs: 2, MemoryMiB: 8192, Actions: []string{"resize"}}
	for _, change := range []Change{
		{Action: "resize", CPUs: 2, MemoryMiB: 8192},
		{Action: "resize", CPUs: 4}, {Action: "resize", MemoryMiB: 16384},
		{Action: "resize", CPUs: 4, MemoryMiB: 16384, Snapshot: "anything"},
	} {
		if err := (awsDriver{}).change(t.Context(), c, m, change); err == nil {
			t.Fatal("accepted a no-op or invalid allocation")
		}
	}
}

func TestAWSResizeCountsDelegatedPrefixesPerInterface(t *testing.T) {
	// The current m6i.xlarge has 15 slots per family, the requested
	// m6i.large has 10. Each family already has one address on this ENI.
	before := strings.ReplaceAll(awsLargerInstance(awsResizePlan), "PerInterface>10", "PerInterface>15")
	guest := func(v4, v6 int) string {
		var nic strings.Builder
		nic.WriteString(`<privateIpAddressesSet><item><privateIpAddress>10.0.0.7</privateIpAddress>
			<primary>true</primary></item></privateIpAddressesSet>
			<ipv6AddressesSet><item><ipv6Address>2600:1f16:115:200::7</ipv6Address></item></ipv6AddressesSet>
			<ipv4PrefixSet>`)
		for i := range v4 {
			fmt.Fprintf(&nic, "<item><ipv4Prefix>10.0.0.%d/28</ipv4Prefix></item>", 16*(i+1))
		}
		nic.WriteString("</ipv4PrefixSet><ipv6PrefixSet>")
		for i := range v6 {
			fmt.Fprintf(&nic, "<item><ipv6Prefix>2600:1f16:115:200:%x::/80</ipv6Prefix></item>", i+1)
		}
		nic.WriteString("</ipv6PrefixSet>")
		return strings.Replace(awsEBSGuest, "<attachment>", nic.String()+"<attachment>", 1)
	}
	for _, tc := range []struct {
		name               string
		initial4, initial6 int
		final4, final6     int
		wantWrite          bool
	}{
		{"exact fit", 9, 9, 9, 9, true},
		{"IPv4 overflow", 10, 0, 10, 0, false},
		{"IPv6 overflow", 0, 10, 0, 10, false},
		{"new IPv4 after lookup", 9, 9, 10, 9, false},
		{"new IPv6 after lookup", 9, 9, 9, 10, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			reads, writes := 0, 0
			c := awsTestClient(t, func(f url.Values) string {
				action := f.Get("Action")
				switch action {
				case "DescribeInstances":
					reads++
					if writes > 0 {
						return awsTestXML(action, guest(tc.final4, tc.final6))
					}
					if reads == 1 {
						return awsTestXML(action, awsLargerInstance(guest(tc.initial4, tc.initial6)))
					}
					return awsTestXML(action, awsLargerInstance(guest(tc.final4, tc.final6)))
				case "DescribeInstanceTypes":
					return awsTestXML(action, "<instanceTypeSet>"+before+awsResizePlan+"</instanceTypeSet>")
				case "DescribeInstanceTypeOfferings":
					return awsTestXML(action, "<instanceTypeOfferingSet>"+strings.Replace(awsResizeOffering, "m6i.xlarge", "m6i.large", 1)+"</instanceTypeOfferingSet>")
				case "ModifyInstanceAttribute":
					writes++
					if !tc.wantWrite || reads != 2 || f.Get("InstanceType.Value") != "m6i.large" {
						t.Fatal("changed to an unverified type")
					}
					return awsTestXML(action, "<return>true</return>")
				}
				t.Fatalf("unexpected resize request %s", action)
				return ""
			})
			m := awsReviewedResize(t, awsLargerInstance(guest(tc.initial4, tc.initial6)), 16384)
			err := (awsDriver{}).change(t.Context(), c, m, Change{Action: "resize", CPUs: 2, MemoryMiB: 8192})
			if (err == nil) != tc.wantWrite || (writes == 1) != tc.wantWrite || (tc.initial4 == 9 && tc.initial6 == 9 && reads < 2) {
				t.Fatalf("prefix limit check made %d reads, %d writes, got %v", reads, writes, err)
			}
		})
	}
}
