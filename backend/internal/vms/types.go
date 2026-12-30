// Package vms discovers and manages virtual machines through local managers
// and personal cloud accounts. Drivers decide which operations a guest supports.
package vms

import "context"

type Inventory struct {
	Providers []Provider `json:"providers"`
	Machines  []Machine  `json:"machines"`
}

type InstallMedium struct {
	Display string `json:"display,omitempty"`
	ID      string `json:"id"`
	Name    string `json:"name"`
	Network string `json:"network"`
}

type Provider struct {
	ConsoleDisabled bool            `json:"consoleDisabled,omitempty"`
	ConnectionDraft string          `json:"connectionDraft,omitempty"`
	InstallMedia    []InstallMedium `json:"installMedia,omitempty"`
	MediaMessage    string          `json:"mediaMessage,omitempty"`
	Observations    bool            `json:"observations,omitempty"`
	Revision        string          `json:"revision,omitempty"`
	Cloud           bool            `json:"cloud,omitempty"`
	Connected       bool            `json:"connected,omitempty"`
	Fields          []CloudField    `json:"fields,omitempty"`
	SetupURL        string          `json:"setupUrl,omitempty"`
	ID              string          `json:"id"`
	Name            string          `json:"name"`
	Tool            string          `json:"tool"`
	Scope           string          `json:"scope"`
	Status          string          `json:"status"` // ready, missing, unavailable, disconnected
	Message         string          `json:"message,omitempty"`
	Create          string          `json:"create,omitempty"` // clone, image, cloud or empty
}

type Machine struct {
	dependencyRevision string     // Disks or networking resources affected by a provider operation.
	noGuestAccess      bool       // Provider-managed workers may expose an address but prohibit login.
	identity           string     // Provider identity for reusable VM names and numeric slots.
	TargetToken        string     `json:"targetToken,omitempty"`
	ConsoleIdentity    string     `json:"consoleIdentity,omitempty"`
	observedUUID       string     // Only for matching a QEMU process to a managed domain.
	KeySSH             []string   `json:"keySSH,omitempty"`
	ExternalID         string     `json:"externalId,omitempty"`
	vmxPath            string     // Root-owned registry path, never a client-supplied file name.
	vmxStorage         string     // VMX attachments can change independently of the snapshot database.
	Cloud              bool       `json:"cloud,omitempty"`
	Provider           string     `json:"provider"`
	ID                 string     `json:"id"`
	Name               string     `json:"name"`
	Project            string     `json:"project,omitempty"`
	State              string     `json:"state"` // running, stopped, paused, suspended, template, unknown
	CPUs               int        `json:"cpus,omitempty"`
	MemoryMiB          int        `json:"memoryMiB,omitempty"`
	DiskGiB            float64    `json:"diskGiB,omitempty"`
	OS                 string     `json:"os,omitempty"`
	Addresses          []string   `json:"addresses,omitempty"`
	Actions            []string   `json:"actions"`
	Display            string     `json:"display,omitempty"` // vnc via the hypervisor, never a network address
	Console            string     `json:"console,omitempty"` // shell, serial
	SSH                []string   `json:"ssh,omitempty"`
	ConsoleDisabled    bool       `json:"consoleDisabled,omitempty"`
	Autostart          *bool      `json:"autostart,omitempty"`
	Note               string     `json:"note,omitempty"`
	Disks              []Disk     `json:"disks,omitempty"`
	Networks           []Network  `json:"networks,omitempty"`
	Snapshots          []Snapshot `json:"snapshots,omitempty"`
}

type Disk struct {
	Name    string  `json:"name"`
	SizeGiB float64 `json:"sizeGiB,omitempty"`
	Format  string  `json:"format,omitempty"`
}

type Network struct {
	Name      string   `json:"name"`
	MAC       string   `json:"mac,omitempty"`
	Network   string   `json:"network,omitempty"`
	Addresses []string `json:"addresses,omitempty"`
}

type Snapshot struct {
	NoDelete  bool   `json:"noDelete,omitempty"`
	NoRestore bool   `json:"noRestore,omitempty"`
	ID        string `json:"id"`
	Name      string `json:"name"`
	Created   string `json:"created,omitempty"`
}

type CreateRequest struct {
	sourceIdentity           string
	sourceDependencyRevision string
	SourceToken              string            `json:"sourceToken,omitempty"`
	Revision                 string            `json:"revision,omitempty"`
	Options                  map[string]string `json:"options,omitempty"`
	Name                     string            `json:"name"`
	Source                   string            `json:"source"` // a machine ID for clones, an image alias otherwise
	CPUs                     int               `json:"cpus,omitempty"`
	MemoryMiB                int               `json:"memoryMiB,omitempty"`
	DiskGiB                  int               `json:"diskGiB,omitempty"`
	VMID                     int               `json:"vmid,omitempty"` // Proxmox
}

type Change struct {
	TargetToken string `json:"targetToken,omitempty"`
	Action      string `json:"action"`
	Snapshot    string `json:"snapshot,omitempty"` // new name or existing ID
	CPUs        int    `json:"cpus,omitempty"`
	MemoryMiB   int    `json:"memoryMiB,omitempty"`
}

// A driver gets a freshly enumerated machine for every operation. Only its
// native ID and metadata can select a guest on the server.
type driver interface {
	info() Provider
	list(context.Context, runner) ([]Machine, error)
	detail(context.Context, runner, Machine) (Machine, error)
	create(context.Context, runner, CreateRequest) error
	change(context.Context, runner, Machine, Change) error
	console(Machine) ([]string, error)
}

type runner interface {
	run(ctx context.Context, tool string, args ...string) ([]byte, error)
	available(ctx context.Context, tool string) bool
	socket(path string) bool
}
