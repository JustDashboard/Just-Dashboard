package vms

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/aws/signer/v4"
)

type awsTestTransport func(*http.Request) (*http.Response, error)

func (f awsTestTransport) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }

func awsTestClient(t *testing.T, reply func(url.Values) string) cloudClient {
	t.Helper()
	credentials := CloudCredentials{
		"region": "eu-west-2", "accessKeyId": "ASIA" + strings.Repeat("A", 16),
		"secretAccessKey": strings.Repeat("b", 40), "sessionToken": "test-session+/=",
	}
	transport := awsTestTransport(func(req *http.Request) (*http.Response, error) {
		t.Helper()
		defer req.Body.Close()
		body, err := io.ReadAll(req.Body)
		if err != nil || req.Method != "POST" || req.URL.String() != "https://ec2."+credentials["region"]+".amazonaws.com/" ||
			!strings.HasPrefix(req.Header.Get("Content-Type"), "application/x-www-form-urlencoded") || req.ContentLength != int64(len(body)) {
			t.Fatal("unexpected EC2 transport or body")
		}

		// Sign a fresh request using only the transmitted bytes, timestamp
		// and test credentials. This catches changes made after signing.
		stamp, err := time.Parse("20060102T150405Z", req.Header.Get("X-Amz-Date"))
		if err != nil {
			t.Fatal("invalid signing timestamp")
		}
		check, err := http.NewRequestWithContext(req.Context(), req.Method, req.URL.String(), bytes.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		check.Header.Set("Content-Type", req.Header.Get("Content-Type"))
		key := aws.Credentials{
			AccessKeyID: credentials["accessKeyId"], SecretAccessKey: credentials["secretAccessKey"],
			SessionToken: credentials["sessionToken"],
		}
		sum := sha256.Sum256(body)
		if err := v4.NewSigner().SignHTTP(req.Context(), key, check, hex.EncodeToString(sum[:]), "ec2", credentials["region"], stamp); err != nil {
			t.Fatal("unable to sign test request")
		}
		if auth := req.Header.Get("Authorization"); !strings.HasPrefix(auth, "AWS4-HMAC-SHA256 Credential=") ||
			auth != check.Header.Get("Authorization") || req.Header.Get("X-Amz-Security-Token") != key.SessionToken {
			t.Fatal("EC2 did not sign the outgoing request with the configured credentials and region")
		}
		form, err := url.ParseQuery(string(body))
		if err != nil || form.Get("Version") != "2016-11-15" || form.Get("Action") == "" {
			t.Fatal("invalid EC2 Query envelope")
		}
		for _, value := range []string{key.AccessKeyID, key.SecretAccessKey, key.SessionToken} {
			if value != "" && strings.Contains(string(body), url.QueryEscape(value)) {
				t.Fatal("credential in EC2 form")
			}
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(reply(form)))}, nil
	})
	return cloudClient{provider: "aws", credentials: credentials, client: &http.Client{Transport: transport}}
}

func awsTestXML(action, content string) string {
	return "<" + action + `Response xmlns="http://ec2.amazonaws.com/doc/2016-11-15/">` + content + "</" + action + "Response>"
}

func awsTestReservation(instances string) string {
	return "<reservationSet><item><instancesSet>" + instances + "</instancesSet></item></reservationSet>"
}

const awsTestMachine = `<item>
	<instanceId>i-0123456789abcdef0</instanceId><instanceState><name>running</name></instanceState>
	<instanceType>m6i.large</instanceType><placement><availabilityZone>eu-west-2a</availabilityZone></placement>
	<rootDeviceType>ebs</rootDeviceType><rootDeviceName>/dev/xvda</rootDeviceName><platformDetails>Linux/UNIX</platformDetails>
	<cpuOptions><coreCount>1</coreCount><threadsPerCore>2</threadsPerCore></cpuOptions>
	<ipAddress>54.194.252.215</ipAddress><privateIpAddress>10.0.0.7</privateIpAddress>
	<networkInterfaceSet><item>
		<networkInterfaceId>eni-12345678</networkInterfaceId><attachment><attachmentId>eni-attach-12345678</attachmentId>
		<deviceIndex>0</deviceIndex><status>attached</status><deleteOnTermination>true</deleteOnTermination></attachment><macAddress>02:aa:bb:cc:dd:ee</macAddress>
		<subnetId>subnet-12345678</subnetId><association><publicIp>54.194.252.215</publicIp></association>
		<privateIpAddress>10.0.0.7</privateIpAddress><privateIpAddressesSet>
			<item><privateIpAddress>10.0.0.8</privateIpAddress></item>
			<item><privateIpAddress>127.0.0.1</privateIpAddress></item>
		</privateIpAddressesSet>
		<ipv6AddressesSet><item><ipv6Address>2001:db8::2</ipv6Address></item></ipv6AddressesSet>
	</item></networkInterfaceSet>
	<blockDeviceMapping>
		<item><deviceName>/dev/xvda</deviceName><ebs><status>attached</status><volumeId>vol-aaaaaaaa</volumeId><deleteOnTermination>true</deleteOnTermination></ebs></item>
		<item><deviceName>/dev/xvdb</deviceName><ebs><status>attached</status><volumeId>vol-bbbbbbbb</volumeId><deleteOnTermination>false</deleteOnTermination></ebs></item>
	</blockDeviceMapping>
	<tagSet><item><key>Name</key><value>App &amp; API</value></item>
		<item><key>password</key><value>private-sentinel</value></item></tagSet>
	<iamInstanceProfile><arn>private-sentinel</arn></iamInstanceProfile><clientToken>private-sentinel</clientToken>
</item>`

const awsTestPlan = `<instanceTypeSet><item><instanceType>m6i.large</instanceType>
	<instanceStorageSupported>false</instanceStorageSupported>
	<processorInfo><supportedArchitectures><item>x86_64</item></supportedArchitectures></processorInfo>
	<vCpuInfo><defaultVCpus>2</defaultVCpus></vCpuInfo><memoryInfo><sizeInMiB>8192</sizeInMiB></memoryInfo>
	<supportedRootDeviceTypes><item>ebs</item></supportedRootDeviceTypes>
	<supportedUsageClasses><item>on-demand</item><item>spot</item></supportedUsageClasses>
	<supportedVirtualizationTypes><item>hvm</item></supportedVirtualizationTypes>
	<bareMetal>false</bareMetal></item></instanceTypeSet>`

func TestAWSInventoryAndDetail(t *testing.T) {
	driver := awsDriver{}
	calls := 0
	client := awsTestClient(t, func(form url.Values) string {
		calls++
		action := form.Get("Action")
		switch action {
		case "DescribeInstances":
			if id := form.Get("InstanceId.1"); id != "" {
				if id != "i-0123456789abcdef0" || len(form) != 3 {
					t.Fatal("detail lookup should only specify one ID")
				}
				return awsTestXML(action, awsTestReservation(awsTestMachine))
			}
			if form.Get("MaxResults") != "100" || form.Get("Filter.1.Name") != "instance-state-name" ||
				form.Get("Filter.1.Value.2") != "running" || form.Get("Filter.1.Value.4") != "stopped" {
				t.Fatal("missing regional inventory limits")
			}
			if calls == 1 {
				return awsTestXML(action, awsTestReservation(awsTestMachine)+"<nextToken>opaque+/=&amp;v</nextToken>")
			}
			if form.Get("NextToken") != "opaque+/=&v" {
				t.Fatal("opaque cursor did not round trip")
			}
			return awsTestXML(action, awsTestReservation(`
				<item><instanceId>i-12345678</instanceId><rootDeviceType>ebs</rootDeviceType><instanceState><name>stopped</name></instanceState></item>
				<item><instanceId>i-aabbccdd</instanceId><instanceState><name>terminated</name></instanceState></item>`))
		case "DescribeInstanceTypes":
			if form.Get("InstanceType.1") != "m6i.large" {
				t.Fatal("unscoped type request")
			}
			return awsTestXML(action, awsTestPlan)
		case "DescribeVolumes":
			if form.Get("VolumeId.1") != "vol-aaaaaaaa" || form.Get("VolumeId.2") != "vol-bbbbbbbb" {
				t.Fatal("unscoped volumes request")
			}
			return awsTestXML(action, `<volumeSet>
				<item><volumeId>vol-bbbbbbbb</volumeId><size>48</size></item>
				<item><volumeId>vol-aaaaaaaa</volumeId><size>16</size></item></volumeSet>`)
		}
		t.Fatalf("unexpected API %q", action)
		return ""
	})
	machines, err := driver.list(t.Context(), client)
	if err != nil || calls != 2 || len(machines) != 2 {
		t.Fatalf("inventory returned %d machines in %d calls, %v", len(machines), calls, err)
	}
	if machines[1].Name != "i-12345678" || !slices.Equal(machines[1].Actions, []string{"start"}) {
		t.Fatalf("stopped instance %+v", machines[1])
	}
	m, err := driver.detail(t.Context(), client, machines[0])
	if err != nil || calls != 5 || m.Name != "App & API" || m.State != "running" || m.OS != "Linux/UNIX" ||
		m.CPUs != 2 || m.MemoryMiB != 8192 || m.DiskGiB != 64 || !strings.Contains(m.Project, "eu-west-2a") ||
		!slices.Equal(m.Actions, []string{"shutdown", "force-stop"}) {
		t.Fatalf("instance detail %+v, %v", m, err)
	}
	if len(m.Disks) != 2 || m.Disks[0].SizeGiB != 16 || !strings.Contains(m.Disks[0].Format, "deleted") ||
		m.Disks[1].SizeGiB != 48 || strings.Contains(m.Disks[1].Format, "deleted") {
		t.Fatalf("wrong volume mapping %+v", m.Disks)
	}
	if len(m.Networks) != 1 || m.Networks[0].Network != "subnet-12345678" ||
		!slices.Equal(m.Addresses, []string{"54.194.252.215"}) ||
		!slices.Equal(m.Networks[0].Addresses, []string{"54.194.252.215", "10.0.0.7", "10.0.0.8", "2001:db8::2"}) {
		t.Fatalf("network mapping %+v", m)
	}
	data, err := json.Marshal(m)
	if err != nil || bytes.Contains(data, []byte("private-sentinel")) {
		t.Fatal("private EC2 metadata left the adapter")
	}
}

func TestAWSCredentialsAndRegionalBoundary(t *testing.T) {
	driver := awsDriver{}
	provider := driver.info()
	if provider.ID != "aws" || !provider.Cloud || provider.Create != "cloud" || len(provider.Fields) != 4 ||
		!provider.Fields[2].Secret || !provider.Fields[3].Secret || !provider.Fields[3].Optional {
		t.Fatal("incorrect EC2 connection schema")
	}
	for _, test := range []struct{ field, value string }{
		{"region", "eu-west-2.example.com"}, {"region", "us-east-1@host.invalid/"},
		{"region", "cn-north-1"}, {"region", "us-gov-east-1"}, {"region", "eu-west-99"},
		{"accessKeyId", "bad"}, {"secretAccessKey", ""}, {"sessionToken", ""},
		{"sessionToken", "one\r\nX-Fake: two"}, {"sessionToken", strings.Repeat("x", 16385)},
	} {
		c := awsTestClient(t, func(url.Values) string { t.Fatal("invalid credentials reached the wire"); return "" })
		c.credentials[test.field] = test.value
		if _, err := driver.list(t.Context(), c); err == nil {
			t.Errorf("accepted invalid %s", test.field)
		}
	}
	c := awsTestClient(t, func(url.Values) string { return awsTestXML("DescribeInstances", "<reservationSet/>") })
	c.credentials["accessKeyId"] = "AKIA" + strings.Repeat("B", 16)
	delete(c.credentials, "sessionToken")
	for _, region := range provider.Fields[0].Options {
		c.credentials["region"] = region.Value
		if machines, err := driver.list(t.Context(), c); err != nil || len(machines) != 0 {
			t.Errorf("empty regional inventory %q, %v", region.Value, err)
		}
	}
}

func TestAWSRejectsPartialInventory(t *testing.T) {
	for _, test := range []struct {
		name      string
		body      string
		wantCalls int
	}{
		{"missing set", "", 1},
		{"empty reservation", awsTestReservation(""), 1},
		{"malformed ID", awsTestReservation("<item><instanceId>i-bad</instanceId></item>"), 1},
		{"duplicate ID", awsTestReservation(awsTestMachine + awsTestMachine), 1},
		{"repeated cursor", "<reservationSet/><nextToken>again</nextToken>", 2},
		{"ambiguous cursor", "<reservationSet/><nextToken>again</nextToken><nextToken/>", 1},
		{"never ends", "<reservationSet/><nextToken>page-%d</nextToken>", 20},
		{"partial XML", "<reservationSet><item>private-sentinel", 1},
	} {
		t.Run(test.name, func(t *testing.T) {
			calls := 0
			c := awsTestClient(t, func(form url.Values) string {
				calls++
				body := test.body
				if test.name == "never ends" {
					body = fmt.Sprintf(body, calls)
				}
				return awsTestXML(form.Get("Action"), body)
			})
			machines, err := (awsDriver{}).list(t.Context(), c)
			if err == nil || machines != nil || calls != test.wantCalls || strings.Contains(err.Error(), "private-sentinel") {
				t.Fatalf("unsafe partial result, count %d calls %d err %v", len(machines), calls, err)
			}
		})
	}
}

func TestAWSNoRedirectsOrRawErrors(t *testing.T) {
	for _, status := range []int{307, 403, 500, 200} {
		calls := 0
		c := awsTestClient(t, nil)
		c.client.Transport = awsTestTransport(func(r *http.Request) (*http.Response, error) {
			defer r.Body.Close()
			calls++
			if calls > 1 {
				t.Fatal("attempted to follow an EC2 redirect")
			}
			return &http.Response{StatusCode: status, Header: http.Header{"Location": {"https://example.invalid/"}},
				Body: io.NopCloser(strings.NewReader("<Error><Message>private-sentinel</Message></Error>"))}, nil
		})
		if _, err := (awsDriver{}).list(t.Context(), c); err == nil || strings.Contains(err.Error(), "private-sentinel") || calls != 1 {
			t.Errorf("unsafe status %d response %v", status, err)
		}
	}
}

func TestAWSLifecycle(t *testing.T) {
	for _, test := range []struct{ state, verb, action string }{
		{"running", "shutdown", "StopInstances"}, {"running", "force-stop", "StopInstances"},
		{"stopped", "start", "StartInstances"}, {"stopped", "delete", "TerminateInstances"},
	} {
		t.Run(test.verb, func(t *testing.T) {
			const id = "i-0123456789abcdef0"
			guest := strings.Replace(awsTestMachine, "running", test.state, 1)
			reads, types, writes := 0, 0, 0
			c := awsTestClient(t, func(form url.Values) string {
				switch form.Get("Action") {
				case "DescribeInstances":
					reads++
					if form.Get("InstanceId.1") != id {
						t.Fatal("wrong power target")
					}
					return awsTestXML("DescribeInstances", awsTestReservation(guest))
				case "DescribeInstanceTypes":
					types++
					if form.Get("InstanceType.1") != "m6i.large" {
						t.Fatal("unscoped hardware check")
					}
					return awsTestXML("DescribeInstanceTypes", awsTestPlan)
				case "DescribeVolumes":
					return awsTestXML("DescribeVolumes", "<volumeSet/>")
				}
				writes++
				if form.Get("Action") != test.action || form.Get("InstanceId.1") != id || form.Has("Force") ||
					(form.Get("SkipOsShutdown") == "true") != (test.verb == "force-stop") || form.Has("InstanceId.2") ||
					reads != 2 || (test.action == "StopInstances" && types != 2) {
					t.Fatal("unexpected EC2 power request")
				}
				return awsTestXML(test.action, "<instancesSet><item><instanceId>"+id+"</instanceId></item></instancesSet>")
			})
			m, err := (awsDriver{}).detail(t.Context(), c, Machine{ID: id})
			if err != nil {
				t.Fatal(err)
			}
			if err := (awsDriver{}).change(t.Context(), c, m, Change{Action: test.verb}); err != nil || writes != 1 {
				t.Fatalf("power action failed, %d writes, %v", writes, err)
			}
		})
	}
	for _, inst := range []awsInstance{
		{Root: "ebs", State: "pending"}, {Root: "ebs", State: "stopping"},
		{Root: "instance-store", State: "running"}, {Root: "ebs", State: "running", Managed: true},
	} {
		if len(inst.machine("eu-west-2").Actions) != 0 {
			t.Fatal("offered actions for a transitioning or managed instance")
		}
	}
	driver := awsDriver{}
	c := awsTestClient(t, func(url.Values) string { t.Fatal("unsafe power request"); return "" })
	m := awsInstance{ID: "i-aaaaaaaa", State: "running", Root: "ebs"}.machine("eu-west-2")
	for _, change := range []Change{{Action: "delete"}, {Action: "restart"}, {Action: "shutdown", Snapshot: "x"}} {
		if driver.change(t.Context(), c, m, change) == nil {
			t.Fatal("unsafe power change accepted")
		}
	}
	c = awsTestClient(t, func(form url.Values) string {
		return awsTestXML(form.Get("Action"), awsTestReservation(awsTestMachine))
	})
	if _, err := driver.detail(t.Context(), c, m); !errors.Is(err, errConflict) {
		t.Fatalf("accepted a different instance, %v", err)
	}
}

func TestAWSRefusesStaleOrUnconfirmedActions(t *testing.T) {
	driver := awsDriver{}
	m := awsInstance{ID: "i-0123456789abcdef0", State: "stopped", Root: "ebs"}.machine("eu-west-2")
	c := awsTestClient(t, func(form url.Values) string {
		if form.Get("Action") != "DescribeInstances" {
			t.Fatal("tried to terminate a restarted instance")
		}
		return awsTestXML("DescribeInstances", awsTestReservation(awsTestMachine))
	})
	// A caller might still hold termination approval from an earlier read.
	m.Actions = append(m.Actions, "delete")
	if err := driver.change(t.Context(), c, m, Change{Action: "delete"}); err != errConflict {
		t.Fatalf("expected stale power state, got %v", err)
	}
	for _, reply := range []string{
		awsTestXML("StartInstances", "<instancesSet/>"),
		awsTestXML("StartInstances", "<instancesSet><item><instanceId>i-aaaaaaaa</instanceId></item></instancesSet>"),
		awsTestXML("StartInstances", "<instancesSet><item><instanceId>"+m.ID+"</instanceId></item><item/></instancesSet>"),
		awsTestXML("StartInstances", "<instancesSet><item><instanceId>"+m.ID+"</instanceId></item></instancesSet>") + "<Error/>",
	} {
		writes := 0
		c = awsTestClient(t, func(f url.Values) string {
			if f.Get("Action") == "DescribeInstances" {
				return awsTestXML("DescribeInstances", awsTestReservation(`<item><instanceId>`+m.ID+`</instanceId>
					<rootDeviceType>ebs</rootDeviceType><instanceState><name>stopped</name></instanceState></item>`))
			}
			writes++
			return reply
		})
		if err := driver.change(t.Context(), c, m, Change{Action: "start"}); err == nil || writes != 1 {
			t.Fatal("accepted a missing, mismatched or ambiguous mutation response")
		}
	}
}

func TestAWSOptionalDetailReadGrantsAndCancellation(t *testing.T) {
	for _, stop := range []bool{false, true} {
		ctx, cancel := context.WithCancel(t.Context())
		c := awsTestClient(t, func(form url.Values) string {
			if form.Get("Action") == "DescribeInstances" {
				return awsTestXML("DescribeInstances", awsTestReservation(awsTestMachine))
			}
			if stop {
				cancel()
			}
			return "<Error>private-sentinel</Error>"
		})
		m, err := (awsDriver{}).detail(ctx, c, Machine{ID: "i-0123456789abcdef0"})
		cancel()
		if stop {
			if err != errTimeout || len(m.Actions) != 0 {
				t.Fatalf("expired inventory yielded actionable detail %v, %v", m.Actions, err)
			}
		} else if err != nil || m.MemoryMiB != 0 || m.DiskGiB != 0 || len(m.Disks) != 2 || m.CPUs != 2 || m.State != "running" ||
			len(m.Actions) != 0 || !strings.Contains(m.Note, "DescribeInstanceTypes") || strings.Contains(m.Note, "private-sentinel") {
			t.Fatalf("optional metadata failure hid the instance or fabricated capacity, %+v, %v", m, err)
		}
	}
}

func TestAWSStopRequiresVerifiedEBSOnlyHardware(t *testing.T) {
	const flag = "<instanceStorageSupported>false</instanceStorageSupported>"
	const nvme = `<instanceStorageInfo><totalSizeInGB>118</totalSizeInGB>
		<disks><item><sizeInGB>118</sizeInGB><count>1</count><type>ssd</type></item></disks>
		<nvmeSupport>required</nvmeSupport></instanceStorageInfo>`
	for _, tc := range []struct{ name, instanceType, storage, warning string }{
		{"automatic NVMe", "m6id.large", "<instanceStorageSupported>true</instanceStorageSupported>" + nvme, "instance store"},
		{"instance store", "m6id.large", "<instanceStorageSupported>true</instanceStorageSupported>", "instance store"},
		{"inconsistent hardware", "m6id.large", flag + nvme, "instance store"},
		{"missing storage flag", "m6i.large", "", "DescribeInstanceTypes"},
		{"conflicting flags", "m6id.large", "<instanceStorageSupported>true</instanceStorageSupported>" + flag, "DescribeInstanceTypes"},
		{"permission denied", "m6i.large", flag, "DescribeInstanceTypes"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			guest := strings.NewReplacer("stopped", "running", "m6i.large", tc.instanceType).Replace(awsEBSGuest)
			plan := strings.NewReplacer("m6i.large", tc.instanceType, flag, tc.storage).Replace(awsTestPlan)
			typeReads := 0
			denied := false
			c := awsTestClient(t, func(f url.Values) string {
				denied = false
				if f.Get("Action") == "DescribeInstanceTypes" {
					if f.Get("InstanceType.1") != tc.instanceType {
						t.Fatal("wrong hardware check")
					}
					typeReads++
					if tc.name == "permission denied" {
						denied = true
						return "<Error>private-sentinel</Error>"
					}
					return awsTestXML("DescribeInstanceTypes", plan)
				}
				return awsEBSTestRead(t, f, guest, awsEBSVolume, awsSnapshotSet(awsEBSSnapshot))
			})
			transport := c.client.Transport
			c.client.Transport = awsTestTransport(func(r *http.Request) (*http.Response, error) {
				resp, err := transport.RoundTrip(r)
				if denied {
					resp.StatusCode = http.StatusForbidden
				}
				return resp, err
			})
			driver := awsDriver{}
			m, err := driver.detail(t.Context(), c, Machine{ID: "i-12345678"})
			if err != nil || m.State != "running" || !slices.Equal(m.Actions, []string{"delete-snapshot"}) ||
				!strings.Contains(m.Note, tc.warning) || strings.Contains(m.Note, "private-sentinel") ||
				len(m.Snapshots) != 1 || len(m.Disks) != 1 || m.DiskGiB != 16 {
				t.Fatalf("unsafe stop or lost EBS details: %+v, %v", m, err)
			}
			// Even a stale list of actions cannot bypass the final type check.
			m.Actions = []string{"shutdown", "force-stop"}
			for _, action := range m.Actions {
				if err := driver.change(t.Context(), c, m, Change{Action: action}); err == nil {
					t.Fatalf("unsafe %s accepted", action)
				}
			}
			if typeReads != 3 {
				t.Fatalf("got %d storage checks", typeReads)
			}
		})
	}
}

func TestAWSSpotPowerAndTerminationNeedRequestEligibility(t *testing.T) {
	for _, marker := range []string{
		"<instanceLifecycle>spot</instanceLifecycle>",
		"<spotInstanceRequestId>sir-12345678</spotInstanceRequestId>",
		"<instanceLifecycle>spot</instanceLifecycle><spotInstanceRequestId>sir-12345678</spotInstanceRequestId>",
	} {
		for _, state := range []string{"running", "stopped"} {
			guest := strings.NewReplacer("stopped", state, "<architecture>", marker+"<architecture>").Replace(awsEBSGuest)
			c := awsTestClient(t, func(f url.Values) string {
				if f.Get("Action") == "DescribeInstances" && !f.Has("InstanceId.1") {
					return awsTestXML("DescribeInstances", guest)
				}
				return awsEBSTestRead(t, f, guest, awsEBSVolume, awsSnapshotSet(awsEBSSnapshot))
			})
			driver := awsDriver{}
			list, err := driver.list(t.Context(), c)
			if err != nil || len(list) != 1 || len(list[0].Actions) != 0 || !strings.Contains(list[0].Note, "Spot") {
				t.Fatalf("unsafe Spot inventory: %+v, %v", list, err)
			}
			m, err := driver.detail(t.Context(), c, list[0])
			if err != nil || m.State != state || len(m.Snapshots) != 1 || !slices.Contains(m.Actions, "delete-snapshot") ||
				!strings.Contains(m.Note, "Spot") || slices.Contains(m.Actions, "resize") {
				t.Fatalf("unexpected Spot detail: %+v, %v", m, err)
			}
			for _, action := range []string{"shutdown", "force-stop", "start", "delete"} {
				if slices.Contains(m.Actions, action) {
					t.Fatalf("offered %s without verifying the Spot request", action)
				}
				stale := m
				stale.Actions = []string{action}
				if err := driver.change(t.Context(), c, stale, Change{Action: action}); err != errConflict {
					t.Fatalf("accepted stale %s on a %s Spot instance: %v", action, state, err)
				}
			}
		}
	}
}

func TestAWSChangeRechecksReviewedOwnerAndHardware(t *testing.T) {
	ctx := t.Context()
	st := vmAccountsFixture(t)
	local := newService(testRunner{})
	t.Cleanup(local.Close)
	cloud := newCloud(NewAccounts(st.Store, st.Sealer), local, awsDriver{})
	t.Cleanup(cloud.Close)
	owner := "123456789012"
	types, writes := 0, 0
	c := awsTestClient(t, func(f url.Values) string {
		action := f.Get("Action")
		switch action {
		case "DescribeInstances":
			guest := strings.Replace(awsTestReservation(awsTestMachine), "<instancesSet>", "<ownerId>"+owner+"</ownerId><instancesSet>", 1)
			return awsTestXML(action, guest)
		case "DescribeInstanceTypes":
			types++
			// Storage evidence disappears between fresh detail and dispatch.
			if types == 4 {
				return awsTestXML(action, strings.Replace(awsTestPlan, "<instanceStorageSupported>false</instanceStorageSupported>", "", 1))
			}
			return awsTestXML(action, awsTestPlan)
		case "DescribeVolumes":
			return awsTestXML(action, "<volumeSet/>")
		case "StopInstances":
			writes++
			return awsTestXML(action, "<instancesSet><item><instanceId>i-0123456789abcdef0</instanceId></item></instancesSet>")
		}
		t.Fatalf("unexpected request %q", action)
		return ""
	})
	cloud.client = c.client
	view := cloud.For(1)
	if err := view.Save(ctx, "aws", "", c.credentials); err != nil {
		t.Fatal(err)
	}
	inv := view.Inventory(ctx, "")
	if len(inv.Machines) != 1 || len(inv.Machines[0].Actions) != 0 {
		t.Fatal("inventory offered stop before the hardware check")
	}
	m, err := view.Detail(ctx, "aws", inv.Machines[0].ID)
	if err != nil || m.TargetToken == "" || !slices.Contains(m.Actions, "shutdown") {
		t.Fatalf("missing verified power action: %+v, %v", m, err)
	}
	change := Change{Action: "shutdown", TargetToken: m.TargetToken}
	owner = "999999999999"
	if err := view.Change(ctx, "aws", m.ID, change); err != errConflict || writes != 0 || types != 2 {
		t.Fatalf("target token did not bind the EC2 owner: %v, %d writes", err, writes)
	}
	owner = "123456789012"
	if err := view.Change(ctx, "aws", m.ID, change); err != errConflict || writes != 0 || types != 4 {
		t.Fatalf("accepted missing hardware evidence: %v, %d writes", err, writes)
	}
	if err := view.Change(ctx, "aws", m.ID, change); err != nil || writes != 1 {
		t.Fatalf("verified EBS-only stop failed: %v, %d writes", err, writes)
	}
}
