package vms

import (
	"cmp"
	"context"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"
)

const awsIDPart = `(?:[0-9a-f]{8}|[0-9a-f]{17})$`

var (
	awsInstanceID   = regexp.MustCompile(`^i-` + awsIDPart)
	awsVolumeID     = regexp.MustCompile(`^vol-` + awsIDPart)
	awsInterfaceID  = regexp.MustCompile(`^eni-` + awsIDPart)
	awsAttachmentID = regexp.MustCompile(`^eni-attach-` + awsIDPart)
	awsTypeName     = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,31}\.[a-z0-9-]{1,32}$`)
)

type awsReservation struct {
	Owner     awsValues     `xml:"ownerId"`
	Instances []awsInstance `xml:"instancesSet>item"`
}

type awsInstance struct {
	Owner             string    `xml:"-"` // DescribeInstances reports this on the reservation.
	ID                string    `xml:"-"`
	IDs               awsValues `xml:"instanceId"`
	State             string    `xml:"instanceState>name"`
	Type              string    `xml:"instanceType"`
	Zone              string    `xml:"placement>availabilityZone"`
	Root              string    `xml:"rootDeviceType"`
	RootName          string    `xml:"rootDeviceName"`
	Outpost           string    `xml:"outpostArn"`
	Arch              string    `xml:"architecture"`
	Virtualization    string    `xml:"virtualizationType"`
	Lifecycle         string    `xml:"instanceLifecycle"`
	SpotRequest       *struct{} `xml:"spotInstanceRequestId"`
	Tenancy           string    `xml:"placement>tenancy"`
	PlacementGroup    string    `xml:"placement>groupName"`
	Hibernation       bool      `xml:"hibernationOptions>configured"`
	Enclaves          bool      `xml:"enclaveOptions>enabled"`
	Bandwidth         string    `xml:"networkPerformanceOptions>bandwidthWeighting"`
	BootMode          string    `xml:"currentInstanceBootMode"`
	TPM               string    `xml:"tpmSupport"`
	Reservation       string    `xml:"capacityReservationId"`
	ReservationTarget *struct{} `xml:"capacityReservationSpecification>capacityReservationTarget"`
	Platform          string    `xml:"platformDetails"`
	OS                string    `xml:"platform"`
	Cores             int       `xml:"cpuOptions>coreCount"`
	Threads           int       `xml:"cpuOptions>threadsPerCore"`
	SEVSNP            string    `xml:"cpuOptions>amdSevSnp"`
	Public            string    `xml:"ipAddress"`
	Private           string    `xml:"privateIpAddress"`
	IPv6              string    `xml:"ipv6Address"`
	Managed           bool      `xml:"operator>managed"`
	Tags              []struct {
		Key   string `xml:"key"`
		Value string `xml:"value"`
	} `xml:"tagSet>item"`
	Devices []struct {
		ID       awsValues `xml:"ebs>volumeId"`
		Name     string    `xml:"deviceName"`
		Owner    awsValues `xml:"ebs>volumeOwnerId"`
		State    string    `xml:"ebs>status"`
		Managed  bool      `xml:"ebs>operator>managed"`
		Resource string    `xml:"ebs>associatedResource"`
		Card     int       `xml:"ebs>ebsCardIndex"`
		Delete   awsValues `xml:"ebs>deleteOnTermination"`
	} `xml:"blockDeviceMapping>item"`
	Interfaces []struct {
		Attachment awsValues `xml:"attachment>attachmentId"`
		Index      awsValues `xml:"attachment>deviceIndex"`
		Status     awsValues `xml:"attachment>status"`
		Delete     awsValues `xml:"attachment>deleteOnTermination"`
		Kind       string    `xml:"interfaceType"`
		Queues     int       `xml:"attachment>enaQueueCount"`
		Card       int       `xml:"attachment>networkCardIndex"`
		Express    bool      `xml:"attachment>enaSrdSpecification>enaSrdEnabled"`
		ID         awsValues `xml:"networkInterfaceId"`
		Subnet     string    `xml:"subnetId"`
		MAC        string    `xml:"macAddress"`
		Private    string    `xml:"privateIpAddress"`
		Public     awsValues `xml:"association>publicIp"`
		IPv4       []struct {
			Private string    `xml:"privateIpAddress"`
			Public  awsValues `xml:"association>publicIp"`
		} `xml:"privateIpAddressesSet>item"`
		IPv6         []string   `xml:"ipv6AddressesSet>item>ipv6Address"`
		IPv4Prefixes []struct{} `xml:"ipv4PrefixSet>item"`
		IPv6Prefixes []struct{} `xml:"ipv6PrefixSet>item"`
	} `xml:"networkInterfaceSet>item"`
}

type awsVolume struct {
	ID          awsValues `xml:"volumeId"`
	Size        int       `xml:"size"`
	Owner       awsValues `xml:"ownerId"`
	Zone        string    `xml:"availabilityZone"`
	State       string    `xml:"status"`
	Managed     bool      `xml:"operator>managed"`
	Multi       bool      `xml:"multiAttachEnabled"`
	Attachments []struct {
		Volume   awsValues `xml:"volumeId"`
		Instance awsValues `xml:"instanceId"`
		Device   string    `xml:"device"`
		State    string    `xml:"status"`
		Resource string    `xml:"associatedResource"`
		Service  string    `xml:"instanceOwningService"`
	} `xml:"attachmentSet>item"`
}

type awsInstanceType struct {
	Name            string    `xml:"instanceType"`
	CPUs            int       `xml:"vCpuInfo>defaultVCpus"`
	Memory          int       `xml:"memoryInfo>sizeInMiB"`
	Arch            []string  `xml:"processorInfo>supportedArchitectures>item"`
	Metal           bool      `xml:"bareMetal"`
	InRegion        *bool     `xml:"supportedInRegion"`
	UsageClasses    []string  `xml:"supportedUsageClasses>item"`
	RootDevices     []string  `xml:"supportedRootDeviceTypes>item"`
	Virtualization  []string  `xml:"supportedVirtualizationTypes>item"`
	Cores           int       `xml:"vCpuInfo>defaultCores"`
	Threads         int       `xml:"vCpuInfo>defaultThreadsPerCore"`
	LocalStorage    awsValues `xml:"instanceStorageSupported"`
	StorageInfo     *struct{} `xml:"instanceStorageInfo"`
	Hypervisor      string    `xml:"hypervisor"`
	BootModes       []string  `xml:"supportedBootModes>item"`
	TPM             string    `xml:"nitroTpmSupport"`
	NVMe            string    `xml:"ebsInfo>nvmeSupport"`
	AttachmentLimit string    `xml:"ebsInfo>attachmentLimitType"`
	MaxAttachments  int       `xml:"ebsInfo>maximumEbsAttachments"`
	ENA             string    `xml:"networkInfo>enaSupport"`
	MaxNICs         int       `xml:"networkInfo>maximumNetworkInterfaces"`
	MaxIPv4         int       `xml:"networkInfo>ipv4AddressesPerInterface"`
	MaxIPv6         int       `xml:"networkInfo>ipv6AddressesPerInterface"`
	GPU             *struct{} `xml:"gpuInfo"`
	FPGA            *struct{} `xml:"fpgaInfo"`
	Inference       *struct{} `xml:"inferenceAcceleratorInfo"`
	Neuron          *struct{} `xml:"neuronInfo"`
}

// NVMe instance store is attached automatically, even if an EBS root
// volume is the only disk in DescribeInstances. Stop erases those disks.
// https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/add-instance-store-volumes.html
func (plan awsInstanceType) ebsOnly() bool {
	return plan.LocalStorage.only() == "false" && plan.StorageInfo == nil
}

func (awsDriver) list(ctx context.Context, c cloudClient) ([]Machine, error) {
	params := url.Values{
		"Filter.1.Name":    {"instance-state-name"},
		"Filter.1.Value.1": {"pending"},
		"Filter.1.Value.2": {"running"},
		"Filter.1.Value.3": {"stopping"},
		"Filter.1.Value.4": {"stopped"},
	}
	reservations, err := awsPages(ctx, c, "DescribeInstances", params, func(p awsResponse) *awsSet[awsReservation] { return p.Reservations })
	if err != nil {
		return nil, err
	}
	seen := make(map[string]bool)
	var machines []Machine
	for _, r := range reservations {
		if len(r.Instances) == 0 {
			return nil, fail("EC2 returned an incomplete reservation. Refresh to try again.")
		}
		for _, instance := range r.Instances {
			instance.ID = instance.IDs.only()
			instance.Owner = r.Owner.only()
			// MaxResults counts reservations, which can each contain many VMs.
			if len(seen) >= 2000 {
				return nil, fail("The region exceeds the dashboard limit of 2,000 EC2 instances.")
			}
			if !awsInstanceID.MatchString(instance.ID) || seen[instance.ID] {
				return nil, fail("EC2 returned missing or ambiguous instance IDs.")
			}
			seen[instance.ID] = true
			if instance.State != "terminated" && instance.State != "shutting-down" {
				machines = append(machines, instance.machine(c.credentials["region"]))
			}
		}
	}
	// EC2 does not guarantee stable order across pages or refreshes.
	slices.SortFunc(machines, func(a, b Machine) int {
		return cmp.Or(cmp.Compare(a.Name, b.Name), cmp.Compare(a.ID, b.ID))
	})
	return machines, nil
}

func (inst awsInstance) machine(region string) Machine {
	// Inventory only needs DescribeInstances. Stop controls are added when
	// detail can also verify this exact instance type.
	return inst.machineWithType(region, awsInstanceType{})
}

func (inst awsInstance) managed() bool {
	if inst.Managed {
		return true
	}
	for _, tag := range inst.Tags {
		switch tag.Key {
		case "aws:autoscaling:groupName", "aws:ec2:fleet-id", "aws:ec2spot:fleet-request-id":
			return true
		}
	}
	return false
}

func (inst awsInstance) spot() bool {
	return inst.Lifecycle == "spot" || inst.SpotRequest != nil
}

// EC2 can delete attached volumes and interfaces with the instance. Bind
// their provider identities and policies even if the order changes or
// DescribeVolumes is unavailable. Missing flags do not imply retention.
func (inst awsInstance) attachmentRevision() (string, bool) {
	blocks := make([]string, 0, len(inst.Devices))
	interfaces := make([]string, 0, len(inst.Interfaces))
	canDelete := len(inst.Devices) > 0
	seen := make(map[string]bool)
	rootFound := false
	for _, d := range inst.Devices {
		id, policy := d.ID.only(), d.Delete.only()
		if !awsVolumeID.MatchString(id) || seen[id] || d.Name == "" || seen[d.Name] ||
			d.Managed || d.Resource != "" || d.State != "attached" ||
			(policy != "true" && policy != "false") ||
			(len(d.Owner) != 0 && (d.Owner.only() == "" || d.Owner.only() != inst.Owner)) {
			canDelete = false
		}
		rootFound = rootFound || d.Name == inst.RootName
		seen[id], seen[d.Name] = true, true
		blocks = append(blocks, cloudDependencyRevision(d))
	}
	// Every instance has a primary interface at device 0 on card 0. Its
	// absence is an incomplete response, not evidence of nothing to delete.
	slots := make(map[[2]int]bool)
	for _, n := range inst.Interfaces {
		id, attachment, policy := n.ID.only(), n.Attachment.only(), n.Delete.only()
		index, err := strconv.Atoi(n.Index.only())
		slot := [2]int{n.Card, index}
		if err != nil || index < 0 || n.Card < 0 || slots[slot] || n.Status.only() != "attached" ||
			!awsInterfaceID.MatchString(id) || seen[id] || !awsAttachmentID.MatchString(attachment) || seen[attachment] ||
			(policy != "true" && policy != "false") {
			canDelete = false
		}
		seen[id], seen[attachment], slots[slot] = true, true, true
		interfaces = append(interfaces, cloudDependencyRevision(n.ID, n.Attachment, n.Delete, n.Card, n.Index, n.Status))
	}
	slices.Sort(blocks)
	slices.Sort(interfaces)
	return cloudDependencyRevision(inst.RootName, blocks, interfaces), canDelete && rootFound && slots[[2]int{0, 0}]
}

func (inst awsInstance) machineWithType(region string, plan awsInstanceType) Machine {
	m := Machine{ID: inst.ID, identity: inst.Owner, Name: inst.ID, Project: cmp.Or(inst.Zone, region), State: "unknown", OS: cmp.Or(inst.Platform, inst.OS)}
	if awsTypeName.MatchString(inst.Type) {
		m.Project += " · " + inst.Type
	}
	if inst.Cores > 0 && inst.Cores <= 4096 && inst.Threads > 0 && inst.Threads <= 8 {
		m.CPUs = inst.Cores * inst.Threads
	}
	// Most tags, instance profiles and the client token are private metadata.
	// Only the display name is copied out of the tag set.
	for _, tag := range inst.Tags {
		if tag.Key == "Name" {
			name := strings.TrimSpace(tag.Value)
			if name != "" && len(name) <= 1024 && strings.IndexFunc(name, func(r rune) bool { return !unicode.IsPrint(r) }) < 0 {
				m.Name = name
			}
		}
	}
	revision, canDelete := inst.attachmentRevision()
	m.dependencyRevision = revision
	inst.networks(&m)
	for _, device := range inst.Devices {
		if id := device.ID.only(); awsVolumeID.MatchString(id) {
			format := "EBS"
			switch device.Delete.only() {
			case "true":
				format += " · deleted on termination"
			case "false":
				format += " · retained on termination"
			default:
				format += " · deletion policy unknown"
			}
			m.Disks = append(m.Disks, Disk{Name: id, Format: format})
		}
	}
	if inst.State == "running" || inst.State == "stopped" {
		m.State = inst.State
	}
	switch {
	case inst.managed():
		// The EC2 operator flag prohibits user logins. An Auto Scaling
		// group tag alone only hands lifecycle control to the group.
		m.noGuestAccess, m.ConsoleDisabled = inst.Managed, inst.Managed
		m.Note = "Manage this instance through the AWS service that controls it."
	case inst.spot():
		// DescribeInstances does not establish request type or eligibility
		// to stop or start. Termination can reopen a persistent request.
		m.Note = "Manage power and termination through the Spot request in EC2. A persistent request can launch a replacement."
	case inst.Root != "ebs":
		m.Note = "Only instances with an EBS root volume can be stopped and started here."
	case m.State == "running" && (plan.Name != inst.Type || !plan.ebsOnly()):
		if plan.StorageInfo != nil || plan.LocalStorage.only() == "true" {
			m.Note = "Stopping this instance erases instance store data. Back up local disks before stopping it in EC2."
		} else {
			m.Note = "Stopping requires verified EBS-only hardware. Check ec2:DescribeInstanceTypes access."
		}
	case m.State == "running":
		// RebootInstances may fall back to a hard reboot. The dashboard's
		// restart action is strictly graceful, so do not advertise it.
		m.Actions = []string{"shutdown", "force-stop"}
	case m.State == "stopped":
		m.Actions = []string{"start"}
		if canDelete {
			m.Actions = append(m.Actions, "delete")
		} else {
			m.Note = "Termination needs verified EBS and network attachments and their deletion policies."
		}
	case inst.State == "pending":
		m.Note = "EC2 is starting this instance. Refresh to check its state."
	case inst.State == "stopping":
		m.Note = "EC2 is stopping this instance. Refresh to check its state."
	default:
		m.Note = "EC2 did not report a stable power state."
	}
	return m
}

func awsReadInstance(ctx context.Context, c cloudClient, id string) (awsInstance, error) {
	if !awsInstanceID.MatchString(id) {
		return awsInstance{}, errInvalid
	}
	// EC2 refuses MaxResults together with InstanceId. A detail read must
	// return exactly the guest selected in the fresh regional inventory.
	page, err := awsQuery(ctx, c, "DescribeInstances", url.Values{"InstanceId.1": {id}})
	if err != nil {
		return awsInstance{}, err
	}
	if page.NextToken != "" || page.Reservations == nil || len(page.Reservations.Items) != 1 || len(page.Reservations.Items[0].Instances) != 1 {
		return awsInstance{}, errConflict
	}
	instance := page.Reservations.Items[0].Instances[0]
	instance.ID = instance.IDs.only()
	instance.Owner = page.Reservations.Items[0].Owner.only()
	if instance.ID != id || instance.State == "terminated" || instance.State == "shutting-down" {
		return awsInstance{}, errConflict
	}
	return instance, nil
}

func (awsDriver) detail(ctx context.Context, c cloudClient, m Machine) (Machine, error) {
	instance, err := awsReadInstance(ctx, c, m.ID)
	if err != nil {
		return Machine{}, err
	}
	if m.identity != "" && m.identity != instance.Owner {
		return Machine{}, errConflict
	}
	// DescribeInstanceTypes and DescribeVolumes are optional read grants.
	// Losing one must not hide a VM or invent its memory or disk capacity.
	var plan awsInstanceType
	if awsTypeName.MatchString(instance.Type) {
		plan, _ = awsReadType(ctx, c, instance.Type)
	}
	detail := instance.machineWithType(c.credentials["region"], plan)
	detail.MemoryMiB = max(0, plan.Memory)
	if detail.CPUs == 0 {
		detail.CPUs = max(0, plan.CPUs)
	}
	if detail.State == "running" && !detail.noGuestAccess {
		awsPublicIPv6(ctx, c, &detail)
	}
	volumes := awsVolumeSizes(ctx, c, &detail, instance)
	if instance.canInspectSnapshots() {
		note := awsSnapshotDetail(ctx, c, instance, volumes, &detail)
		detail.Note = strings.TrimSpace(detail.Note + " " + note)
		if detail.State == "stopped" && !instance.spot() {
			if instance.canResize(c.credentials["region"], plan) {
				detail.Actions = append(detail.Actions, "resize")
				detail.Note += " Resizing stays in the current EC2 family and Availability Zone."
			} else {
				detail.Note += " Resizing here requires a compatible EBS-only On-Demand type with default CPU settings."
			}
		}
	}
	// The service uses a separate deadline for mutations. An expired read
	// must never become permission to operate on a stale power state.
	if ctx.Err() != nil {
		return Machine{}, errTimeout
	}
	return detail, nil
}

func awsReadType(ctx context.Context, c cloudClient, name string) (awsInstanceType, error) {
	page, err := awsQuery(ctx, c, "DescribeInstanceTypes", url.Values{"InstanceType.1": {name}})
	if err != nil {
		return awsInstanceType{}, err
	}
	if page.NextToken != "" || page.Types == nil || len(page.Types.Items) != 1 || page.Types.Items[0].Name != name {
		return awsInstanceType{}, fail("EC2 could not confirm the instance type in this region.")
	}
	return page.Types.Items[0], nil
}

func awsVolumeSizes(ctx context.Context, c cloudClient, m *Machine, instance awsInstance) map[string]awsVolume {
	if len(m.Disks) == 0 || len(m.Disks) != len(instance.Devices) || len(m.Disks) > 128 {
		return nil
	}
	params := url.Values{}
	volumes := make(map[string]awsVolume, len(m.Disks))
	for i, disk := range m.Disks {
		if _, duplicate := volumes[disk.Name]; duplicate {
			return nil
		}
		volumes[disk.Name] = awsVolume{}
		params.Set("VolumeId."+strconv.Itoa(i+1), disk.Name)
	}
	page, err := awsQuery(ctx, c, "DescribeVolumes", params)
	if err != nil || page.NextToken != "" || len(page.Volumes) != len(m.Disks) {
		return nil
	}
	for _, volume := range page.Volumes {
		id := volume.ID.only()
		if previous, requested := volumes[id]; !requested || previous.Size != 0 || volume.Size <= 0 {
			return nil
		}
		volumes[id] = volume
	}
	for i := range m.Disks {
		m.Disks[i].SizeGiB = float64(volumes[m.Disks[i].Name].Size)
		m.DiskGiB += m.Disks[i].SizeGiB
	}
	return volumes
}

func (awsDriver) change(ctx context.Context, c cloudClient, m Machine, change Change) error {
	if !awsInstanceID.MatchString(m.ID) {
		return errInvalid
	}
	if err := validateChange(m, change); err != nil {
		return err
	}
	params := url.Values{"InstanceId.1": {m.ID}}
	var action string
	switch change.Action {
	case "snapshot", "delete-snapshot":
		return awsChangeSnapshot(ctx, c, m, change)
	case "resize":
		return awsResize(ctx, c, m, change)
	case "start":
		action = "StartInstances"
	case "shutdown", "force-stop":
		action = "StopInstances"
		if change.Action == "force-stop" {
			params.Set("SkipOsShutdown", "true")
		}
	case "delete":
		action = "TerminateInstances"
	default:
		return errUnsupported
	}
	// TerminateInstances also accepts running instances. After the optional
	// reads, recheck power state, management and the hardware before a stop.
	inst, err := awsReadInstance(ctx, c, m.ID)
	if err != nil {
		return err
	}
	var plan awsInstanceType
	if action == "StopInstances" {
		if !awsTypeName.MatchString(inst.Type) {
			return errConflict
		}
		plan, err = awsReadType(ctx, c, inst.Type)
		if err != nil {
			return err
		}
	}
	current := inst.machineWithType(c.credentials["region"], plan)
	if current.identity != m.identity || current.Project != m.Project || current.State != m.State ||
		current.Name != m.Name || current.dependencyRevision != m.dependencyRevision || validateChange(current, change) != nil {
		return errConflict
	}
	page, err := awsQuery(ctx, c, action, params)
	if err != nil {
		return err
	}
	if page.confirmedID() != m.ID {
		return fail("EC2 did not confirm the change for this instance. Refresh before retrying.")
	}
	return nil
}
