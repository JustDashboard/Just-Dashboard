package vms

// New builds the local catalogue. A driver is probed only when requested.
func New() *Service {
	return newService(hostRunner{}, libvirtDriver{}, proxmoxDriver{}, virtualboxDriver{},
		incusDriver{tool: "incus"}, incusDriver{tool: "lxc"}, multipassDriver{}, xenDriver{}, vmwareDriver{}, standaloneDriver{})
}

// NewCloud registers only the fixed provider APIs implemented here.
func NewCloud(accounts *Accounts, local *Service) *Cloud {
	return newCloud(accounts, local, awsDriver{}, azureDriver{}, gceDriver{}, ociDriver{},
		digitaloceanDriver{}, hetznerDriver{}, linodeDriver{}, scalewayDriver{}, upcloudDriver{}, vultrDriver{})
}
