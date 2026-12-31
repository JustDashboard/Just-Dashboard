package vms

import (
	"net/http"
	"slices"
	"strings"
	"testing"
)

func TestLinodeVerifiesNetworkOnEveryDetail(t *testing.T) {
	const ipv4, ipv6 = "172.105.9.17", "2600:3c03::1"
	driver := linodeDriver{}
	running := strings.NewReplacer("offline", "running", `"enabled":true`, `"enabled":false`).Replace(linodeTestVM)
	reads := 0
	code, response := 200, linodeTestIPs
	c := linodeTestClient(t, func(r *http.Request) (int, string) {
		switch r.Method + " " + r.URL.RequestURI() {
		case "GET /v4/linode/instances/42":
			return 200, running
		case "GET /v4/linode/instances/42/disks?page_size=200&page=1":
			return 200, linodePage(1, 1, 0, "")
		case "GET /v4/linode/instances/42/ips":
			reads++
			return code, response
		default:
			t.Fatalf("unexpected request %s %s", r.Method, r.URL)
			return 500, ""
		}
	})
	selected := Machine{ID: "42", State: "running"}
	for _, test := range []struct {
		name   string
		status int
		body   string
		want   []string
	}{
		{"verified", 200, linodeTestIPs, []string{ipv4, ipv6}},
		{"shared since review", 200, strings.Replace(linodeTestIPs, `"shared":[]`, `"shared":[{"address":"172.105.9.17","linode_id":43}]`, 1), []string{ipv6}},
		{"reserved for migration", 200, strings.Replace(linodeTestIPs, `"reserved":[]`, `"reserved":[{"address":"172.105.9.17"}]`, 1), []string{ipv6}},
		{"missing sharing data", 200, strings.Replace(linodeTestIPs, `"shared":[],`, "", 1), []string{ipv6}},
		{"null sharing data", 200, strings.Replace(linodeTestIPs, `"shared":[]`, `"shared":null`, 1), []string{ipv6}},
		{"malformed sharing data", 200, strings.Replace(linodeTestIPs, `"shared":[]`, `"shared":[{}]`, 1), []string{ipv6}},
		{"wrong address owner", 200, strings.Replace(linodeTestIPs, `"linode_id":42`, `"linode_id":99`, 1), []string{ipv6}},
		{"unknown address owner", 200, strings.Replace(linodeTestIPs, `"linode_id":42,`, "", 1), []string{ipv6}},
		{"conflicting assignment", 200, strings.Replace(linodeTestIPs, `"id":42`, `"id":99`, 1), []string{ipv6}},
		{"conflicting entity path", 200, strings.Replace(linodeTestIPs, "/instances/42", "/instances/99", 1), []string{ipv6}},
		{"NAT gateway", 200, strings.Replace(linodeTestIPs, `"type":"linode"`, `"type":"natgateway"`, 1), []string{ipv6}},
		{"different region", 200, strings.Replace(linodeTestIPs, "us-east", "us-west", 1), []string{ipv6}},
		{"wrong family", 200, strings.Replace(linodeTestIPs, `"type":"ipv4"`, `"type":"ipv6"`, 1), []string{ipv6}},
		{"missing public marker", 200, strings.Replace(linodeTestIPs, `"public":true,`, "", 1), []string{ipv6}},
		{"moved address", 200, strings.Replace(linodeTestIPs, ipv4, "172.105.9.18", 1), []string{ipv6}},
		{"private address", 200, strings.Replace(linodeTestIPs, ipv4, "192.168.10.5", 1), []string{ipv6}},
		{"also on VPC", 200, strings.Replace(linodeTestIPs, `"vpc":[]`, `"vpc":[{"address":"172.105.9.17","active":true,"region":"us-east","linode_id":42}]`, 1), []string{ipv6}},
		{"ambiguous IP", 200, strings.Replace(linodeTestIPs, `"public":[`, `"public":[{"address":"172.105.9.17","linode_id":43},`, 1), []string{ipv6}},
		{"foreign SLAAC", 200, strings.Replace(linodeTestIPs, `"linode_id":42,"prefix"`, `"linode_id":43,"prefix"`, 1), []string{ipv4}},
		{"SLAAC changed", 200, strings.Replace(linodeTestIPs, "2600:3c03:0::1", "2600:3c03::2", 1), []string{ipv4}},
		{"routed range only", 200, `{"ipv6":{"global":[{"range":"2600:3c03::1","prefix":64}]}}`, nil},
		{"missing metadata", 200, `{}`, nil},
		{"unreadable metadata", 200, `{"error":"hidden"`, nil},
		{"denied metadata", 403, `{"message":"hidden"}`, nil},
	} {
		t.Run(test.name, func(t *testing.T) {
			code, response = test.status, test.body
			before := reads
			m, err := driver.detail(t.Context(), c, selected)
			m.Cloud = true
			if err != nil || reads != before+1 || !slices.Equal(m.Addresses, test.want) || !slices.Equal(sshAddresses(m), test.want) ||
				!slices.Contains(m.Actions, "shutdown") || strings.Contains(m.Note, "hidden") {
				t.Fatalf("detail = %+v, err=%v, network reads=%d", m, err, reads-before)
			}
			selected = m
		})
	}
}

func TestLinodePrivateAndVPCAddressesAreDisplayOnly(t *testing.T) {
	v := linodeInstance{ID: 42, Region: "us-east", Status: "running", IPv4: []string{"192.168.10.5", "10.0.0.2"}}
	m := v.machine()
	c := linodeTestClient(t, func(r *http.Request) (int, string) {
		if r.Method != "GET" || r.URL.Path != "/v4/linode/instances/42/ips" {
			t.Fatalf("unexpected request %s %s", r.Method, r.URL)
		}
		return 200, `{"ipv4":{"public":[],"reserved":[],"shared":[],
			"private":[{"address":"192.168.10.5","type":"ipv4","public":false,"linode_id":42,"region":"us-east"}],
			"vpc":[{"active":true,"address":"10.0.0.2","linode_id":42,"region":"us-east"},
				{"active":false,"address":"10.0.0.3","linode_id":42,"region":"us-east"},
				{"active":true,"address":"10.0.0.4","linode_id":43,"region":"us-east"}]}}`
	})
	v.networks(t.Context(), c, &m)
	if len(m.Addresses) != 0 || len(m.Networks) != 1 || m.Networks[0].Name != "Private" ||
		!slices.Equal(m.Networks[0].Addresses, []string{"10.0.0.2", "192.168.10.5"}) {
		t.Fatalf("private addresses = %+v", m)
	}
}

func TestLinodeMultiplePublicAddressesRequireVerifiedNATForSSH(t *testing.T) {
	const ips = `{"ipv4":{"shared":[],"reserved":[],"private":[],"public":[
		{"address":"172.105.9.16","public":true,"type":"ipv4","linode_id":42,"region":"us-east","vpc_nat_1_1":null},
		{"address":"172.105.9.17","public":true,"type":"ipv4","linode_id":42,"region":"us-east",
			"vpc_nat_1_1":{"address":"10.0.0.2","vpc_id":2,"subnet_id":3}}],
		"vpc":[{"active":true,"address":"10.0.0.2","linode_id":42,"region":"us-east","vpc_id":2,"subnet_id":3,"nat_1_1":"172.105.9.17"}]}}`
	v := linodeInstance{ID: 42, Region: "us-east", Status: "running", IPv4: []string{"172.105.9.16", "172.105.9.17"}}
	for _, test := range []struct {
		body string
		want []string
	}{
		{ips, []string{"172.105.9.17"}},
		{strings.Replace(ips, `"active":true`, `"active":false`, 1), nil},
		{strings.Replace(ips, `"subnet_id":3`, `"subnet_id":4`, 1), nil},
		{strings.Replace(ips, `"nat_1_1":"172.105.9.17"`, `"nat_1_1":"172.105.9.16"`, 1), nil},
		{strings.Replace(ips, `"vpc_nat_1_1":{"address":"10.0.0.2","vpc_id":2,"subnet_id":3}`, `"vpc_nat_1_1":null`, 1), nil},
	} {
		m := v.machine()
		c := linodeTestClient(t, func(r *http.Request) (int, string) {
			if r.Method != "GET" || r.URL.Path != "/v4/linode/instances/42/ips" {
				t.Fatalf("unexpected request %s %s", r.Method, r.URL)
			}
			return 200, test.body
		})
		v.networks(t.Context(), c, &m)
		if !slices.Equal(m.Addresses, test.want) || len(m.Networks) == 0 || !slices.Equal(m.Networks[0].Addresses, v.IPv4) {
			t.Fatalf("addresses = %+v for %s", m, test.body)
		}
	}
}
