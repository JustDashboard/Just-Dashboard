package vms

import (
	"context"
	"net/url"
	"slices"
	"strings"
	"testing"
)

func TestAWSPrivateAddressesNeverReachEitherCloudSSHPath(t *testing.T) {
	ctx := t.Context()
	guest := strings.NewReplacer(
		"10.0.0.7", "1.2.3.4",
		"<privateIpAddress>10.0.0.8</privateIpAddress>", `<privateIpAddress>1.2.3.5</privateIpAddress>
			<association><publicIp>18.130.42.12</publicIp></association>`,
		"2001:db8::2", "2600:1f16:115:200::12",
	).Replace(awsTestMachine)
	reads := 0
	c := awsTestClient(t, func(f url.Values) string {
		action := f.Get("Action")
		switch action {
		case "DescribeInstances":
			if f.Has("InstanceId.1") {
				reads++
			}
			return awsTestXML(action, awsTestReservation(guest))
		case "DescribeInstanceTypes":
			return awsTestXML(action, awsTestPlan)
		case "DescribeVolumes":
			return awsTestXML(action, "<volumeSet/>")
		case "DescribeSubnets":
			return awsTestXML(action, strings.Replace(awsIPv6Subnet, "public", "private", 1))
		}
		t.Fatalf("unexpected operation %q", action)
		return ""
	})
	st := vmAccountsFixture(t)
	available := true
	local := newService(testRunner{availableFunc: func(context.Context, string) bool { return available }})
	t.Cleanup(local.Close)
	cloud := newCloud(NewAccounts(st.Store, st.Sealer), local, awsDriver{})
	t.Cleanup(cloud.Close)
	cloud.client = c.client
	view := cloud.For(1)
	if err := view.Save(ctx, "aws", "", c.credentials); err != nil {
		t.Fatal(err)
	}
	inv := view.Inventory(ctx, "")
	public := []string{"54.194.252.215", "18.130.42.12"}
	if len(inv.Machines) != 1 || !slices.Equal(inv.Machines[0].Addresses, public) {
		t.Fatalf("wrong public inventory addresses: %+v", inv.Machines)
	}
	m, err := view.Detail(ctx, "aws", inv.Machines[0].ID)
	if err != nil || m.TargetToken == "" || len(m.Networks) != 1 || !slices.Equal(m.Addresses, public) ||
		!slices.Equal(m.SSH, public) || !slices.Equal(m.KeySSH, public) {
		t.Fatalf("wrong SSH destinations: %+v, %v", m, err)
	}
	// Even if eligibility regresses, a missing binary and an empty key
	// prevent a test from invoking SSH or opening a real connection.
	available = false
	for _, address := range []string{"1.2.3.4", "1.2.3.5", "2600:1f16:115:200::12"} {
		if !slices.Contains(m.Networks[0].Addresses, address) {
			t.Fatalf("lost private network detail %q", address)
		}
		conn := Connection{TargetToken: m.TargetToken, Address: address, User: "ubuntu"}
		if _, err := view.Connect(ctx, "aws", m.ID, conn, 24, 80); err != errInvalid {
			t.Fatalf("password SSH did not reject %q before binary lookup: %v", address, err)
		}
		conn.Key = &LoginKey{}
		if _, err := view.Connect(ctx, "aws", m.ID, conn, 24, 80); err != errConflict {
			t.Fatalf("key SSH did not reject %q before key handling: %v", address, err)
		}
	}
	if reads != 7 {
		t.Fatalf("expected fresh detail for each SSH attempt, got %d reads", reads)
	}
}

const awsIPv6Subnet = `<subnetSet><item><subnetId>subnet-12345678</subnetId><state>available</state>
	<ipv6CidrBlockAssociationSet><item>
		<ipv6CidrBlock>2600:1f16:115:200::/64</ipv6CidrBlock>
		<ipv6CidrBlockState><state>associated</state></ipv6CidrBlockState>
		<ipv6AddressAttribute>public</ipv6AddressAttribute><ipSource>amazon</ipSource>
	</item></ipv6CidrBlockAssociationSet></item></subnetSet>`

func TestAWSIPv6RequiresPublicSubnetAssociation(t *testing.T) {
	const ip = "2600:1f16:115:200::12"
	for _, tc := range []struct{ name, from, to string }{
		{"public", "", ""},
		{"private", "public", "private"},
		{"contradictory source", "amazon", "none"},
		{"missing attribute", "<ipv6AddressAttribute>public</ipv6AddressAttribute>", ""},
		{"different subnet", "subnet-12345678", "subnet-87654321"},
		{"outside block", ":200::/64", ":201::/64"},
		{"invalid subnet size", "2600:1f16:115:200::/64", "::/0"},
		{"disassociating", "associated", "disassociating"},
		{"ambiguous", "<ipv6AddressAttribute>", "<ipv6AddressAttribute>private</ipv6AddressAttribute><ipv6AddressAttribute>"},
		{"partial page", "</subnetSet>", "</subnetSet><nextToken>more</nextToken>"},
		{"missing access", awsIPv6Subnet, "<Error>private-sentinel</Error>"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			guest := strings.Replace(awsTestMachine, "2001:db8::2", ip, 1)
			reads := 0
			c := awsTestClient(t, func(f url.Values) string {
				action := f.Get("Action")
				switch action {
				case "DescribeInstances":
					return awsTestXML(action, awsTestReservation(guest))
				case "DescribeSubnets":
					if len(f) != 3 || f.Get("SubnetId.1") != "subnet-12345678" {
						t.Fatal("unscoped IPv6 check")
					}
					reads++
					return awsTestXML(action, strings.Replace(awsIPv6Subnet, tc.from, tc.to, 1))
				case "DescribeInstanceTypes":
					return awsTestXML(action, awsTestPlan)
				case "DescribeVolumes":
					return awsTestXML(action, "<volumeSet/>")
				}
				t.Fatalf("unexpected request %s", action)
				return ""
			})
			m, err := (awsDriver{}).detail(t.Context(), c, Machine{ID: "i-0123456789abcdef0"})
			if err != nil || reads != 1 || !slices.Contains(m.Addresses, "54.194.252.215") ||
				slices.Contains(m.Addresses, ip) != (tc.name == "public") || len(m.Networks) != 1 ||
				!slices.Contains(m.Networks[0].Addresses, ip) || strings.Contains(m.Note, "private-sentinel") {
				t.Fatalf("wrong subnet association handling: %+v, %v", m, err)
			}
		})
	}
}

func TestAWSInstanceAddressAloneDoesNotProvePublicAssociation(t *testing.T) {
	m := awsInstance{Public: "1.2.3.4", Private: "1.2.3.5", IPv6: "2600:1f16:115:200::2"}.machine("eu-west-2")
	if len(m.Addresses) != 0 || len(m.Networks) != 1 || len(m.Networks[0].Addresses) != 3 {
		t.Fatalf("unverified addresses should only appear on network details: %+v", m)
	}
}

func TestAWSManagedInstancesKeepPublicAddressesInformational(t *testing.T) {
	guest := strings.Replace(awsTestMachine, "<instanceType>", "<operator><managed>true</managed></operator><instanceType>", 1)
	c := awsTestClient(t, func(f url.Values) string {
		return awsTestXML(f.Get("Action"), awsTestReservation(guest))
	})
	list, err := (awsDriver{}).list(t.Context(), c)
	if err != nil || len(list) != 1 {
		t.Fatal("missing managed instance", err)
	}
	m := list[0]
	m.Cloud = true
	if len(m.Addresses) != 1 || !m.ConsoleDisabled || len(sshAddresses(m)) != 0 || len(m.Actions) != 0 {
		t.Fatal("a managed EC2 instance allowed user-initiated access")
	}
}

func TestAWSInvalidPublicAssociationsStayOutOfSSH(t *testing.T) {
	for _, replacement := range []string{
		"1.2.3.4</publicIp><publicIp>1.2.3.5", "10.0.0.1", "169.254.169.254",
		"2600:1f16:115:200::12", "::ffff:1.2.3.4", "example.com",
	} {
		guest := strings.Replace(awsTestMachine, "<publicIp>54.194.252.215", "<publicIp>"+replacement, 1)
		c := awsTestClient(t, func(f url.Values) string {
			return awsTestXML(f.Get("Action"), awsTestReservation(guest))
		})
		list, err := (awsDriver{}).list(t.Context(), c)
		if err != nil || len(list) != 1 || len(list[0].Addresses) != 0 {
			t.Fatalf("invalid public association %q was accepted: %+v, %v", replacement, list, err)
		}
	}
}
