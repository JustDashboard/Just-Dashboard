package vms

import (
	"cmp"
	"context"
	"crypto/rand"
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strings"
)

var (
	awsImageID  = regexp.MustCompile(`^ami-` + awsIDPart)
	awsKeyID    = regexp.MustCompile(`^key-` + awsIDPart)
	awsKeyName  = regexp.MustCompile(`^[ -~]{1,255}$`)
	awsSubnetID = regexp.MustCompile(`^subnet-` + awsIDPart)
	awsGroupID  = regexp.MustCompile(`^sg-` + awsIDPart)
	awsVPCID    = regexp.MustCompile(`^vpc-` + awsIDPart)
)

type awsImage struct {
	ID             string `xml:"imageId"`
	State          string `xml:"imageState"`
	Type           string `xml:"imageType"`
	Root           string `xml:"rootDeviceType"`
	Arch           string `xml:"architecture"`
	Platform       string `xml:"platform"`
	Virtualization string `xml:"virtualizationType"`
}

type awsKey struct {
	ID   string `xml:"keyPairId"`
	Name string `xml:"keyName"`
	Type string `xml:"keyType"`
}

type awsSubnet struct {
	ID    string `xml:"subnetId"`
	VPC   string `xml:"vpcId"`
	Zone  string `xml:"availabilityZone"`
	CIDR  string `xml:"cidrBlock"`
	State string `xml:"state"`
	Free  int    `xml:"availableIpAddressCount"`
	IPv6  []struct {
		CIDR      awsValues `xml:"ipv6CidrBlock"`
		State     awsValues `xml:"ipv6CidrBlockState>state"`
		Attribute awsValues `xml:"ipv6AddressAttribute"`
		Source    awsValues `xml:"ipSource"`
	} `xml:"ipv6CidrBlockAssociationSet>item"`
}

type awsSecurityGroup struct {
	ID   string `xml:"groupId"`
	Name string `xml:"groupName"`
	VPC  string `xml:"vpcId"`
}

func (s awsSubnet) usable() bool {
	return awsSubnetID.MatchString(s.ID) && awsVPCID.MatchString(s.VPC) && s.State == "available" && s.Free > 0
}

func (key awsKey) usable() bool {
	return awsKeyID.MatchString(key.ID) && awsKeyName.MatchString(key.Name) && strings.TrimSpace(key.Name) != "" &&
		(key.Type == "rsa" || key.Type == "ed25519")
}

// Repeat the catalogue filters when checking a submitted instance type by
// ID. A form can be stale, and an API caller can bypass it altogether.
func (plan awsInstanceType) launchable() bool {
	return awsTypeName.MatchString(plan.Name) && !plan.Metal && plan.CPUs > 0 && plan.Memory > 0 &&
		len(plan.Arch) != 0 && (plan.InRegion == nil || *plan.InRegion) &&
		slices.Contains(plan.UsageClasses, "on-demand") && slices.Contains(plan.RootDevices, "ebs")
}

func (awsDriver) choices(ctx context.Context, c cloudClient) ([]CloudField, error) {
	// DescribeKeyPairs has no pagination parameter. Query only metadata,
	// never the key material, and resolve the selected ID again at launch.
	keyPage, err := awsQuery(ctx, c, "DescribeKeyPairs", url.Values{})
	if err != nil {
		return nil, err
	}
	if keyPage.NextToken != "" || len(keyPage.Keys) > 2000 {
		return nil, fail("The EC2 key pair list is too large to show safely.")
	}
	keys := CloudField{Key: "keyPairId", Label: "EC2 key pair", Help: "Keep the matching private key on your computer. Windows requires an RSA key."}
	for _, key := range keyPage.Keys {
		if key.usable() {
			keys.Options = append(keys.Options, CloudOption{key.ID, key.Name + " · " + key.Type + " · " + key.ID})
		}
	}
	if len(keys.Options) == 0 {
		return nil, fail("Create or import a key pair in this EC2 region before launching an instance.")
	}

	subnets, err := awsPages(ctx, c, "DescribeSubnets", url.Values{
		"Filter.1.Name": {"state"}, "Filter.1.Value.1": {"available"},
	}, func(p awsResponse) *awsSet[awsSubnet] { return p.Subnets })
	if err != nil {
		return nil, err
	}
	networks := CloudField{Key: "subnetId", Label: "Subnet"}
	vpcs := make(map[string]bool)
	for _, subnet := range subnets {
		if subnet.usable() {
			vpcs[subnet.VPC] = true
			networks.Options = append(networks.Options, CloudOption{subnet.ID, strings.Join([]string{subnet.Zone, subnet.CIDR, subnet.VPC, subnet.ID}, " · ")})
		}
	}
	if len(networks.Options) == 0 {
		return nil, fail("EC2 needs an available subnet with a free IPv4 address in this region.")
	}

	groups, err := awsPages(ctx, c, "DescribeSecurityGroups", url.Values{}, func(p awsResponse) *awsSet[awsSecurityGroup] { return p.Groups })
	if err != nil {
		return nil, err
	}
	firewall := CloudField{Key: "securityGroupId", Label: "Security group", Help: "Choose a group in the subnet’s VPC. Check its inbound rules before launching."}
	for _, group := range groups {
		if awsGroupID.MatchString(group.ID) && vpcs[group.VPC] {
			firewall.Options = append(firewall.Options, CloudOption{group.ID, group.Name + " · " + group.VPC + " · " + group.ID})
		}
	}
	if len(firewall.Options) == 0 {
		return nil, fail("EC2 needs a security group in a VPC that has an available subnet.")
	}

	types, err := awsPages(ctx, c, "DescribeInstanceTypes", url.Values{
		"Filter.1.Name": {"bare-metal"}, "Filter.1.Value.1": {"false"},
		"Filter.2.Name": {"supported-usage-class"}, "Filter.2.Value.1": {"on-demand"},
		"Filter.3.Name": {"supported-root-device-type"}, "Filter.3.Value.1": {"ebs"},
	}, func(p awsResponse) *awsSet[awsInstanceType] { return p.Types })
	if err != nil {
		return nil, err
	}
	plans := CloudField{Key: "instanceType", Label: "On-Demand instance type", Help: "The selected type must be available in the subnet’s Availability Zone."}
	for _, plan := range types {
		if plan.launchable() {
			label := fmt.Sprintf("%s · %d vCPU · %g GiB · %s", plan.Name, plan.CPUs, float64(plan.Memory)/1024, strings.Join(plan.Arch, "/"))
			plans.Options = append(plans.Options, CloudOption{plan.Name, label})
		}
	}
	if len(plans.Options) == 0 {
		return nil, fail("EC2 returned no compatible On-Demand instance types in this region.")
	}
	for _, field := range []*CloudField{&keys, &networks, &firewall, &plans} {
		seen := make(map[string]bool, len(field.Options))
		for _, option := range field.Options {
			if seen[option.Value] {
				return nil, fail("EC2 returned duplicate resource IDs. Refresh the launch form.")
			}
			seen[option.Value] = true
		}
		slices.SortFunc(field.Options, func(a, b CloudOption) int { return cmp.Compare(a.Label, b.Label) })
	}
	// A global image catalogue would include untrusted third-party images.
	// Ask for the exact regional AMI chosen by the operator.
	return []CloudField{
		{Key: "imageId", Label: "Amazon Machine Image (AMI) ID", Placeholder: "ami-0123456789abcdef0",
			Help: "Use a trusted EBS-backed AMI in " + c.credentials["region"] + " that supports IMDSv2. The AMI sets the disks and may add charges."},
		plans, keys, networks, firewall,
		{Key: "publicIPv4", Label: "Public IPv4 address", Options: []CloudOption{
			{"false", "Do not assign a public IPv4 address"},
			{"true", "Assign a public IPv4 address (billed separately)"},
		}},
	}, nil
}

func (awsDriver) create(ctx context.Context, c cloudClient, req CreateRequest) error {
	o := req.Options
	if !validName(req.Name) || req.Source != "" || req.CPUs != 0 || req.MemoryMiB != 0 || req.DiskGiB != 0 || req.VMID != 0 ||
		len(o) != 6 || !awsImageID.MatchString(o["imageId"]) || !awsTypeName.MatchString(o["instanceType"]) ||
		!awsKeyID.MatchString(o["keyPairId"]) || !awsSubnetID.MatchString(o["subnetId"]) || !awsGroupID.MatchString(o["securityGroupId"]) ||
		(o["publicIPv4"] != "true" && o["publicIPv4"] != "false") {
		return errInvalid
	}
	keyName, err := awsCheckLaunch(ctx, c, o)
	if err != nil {
		return err
	}

	// One atomic launch. Pin the existing network and override the subnet's
	// public IPv4 default. Neither an IAM profile nor user data is accepted.
	page, err := awsQuery(ctx, c, "RunInstances", url.Values{
		"ClientToken": {rand.Text()}, "MinCount": {"1"}, "MaxCount": {"1"},
		"ImageId": {o["imageId"]}, "InstanceType": {o["instanceType"]}, "KeyName": {keyName},
		"MetadataOptions.HttpTokens":                  {"required"},
		"NetworkInterface.1.DeviceIndex":              {"0"},
		"NetworkInterface.1.SubnetId":                 {o["subnetId"]},
		"NetworkInterface.1.SecurityGroupId.1":        {o["securityGroupId"]},
		"NetworkInterface.1.AssociatePublicIpAddress": {o["publicIPv4"]},
		"NetworkInterface.1.DeleteOnTermination":      {"true"},
		"TagSpecification.1.ResourceType":             {"instance"},
		"TagSpecification.1.Tag.1.Key":                {"Name"},
		"TagSpecification.1.Tag.1.Value":              {req.Name},
	})
	if err != nil {
		return err
	}
	if !awsInstanceID.MatchString(page.confirmedID()) {
		return fail("EC2 did not confirm a single instance ID. Check the region before launching again.")
	}
	return nil
}

func awsCheckLaunch(ctx context.Context, c cloudClient, options map[string]string) (string, error) {
	images, err := awsQuery(ctx, c, "DescribeImages", url.Values{"ImageId.1": {options["imageId"]}})
	if err != nil {
		return "", err
	}
	if images.NextToken != "" || len(images.Images) != 1 || images.Images[0].ID != options["imageId"] {
		return "", fail("EC2 could not confirm this AMI in the configured region.")
	}
	image := images.Images[0]
	if image.State != "available" || image.Root != "ebs" || image.Type != "machine" {
		return "", fail("Choose an available machine image with an EBS root volume.")
	}
	plan, err := awsReadType(ctx, c, options["instanceType"])
	if err != nil {
		return "", err
	}
	if !plan.launchable() {
		return "", fail("Choose an available On-Demand instance type that supports an EBS root volume.")
	}
	if image.Arch == "" || !slices.Contains(plan.Arch, image.Arch) ||
		(image.Virtualization != "" && !slices.Contains(plan.Virtualization, image.Virtualization)) {
		return "", fail("Choose an instance type that supports the AMI architecture and virtualization type.")
	}
	subnets, err := awsQuery(ctx, c, "DescribeSubnets", url.Values{"SubnetId.1": {options["subnetId"]}})
	if err != nil {
		return "", err
	}
	if subnets.NextToken != "" || subnets.Subnets == nil || len(subnets.Subnets.Items) != 1 ||
		subnets.Subnets.Items[0].ID != options["subnetId"] || !subnets.Subnets.Items[0].usable() {
		return "", fail("Choose an available subnet with a free IPv4 address.")
	}
	groups, err := awsQuery(ctx, c, "DescribeSecurityGroups", url.Values{"GroupId.1": {options["securityGroupId"]}})
	if err != nil {
		return "", err
	}
	if groups.NextToken != "" || groups.Groups == nil || len(groups.Groups.Items) != 1 ||
		groups.Groups.Items[0].ID != options["securityGroupId"] || groups.Groups.Items[0].VPC != subnets.Subnets.Items[0].VPC {
		return "", fail("Choose a security group in the same VPC as the subnet.")
	}
	// RunInstances takes a name, which another key can reuse. Resolve that
	// name from the selected immutable ID immediately before the launch.
	keys, err := awsQuery(ctx, c, "DescribeKeyPairs", url.Values{"KeyPairId.1": {options["keyPairId"]}})
	if err != nil {
		return "", err
	}
	if keys.NextToken != "" || len(keys.Keys) != 1 || keys.Keys[0].ID != options["keyPairId"] || !keys.Keys[0].usable() {
		return "", fail("The selected EC2 key pair is unavailable. Refresh and choose a key pair.")
	}
	if image.Platform == "windows" && keys.Keys[0].Type != "rsa" {
		return "", fail("Choose an RSA key pair for Windows.")
	}
	return keys.Keys[0].Name, nil
}
