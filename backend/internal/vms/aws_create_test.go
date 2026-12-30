package vms

import (
	"net/url"
	"reflect"
	"strings"
	"testing"
)

func awsTestLaunch() CreateRequest {
	return CreateRequest{Name: "api-1", Options: map[string]string{
		"imageId": "ami-0123456789abcdef0", "instanceType": "m6i.large", "keyPairId": "key-abcde0123456789ff",
		"subnetId": "subnet-12345678", "securityGroupId": "sg-aabbccdd", "publicIPv4": "false",
	}}
}

func awsTestResource(t *testing.T, action string) string {
	t.Helper()
	switch action {
	case "DescribeImages":
		return `<imagesSet><item><imageId>ami-0123456789abcdef0</imageId><imageState>available</imageState>
			<imageType>machine</imageType><rootDeviceType>ebs</rootDeviceType><architecture>x86_64</architecture>
			<platform>linux</platform><virtualizationType>hvm</virtualizationType></item></imagesSet>`
	case "DescribeInstanceTypes":
		return awsTestPlan
	case "DescribeSubnets":
		return `<subnetSet><item><subnetId>subnet-12345678</subnetId><vpcId>vpc-aabbccdd</vpcId>
			<availabilityZone>eu-west-2a</availabilityZone><cidrBlock>10.0.0.0/24</cidrBlock>
			<state>available</state><availableIpAddressCount>10</availableIpAddressCount></item></subnetSet>`
	case "DescribeSecurityGroups":
		return `<securityGroupInfo><item><groupId>sg-aabbccdd</groupId><groupName>App hosts</groupName>
			<vpcId>vpc-aabbccdd</vpcId><groupDescription>private-sentinel</groupDescription></item></securityGroupInfo>`
	case "DescribeKeyPairs":
		return `<keySet><item><keyName>dev &amp; ops + QA</keyName><keyPairId>key-abcde0123456789ff</keyPairId>
			<keyType>ed25519</keyType><publicKey>private-sentinel</publicKey></item></keySet>`
	default:
		t.Fatalf("unexpected API %q", action)
		return ""
	}
}

func TestAWSLaunchChoices(t *testing.T) {
	pages := 0
	c := awsTestClient(t, func(form url.Values) string {
		action := form.Get("Action")
		switch action {
		case "DescribeKeyPairs":
			if len(form) != 2 {
				t.Fatal("requested key material or unsupported pagination")
			}
		case "DescribeSubnets":
			if form.Get("Filter.1.Value.1") != "available" {
				t.Fatal("missing subnet state filter")
			}
		case "DescribeSecurityGroups":
			pages++
			if pages == 1 {
				return awsTestXML(action, "<securityGroupInfo/><nextToken>next</nextToken>")
			}
			if form.Get("NextToken") != "next" {
				t.Fatal("missing security group page")
			}
		case "DescribeInstanceTypes":
			if form.Get("MaxResults") != "100" || form.Get("Filter.2.Value.1") != "on-demand" {
				t.Fatal("unbounded instance types")
			}
		default:
			t.Fatalf("unexpected API %q in launch form", action)
		}
		return awsTestXML(action, awsTestResource(t, action))
	})
	fields, err := (awsDriver{}).choices(t.Context(), c)
	if err != nil || len(fields) != 6 || pages != 2 {
		t.Fatalf("launch form fields %d, pages %d, %v", len(fields), pages, err)
	}
	expected := awsTestLaunch().Options
	for _, field := range fields {
		if field.Secret || field.Optional || expected[field.Key] == "" {
			t.Fatalf("unexpected field %q", field.Key)
		}
		if field.Key == "imageId" {
			if len(field.Options) != 0 || !strings.Contains(field.Help, c.credentials["region"]) {
				t.Fatal("image selection should name the configured region")
			}
		} else if len(field.Options) == 0 || field.Options[0].Value != expected[field.Key] ||
			strings.Contains(field.Options[0].Label, "private-sentinel") {
			t.Fatalf("invalid or sensitive choices for %q", field.Key)
		}
		if field.Key == "instanceType" && !strings.Contains(field.Options[0].Label, "2 vCPU · 8 GiB · x86_64") {
			t.Fatal("instance choices lack specs")
		}
		delete(expected, field.Key)
	}
	if len(expected) != 0 {
		t.Fatalf("missing inputs %v", expected)
	}
}

func TestAWSRunInstances(t *testing.T) {
	req := awsTestLaunch()
	for _, public := range []string{"false", "true"} {
		req.Options["publicIPv4"] = public
		expected := map[string]url.Values{
			"DescribeImages":         {"ImageId.1": {req.Options["imageId"]}},
			"DescribeInstanceTypes":  {"InstanceType.1": {req.Options["instanceType"]}},
			"DescribeSubnets":        {"SubnetId.1": {req.Options["subnetId"]}},
			"DescribeSecurityGroups": {"GroupId.1": {req.Options["securityGroupId"]}},
			"DescribeKeyPairs":       {"KeyPairId.1": {req.Options["keyPairId"]}},
		}
		launches := 0
		c := awsTestClient(t, func(form url.Values) string {
			action := form.Get("Action")
			form.Del("Version")
			form.Del("Action")
			if action != "RunInstances" {
				if !reflect.DeepEqual(expected[action], form) {
					t.Fatalf("unscoped resource lookup %q", action)
				}
				delete(expected, action)
				return awsTestXML(action, awsTestResource(t, action))
			}
			launches++
			if len(expected) != 0 || len(form.Get("ClientToken")) == 0 || len(form.Get("ClientToken")) > 64 {
				t.Fatal("missing launch validation or idempotency token")
			}
			form.Del("ClientToken")
			if !reflect.DeepEqual(form, url.Values{
				"ImageId": {"ami-0123456789abcdef0"}, "InstanceType": {"m6i.large"}, "KeyName": {"dev & ops + QA"},
				"MinCount": {"1"}, "MaxCount": {"1"}, "MetadataOptions.HttpTokens": {"required"},
				"NetworkInterface.1.DeviceIndex": {"0"}, "NetworkInterface.1.SubnetId": {"subnet-12345678"},
				"NetworkInterface.1.SecurityGroupId.1": {"sg-aabbccdd"}, "NetworkInterface.1.AssociatePublicIpAddress": {public},
				"NetworkInterface.1.DeleteOnTermination": {"true"}, "TagSpecification.1.ResourceType": {"instance"},
				"TagSpecification.1.Tag.1.Key": {"Name"}, "TagSpecification.1.Tag.1.Value": {"api-1"},
			}) {
				t.Fatal("unexpected launch field or value")
			}
			return awsTestXML(action, "<instancesSet><item><instanceId>i-aa0123456789abcde</instanceId></item></instancesSet>")
		})
		if err := (awsDriver{}).create(t.Context(), c, req); err != nil || launches != 1 {
			t.Fatalf("unexpected launch result, %d requests, %v", launches, err)
		}
	}
}

func TestAWSRejectsUnsafeLaunchOptionsBeforeHTTP(t *testing.T) {
	c := awsTestClient(t, func(url.Values) string { t.Fatal("invalid option reached the wire"); return "" })
	for key, value := range map[string]string{
		"iamInstanceProfile": "operator", "userData": "run me", "region": "us-east-1", "endpoint": "example.invalid",
		"imageId": "resolve:ssm:/ami", "keyPairId": "secret", "securityGroupId": "sg-aabbccdd&UserData=oops",
		"instanceType": "*", "subnetId": "", "publicIPv4": "yes",
	} {
		req := awsTestLaunch()
		req.Options[key] = value
		if err := (awsDriver{}).create(t.Context(), c, req); err != errInvalid {
			t.Errorf("unexpected %s validation result %v", key, err)
		}
	}
}

func TestAWSRechecksLaunchSelections(t *testing.T) {
	for _, test := range []struct{ name, action, original, replacement string }{
		{"wrong image", "DescribeImages", "ami-0123456789abcdef0", "ami-12345678"},
		{"pending", "DescribeImages", "available", "pending"},
		{"ephemeral root", "DescribeImages", "ebs", "instance-store"},
		{"wrong architecture", "DescribeImages", "x86_64", "arm64"},
		{"wrong virtualization", "DescribeImages", "hvm", "paravirtual"},
		{"Windows without RSA", "DescribeImages", "linux", "windows"},
		{"bare metal", "DescribeInstanceTypes", "<bareMetal>false", "<bareMetal>true"},
		{"no On-Demand capacity", "DescribeInstanceTypes", "on-demand", "capacity-block"},
		{"no EBS support", "DescribeInstanceTypes", "ebs", "instance-store"},
		{"unavailable size", "DescribeInstanceTypes", "m6i.large", "t3.medium"},
		{"full subnet", "DescribeSubnets", ">10<", ">0<"},
		{"another VPC", "DescribeSecurityGroups", "vpc-aabbccdd", "vpc-bbbbbbbb"},
		{"ambiguous group", "DescribeSecurityGroups", "</securityGroupInfo>", "<item/></securityGroupInfo>"},
		{"replaced key", "DescribeKeyPairs", "key-abcde0123456789ff", "key-11111111111111111"},
		{"partial result", "DescribeKeyPairs", "</keySet>", "</keySet><nextToken>unexpected</nextToken>"},
	} {
		t.Run(test.name, func(t *testing.T) {
			checked := false
			c := awsTestClient(t, func(form url.Values) string {
				action := form.Get("Action")
				body := awsTestResource(t, action)
				if action == test.action {
					checked = true
					body = strings.Replace(body, test.original, test.replacement, 1)
				}
				return awsTestXML(action, body)
			})
			if err := (awsDriver{}).create(t.Context(), c, awsTestLaunch()); !checked || err == nil {
				t.Fatalf("launch precondition was not checked, %v", err)
			}
		})
	}
}
