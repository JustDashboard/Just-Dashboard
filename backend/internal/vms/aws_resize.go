package vms

import (
	"context"
	"net/url"
	"slices"
	"strings"
)

type awsOffering struct {
	Type     awsValues `xml:"instanceType"`
	Location awsValues `xml:"location"`
	Kind     awsValues `xml:"locationType"`
}

// EC2 can carry custom CPU settings into a new size. Only offer changes to
// regular On-Demand guests using the type's default CPU topology.
func (inst awsInstance) canResize(region string, plan awsInstanceType) bool {
	if inst.State != "stopped" || inst.Root != "ebs" || !inst.regional(region) || !awsAccountID.MatchString(inst.Owner) ||
		inst.Lifecycle != "" || inst.SpotRequest != nil || inst.Tenancy != "default" || inst.PlacementGroup != "" ||
		inst.Reservation != "" || inst.ReservationTarget != nil || inst.Enclaves || inst.Hibernation ||
		(inst.Bandwidth != "" && inst.Bandwidth != "default") || inst.SEVSNP == "enabled" ||
		(inst.Arch != "arm64" && inst.Arch != "x86_64") || inst.Virtualization != "hvm" ||
		inst.Type != plan.Name || inst.Cores != plan.Cores || inst.Threads != plan.Threads ||
		len(inst.Devices) == 0 || len(inst.Interfaces) == 0 || !inst.fits(plan) {
		return false
	}
	seen := make(map[string]bool)
	root := 0
	for _, d := range inst.Devices {
		id := d.ID.only()
		if !awsVolumeID.MatchString(id) || seen[id] || d.Name == "" || d.State != "attached" ||
			d.Managed || d.Resource != "" || d.Card != 0 {
			return false
		}
		seen[id] = true
		if d.Name == inst.RootName {
			root++
		}
	}
	for _, nic := range inst.Interfaces {
		if nic.Kind != "interface" || nic.Card != 0 || nic.Queues != 0 || nic.Express {
			return false
		}
	}
	return root == 1
}

// Restrict the change to EBS-only sizes. The same family can still have
// different limits for disks, network interfaces and addresses per NIC.
// https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/resize-limitations.html
func (inst awsInstance) fits(plan awsInstanceType) bool {
	if !plan.launchable() || !plan.ebsOnly() ||
		plan.GPU != nil || plan.FPGA != nil || plan.Inference != nil || plan.Neuron != nil ||
		plan.Cores <= 0 || plan.Cores > 4096 || plan.Threads <= 0 || plan.Threads > 8 ||
		plan.Cores*plan.Threads != plan.CPUs || !slices.Contains(plan.Arch, inst.Arch) ||
		!slices.Contains(plan.Virtualization, inst.Virtualization) || !slices.Contains(plan.BootModes, inst.BootMode) ||
		(inst.TPM != "" && plan.TPM != "supported") || (plan.Hypervisor != "nitro" && plan.Hypervisor != "xen") ||
		plan.NVMe == "" || plan.ENA == "" || len(inst.Interfaces) > plan.MaxNICs {
		return false
	}
	for _, nic := range inst.Interfaces {
		v4 := len(nic.IPv4)
		if nic.Private != "" {
			// A partial address set may contain only the secondaries.
			v4++
			for _, addr := range nic.IPv4 {
				if addr.Private == nic.Private {
					v4--
					break
				}
			}
		}
		// Each delegated prefix consumes one slot in its address family.
		// https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ec2-prefix-eni.html
		if max(1, v4)+len(nic.IPv4Prefixes) > plan.MaxIPv4 ||
			len(nic.IPv6)+len(nic.IPv6Prefixes) > plan.MaxIPv6 {
			return false
		}
	}
	attachments := len(inst.Devices)
	switch plan.AttachmentLimit {
	case "shared":
		attachments += len(inst.Interfaces)
	case "dedicated":
	default:
		return false
	}
	return attachments <= plan.MaxAttachments
}

func awsResize(ctx context.Context, c cloudClient, m Machine, change Change) error {
	if m.State != "stopped" || (m.CPUs == change.CPUs && m.MemoryMiB == change.MemoryMiB) {
		return errConflict
	}
	region := c.credentials["region"]
	inst, err := awsReadInstance(ctx, c, m.ID)
	if err != nil {
		return err
	}
	current := inst.machine(region)
	if current.State != m.State || current.Project != m.Project || current.CPUs != m.CPUs ||
		current.identity != m.identity || current.Name != m.Name || current.dependencyRevision != m.dependencyRevision ||
		len(current.Actions) == 0 || !awsTypeName.MatchString(inst.Type) || !inst.regional(region) {
		return errConflict
	}
	family, _, _ := strings.Cut(inst.Type, ".")
	types, err := awsPages(ctx, c, "DescribeInstanceTypes", url.Values{
		"Filter.1.Name": {"instance-type"}, "Filter.1.Value.1": {family + ".*"},
	}, func(p awsResponse) *awsSet[awsInstanceType] { return p.Types })
	if err != nil {
		return err
	}
	plans := make(map[string]awsInstanceType)
	for _, plan := range types {
		if !awsTypeName.MatchString(plan.Name) || !strings.HasPrefix(plan.Name, family+".") || plans[plan.Name].Name != "" {
			return errConflict
		}
		plans[plan.Name] = plan
	}
	before := plans[inst.Type]
	if !inst.canResize(region, before) || before.Memory != m.MemoryMiB {
		return errConflict
	}
	offerings, err := awsPages(ctx, c, "DescribeInstanceTypeOfferings", url.Values{
		"LocationType":  {"availability-zone"},
		"Filter.1.Name": {"location"}, "Filter.1.Value.1": {inst.Zone},
		"Filter.2.Name": {"instance-type"}, "Filter.2.Value.1": {family + ".*"},
	}, func(p awsResponse) *awsSet[awsOffering] { return p.Offerings })
	if err != nil {
		return err
	}
	var target awsInstanceType
	for _, item := range offerings {
		if item.Kind.only() != "availability-zone" || item.Location.only() != inst.Zone {
			return errConflict
		}
		plan, ok := plans[item.Type.only()]
		if !ok {
			return errConflict
		}
		if plan.CPUs != change.CPUs || plan.Memory != change.MemoryMiB || !inst.fits(plan) ||
			plan.Hypervisor != before.Hypervisor || plan.ENA != before.ENA || plan.NVMe != before.NVMe {
			continue
		}
		if target.Name != "" {
			return fail("More than one EC2 type matches. Select the exact type in EC2.")
		}
		target = plan
	}
	if target.Name == "" {
		return fail("Choose the CPU and memory of a compatible type in the same EC2 family and Availability Zone.")
	}

	// Recheck after the paged catalogue reads. Only the instance type may
	// change. Never stop, restart or modify the disks to make a size fit.
	fresh, err := awsReadInstance(ctx, c, m.ID)
	if err != nil {
		return err
	}
	latest := fresh.machine(region)
	if fresh.Zone != inst.Zone || fresh.Owner != inst.Owner || len(latest.Actions) == 0 ||
		latest.Name != m.Name || latest.dependencyRevision != m.dependencyRevision ||
		!fresh.canResize(region, before) || !fresh.fits(target) {
		return errConflict
	}
	page, err := awsQuery(ctx, c, "ModifyInstanceAttribute", url.Values{
		"InstanceId": {m.ID}, "InstanceType.Value": {target.Name},
	})
	if err != nil {
		return err
	}
	if !page.confirmed() {
		return fail("EC2 did not confirm the type change. Refresh before retrying.")
	}
	updated, err := awsReadInstance(ctx, c, m.ID)
	if err != nil || updated.Type != target.Name || updated.Zone != inst.Zone || updated.Owner != inst.Owner || updated.State != "stopped" ||
		updated.Cores != target.Cores || updated.Threads != target.Threads {
		return fail("EC2 accepted the type change. Refresh to confirm the new allocation before retrying.")
	}
	return nil
}
