// Package blueprint holds the reviewed, versioned workload definitions that
// ship with the dashboard.
//
// A blueprint is data, not a script. It is parsed with unknown fields rejected,
// rendered by a pure function, and validated in CI against the same rules a
// reviewer would apply by hand. Nothing here downloads or executes anything;
// rendering produces a normalized plan that the deployment engine then runs
// through exactly the same path as a hand-built container.
package blueprint

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
)

// Profile is the workload shape. It decides which normalized defaults and
// which operational surfaces a deployment gets, and nothing else.
type Profile string

const (
	ProfileWeb      Profile = "web"
	ProfileDatabase Profile = "database"
	ProfileTool     Profile = "tool"
	ProfileWorker   Profile = "worker"
	ProfileGame     Profile = "game"
	ProfileCompose  Profile = "compose"
)

// Category groups blueprints in the picker. It is presentation only.
type Category string

const (
	CategoryHTTP       Category = "http"
	CategoryDatabase   Category = "database"
	CategoryTool       Category = "tool"
	CategoryAutomation Category = "automation"
	CategoryGame       Category = "game"
)

// InputKind is the closed set of field types a blueprint may ask for. A kind
// the renderer cannot validate is a kind a blueprint cannot declare.
type InputKind string

const (
	InputText    InputKind = "text"
	InputSecret  InputKind = "secret"
	InputNumber  InputKind = "number"
	InputBoolean InputKind = "boolean"
	InputChoice  InputKind = "choice"
	InputDomain  InputKind = "domain"
	InputMemory  InputKind = "memory"
	InputAccept  InputKind = "accept"
)

// OperationKind is the closed operation vocabulary. Install, release, startup
// and stop steps may only be one of these; there is no "run this shell string"
// escape, which is the whole point of shipping data rather than scripts.
type OperationKind string

const (
	OperationSetVariable   OperationKind = "set_variable"
	OperationWriteFile     OperationKind = "write_file"
	OperationConsole       OperationKind = "console_command"
	OperationStopSignal    OperationKind = "stop_signal"
	OperationWaitForLog    OperationKind = "wait_for_log"
	OperationFetchArtifact OperationKind = "fetch_artifact"
)

// CheckKind mirrors the deployment engine's own readiness vocabulary. A
// blueprint cannot invent a check the runner does not implement.
type CheckKind string

const (
	CheckHTTP      CheckKind = "http"
	CheckTCP       CheckKind = "tcp"
	CheckDocker    CheckKind = "docker_health"
	CheckCommand   CheckKind = "command"
	CheckHandshake CheckKind = "game_handshake"
	// CheckUDPProbe sends one datagram to a UDP port and passes when the
	// server answers it. A protocol a proxy cannot carry still has to say it
	// is up: a Bedrock server answers a RakNet ping long after its process
	// has started.
	CheckUDPProbe CheckKind = "udp_probe"
)

// AccessKind is how the first person to open this workload gets in. It is a
// closed vocabulary because the alternative is what the catalogue used to
// ship: a sentence in the description, or nothing at all, and an operator
// staring at a login form for an account that does not exist.
type AccessKind string

const (
	// AccessSetup: the application asks the first visitor to create the
	// account. Whoever opens the address first becomes its owner.
	AccessSetup AccessKind = "setup"
	// AccessCredentials: a name decided here, a password generated here, both
	// handed to the image as environment before it ever starts.
	AccessCredentials AccessKind = "credentials"
	// AccessToken: one generated value is the whole credential.
	AccessToken AccessKind = "token"
	// AccessClient: nothing signs in through a browser. Another program
	// connects with the generated credential.
	AccessClient AccessKind = "client"
	// AccessOpen: no authentication of its own.
	AccessOpen AccessKind = "open"
	// AccessManaged: the dashboard finishes the first-run setup itself, before
	// anyone else can reach the address, and keeps the login. Only a stack's
	// preset can say so, because only a stack's configuration pass does it,
	// and every preset says so: "setup" there told the person that the first
	// visitor claims an account the dashboard had already made. The login is
	// the stack's own credential, revealed and changed on the stack's page,
	// not a variable, so the block names none.
	AccessManaged AccessKind = "managed"
	// AccessUnavailable: the first credential is not something this dashboard
	// can hand over — the image prints it into its own log, or ships the same
	// one to everybody. It is the defect this field was added to find, so it is
	// legal only on a definition that has been retired for it.
	AccessUnavailable AccessKind = "unavailable"
)

// Access is the answer to "I deployed it, I opened it, now what?". Every
// blueprint declares one, and validation refuses a credentials or token kind
// that does not name a generated secret: "the password is in the container
// logs" is a thing an image may do and a thing this catalogue may not ship.
type Access struct {
	Kind AccessKind `json:"kind"`
	// Username is the account name an image fixes and does not let the
	// operator choose, such as Grafana's admin.
	Username string `json:"username,omitempty"`
	// UsernameVariable is the environment variable an input writes the chosen
	// account name into. It is named rather than copied so the dashboard reads
	// the value the deployment actually runs with.
	UsernameVariable string `json:"usernameVariable,omitempty"`
	// SecretVariable is the generated secret that is the password or the token.
	SecretVariable string `json:"secretVariable,omitempty"`
	// Path is where the first sign-in happens when it is not the root.
	Path string `json:"path,omitempty"`
	// Note is what the operator is told before deploying and again afterwards.
	Note string `json:"note"`
}

type Provenance struct {
	Maintainer       string `json:"maintainer"`
	License          string `json:"license"`
	UpstreamURL      string `json:"upstreamUrl"`
	ReviewedAt       string `json:"reviewedAt"`
	MinimumDashboard string `json:"minimumDashboard"`
	UpdateNotes      string `json:"updateNotes,omitempty"`
}

// Image pins the runtime image. Tag is the compatible tag policy; the digest
// is resolved at deployment time and recorded on the release, so a mutable tag
// never silently becomes a different release.
type Image struct {
	Reference  string   `json:"reference"`
	TagPolicy  string   `json:"tagPolicy"`
	Platforms  []string `json:"platforms,omitempty"`
	PullPolicy string   `json:"pullPolicy,omitempty"`
	// Command replaces the image's default arguments; its entrypoint stays.
	// It is an argument vector, never a shell string, and it is not
	// templated: an image that needs an input in its arguments takes it from
	// a variable instead.
	Command []string `json:"command,omitempty"`
}

type Choice struct {
	Value       string `json:"value"`
	Label       string `json:"label"`
	Description string `json:"description,omitempty"`
	// Image overrides the blueprint image when this choice is selected. It is
	// how one blueprint offers Vanilla, Paper and Fabric without becoming
	// three blueprints that drift apart.
	Image string `json:"image,omitempty"`
}

type Input struct {
	Name        string    `json:"name"`
	Kind        InputKind `json:"kind"`
	Label       string    `json:"label"`
	Description string    `json:"description,omitempty"`
	Default     string    `json:"default,omitempty"`
	Required    bool      `json:"required,omitempty"`
	Advanced    bool      `json:"advanced,omitempty"`
	Minimum     int       `json:"minimum,omitempty"`
	Maximum     int       `json:"maximum,omitempty"`
	Pattern     string    `json:"pattern,omitempty"`
	Choices     []Choice  `json:"choices,omitempty"`
	// Variable is the environment variable this input becomes. An input with
	// no variable only steers rendering.
	Variable string `json:"variable,omitempty"`
	// AcceptURL is the exact agreement an "accept" input refers to. Accepting
	// without a linked document is not consent.
	AcceptURL string `json:"acceptUrl,omitempty"`
}

// Secret is generated server-side. The blueprint declares its shape and where
// it is referenced; it never declares a value, and CI refuses one that does.
type Secret struct {
	Name        string `json:"name"`
	Variable    string `json:"variable"`
	Label       string `json:"label"`
	Description string `json:"description,omitempty"`
	Length      int    `json:"length"`
	// Alphabet is empty for letters and digits, which are safe inside a URL
	// and a shell, or "hex" for an application that refuses any other shape
	// (Outline's and Ghost's keys are hexadecimal).
	Alphabet string `json:"alphabet,omitempty"`
}

type Port struct {
	Name     string `json:"name"`
	Internal int    `json:"internal"`
	Protocol string `json:"protocol"`
	Purpose  string `json:"purpose"`
	// Exposure is "proxy" (behind the dashboard's reverse proxy), "direct"
	// (a published host port, for protocols a proxy cannot carry) or
	// "internal" (never published).
	Exposure string `json:"exposure"`
	Primary  bool   `json:"primary,omitempty"`
	// HostInput names the number input whose value is the host port a
	// direct port is published on. Without one a direct port is published on
	// its own number, as every built-in's is; with one, a template saved from
	// a deployment keeps the publication that deployment chose as an answer
	// the next deployment gives, instead of writing this server's port in.
	HostInput string `json:"hostInput,omitempty"`
}

type Volume struct {
	Name     string `json:"name"`
	Target   string `json:"target"`
	Purpose  string `json:"purpose"`
	Data     bool   `json:"data"`
	Backup   bool   `json:"backup"`
	ReadOnly bool   `json:"readOnly,omitempty"`
	// From is the Docker volume this one holds the data of on the server
	// the template was exported from, set only by the hub link's
	// project.export: that server's archives name the volume so, and a
	// restore on another server takes this volume's data from the root that
	// holds it. Never set in a catalogue blueprint or a saved template.
	From string `json:"from,omitempty"`
}

type Resources struct {
	MemoryMB    int     `json:"memoryMb"`
	MinMemoryMB int     `json:"minMemoryMb"`
	CPUs        float64 `json:"cpus,omitempty"`
}

type Check struct {
	Name           string    `json:"name"`
	Kind           CheckKind `json:"kind"`
	Phase          string    `json:"phase"`
	Required       bool      `json:"required"`
	Path           string    `json:"path,omitempty"`
	Port           string    `json:"port,omitempty"`
	Command        []string  `json:"command,omitempty"`
	TimeoutSeconds int       `json:"timeoutSeconds,omitempty"`
	// Payload is the datagram a udp_probe sends, in hexadecimal: data, so a
	// definition says what to ask without a probe that runs anything. Expect
	// is a hexadecimal prefix the answer must begin with; empty accepts any
	// answer at all.
	Payload string `json:"payload,omitempty"`
	Expect  string `json:"expect,omitempty"`
}

type Operation struct {
	Kind           OperationKind `json:"kind"`
	Name           string        `json:"name,omitempty"`
	Value          string        `json:"value,omitempty"`
	Path           string        `json:"path,omitempty"`
	Content        string        `json:"content,omitempty"`
	Signal         string        `json:"signal,omitempty"`
	Pattern        string        `json:"pattern,omitempty"`
	URL            string        `json:"url,omitempty"`
	Checksum       string        `json:"checksum,omitempty"`
	MaxBytes       int64         `json:"maxBytes,omitempty"`
	TimeoutSeconds int           `json:"timeoutSeconds,omitempty"`
}

// Operations are the closed steps a definition may ask for. An install
// write_file is a file rendered from the inputs and the generated secrets and
// written into the volume that holds its path before the container first
// starts, where nothing is yet; a startup fetch_artifact is a download into a
// volume, verified against its pinned digest before the container starts.
type Operations struct {
	Install []Operation `json:"install,omitempty"`
	Release []Operation `json:"release,omitempty"`
	Startup []Operation `json:"startup,omitempty"`
	Stop    []Operation `json:"stop,omitempty"`
}

// ConfigFile is a file the operator may safely edit after deployment. Format
// gives the settings editor a parser; "raw" means text with no structure and
// no structured editor.
type ConfigFile struct {
	Path            string     `json:"path"`
	Label           string     `json:"label"`
	Format          string     `json:"format"`
	Description     string     `json:"description,omitempty"`
	RestartRequired bool       `json:"restartRequired,omitempty"`
	Properties      []Property `json:"properties,omitempty"`
}

// Property is one known key inside a ConfigFile. Only declared keys get a
// structured control; everything else stays in the raw preview.
type Property struct {
	Key         string    `json:"key"`
	Kind        InputKind `json:"kind"`
	Label       string    `json:"label"`
	Description string    `json:"description,omitempty"`
	Default     string    `json:"default,omitempty"`
	Minimum     int       `json:"minimum,omitempty"`
	Maximum     int       `json:"maximum,omitempty"`
	Choices     []Choice  `json:"choices,omitempty"`
}

// Automation is a schedule preset offered at creation. It is a suggestion the
// operator accepts or declines; nothing is scheduled without that choice.
type Automation struct {
	Name        string   `json:"name"`
	Description string   `json:"description"`
	Cron        string   `json:"cron"`
	Timezone    string   `json:"timezone,omitempty"`
	Actions     []string `json:"actions"`
	Default     bool     `json:"default,omitempty"`
}

// Update describes how this blueprint learns that a newer version exists.
type Update struct {
	Detector      string `json:"detector"`
	VersionSource string `json:"versionSource,omitempty"`
	Notes         string `json:"notes,omitempty"`
	BackupFirst   bool   `json:"backupFirst,omitempty"`
}

// Security is the explicit declaration a blueprint must make before it may ask
// for anything privileged. Absence means denied.
type Security struct {
	Privileged   bool     `json:"privileged,omitempty"`
	HostNetwork  bool     `json:"hostNetwork,omitempty"`
	Capabilities []string `json:"capabilities,omitempty"`
	Devices      []string `json:"devices,omitempty"`
	Reason       string   `json:"reason,omitempty"`
}

// ServiceRole is what one service is to the stack it belongs to. The picker
// names it, and validation holds each role to its own rule: a database keeps
// its data on a volume, and only an application is ever the public service.
type ServiceRole string

const (
	RoleApp      ServiceRole = "app"
	RoleWorker   ServiceRole = "worker"
	RoleDatabase ServiceRole = "database"
	RoleCache    ServiceRole = "cache"
)

// StartCondition is what a dependency must reach before Compose starts the
// service that waits for it. These are Compose's own three conditions.
type StartCondition string

const (
	StartHealthy   StartCondition = "healthy"
	StartStarted   StartCondition = "started"
	StartCompleted StartCondition = "completed"
)

type Dependency struct {
	Service   string         `json:"service"`
	Condition StartCondition `json:"condition"`
}

// Healthcheck is the Docker healthcheck a service carries. Test is an argument
// vector run without a shell, like every other command a blueprint declares,
// and it is not templated: a secret in a healthcheck would sit in plain text
// in every `docker inspect`.
type Healthcheck struct {
	Test               []string `json:"test"`
	IntervalSeconds    int      `json:"intervalSeconds"`
	TimeoutSeconds     int      `json:"timeoutSeconds"`
	Retries            int      `json:"retries"`
	StartPeriodSeconds int      `json:"startPeriodSeconds,omitempty"`
}

// Environment is one variable a service starts with. Value is literal text in
// which two typed references may appear: {{secret.<name>}}, a secret this
// blueprint generates, and {{variable.<NAME>}}, a variable the rendered plan
// carries (an input's, or one a startup operation sets). Both render as
// Compose interpolations of the deployment's own variables, so the rendered
// document never holds a value — the generated password two services share is
// sealed once and handed to each of them at start.
type Environment struct {
	Name  string `json:"name"`
	Value string `json:"value"`
}

// Service is one container of a multi-service template. A blueprint that
// declares services is a Compose template: it deploys through the Compose
// release path rather than as one image, exactly one of its services owns the
// deployment's domain, and every other one stays on a private network with
// nothing published.
type Service struct {
	Name        string        `json:"name"`
	Role        ServiceRole   `json:"role"`
	Purpose     string        `json:"purpose"`
	Image       Image         `json:"image"`
	Environment []Environment `json:"environment,omitempty"`
	// Ports are what the service listens on. Exactly one port of the whole
	// template is "proxy": the public service's, routed to the domain. Every
	// other port is "internal" and documents what the stack talks to.
	Ports       []Port       `json:"ports,omitempty"`
	Volumes     []Volume     `json:"volumes,omitempty"`
	Resources   Resources    `json:"resources"`
	Healthcheck Healthcheck  `json:"healthcheck"`
	DependsOn   []Dependency `json:"dependsOn,omitempty"`
	// Egress lets a private service reach the internet, for a worker that
	// sends mail or downloads models. Without it a private service is on an
	// internal network that has no route out.
	Egress bool `json:"egress,omitempty"`
	// Address is the DNS label a stack's private web interface is given an
	// address of its own with, beside the deployment's domain
	// (ServiceHostname): "requests" makes media.example.com's Seerr
	// media-requests.example.com. Only a stack's service with a loopback
	// port has one; the route to it is an ordinary domain of the plan.
	Address string `json:"address,omitempty"`
}

// Fixture is the expected render for a named set of inputs. Every blueprint
// ships at least one, and CI renders it and compares the digest.
type Fixture struct {
	Name   string            `json:"name"`
	Inputs map[string]string `json:"inputs"`
	Digest string            `json:"digest"`
}

type Blueprint struct {
	ID          string   `json:"id"`
	Version     string   `json:"version"`
	Name        string   `json:"name"`
	Category    Category `json:"category"`
	Profile     Profile  `json:"profile"`
	Description string   `json:"description"`
	IconID      string   `json:"iconId"`
	DocsURL     string   `json:"docsUrl"`
	Access      Access   `json:"access"`
	// Retired is why this definition is no longer offered. A retired blueprint
	// stays shipped and stays resolvable, because a deployment already running
	// one re-resolves its definition on every redeploy; deleting the file would
	// turn somebody's working service into an unredeployable one.
	Retired string `json:"retired,omitempty"`
	// Stack names the smart stack (internal/stacks) this Compose template is
	// a preset of. The dashboard configures such a deployment's services and
	// links them to each other once its release is live, so it is offered on
	// the Stacks tab with the stack's own questions rather than in the
	// template catalogue, and an added template may not claim one.
	Stack      string       `json:"stack,omitempty"`
	Provenance Provenance   `json:"provenance"`
	Image      Image        `json:"image"`
	Inputs     []Input      `json:"inputs,omitempty"`
	Secrets    []Secret     `json:"secrets,omitempty"`
	Ports      []Port       `json:"ports,omitempty"`
	Volumes    []Volume     `json:"volumes,omitempty"`
	Resources  Resources    `json:"resources"`
	Checks     []Check      `json:"checks,omitempty"`
	Operations Operations   `json:"operations"`
	Files      []ConfigFile `json:"files,omitempty"`
	Automation []Automation `json:"automation,omitempty"`
	Update     Update       `json:"update"`
	Security   Security     `json:"security"`
	Fixtures   []Fixture    `json:"fixtures,omitempty"`
	// Services makes this a Compose template (profile "compose"): the
	// top-level image, ports, volumes and resources stay empty and each
	// service declares its own.
	Services []Service `json:"services,omitempty"`
}

// IsCompose says whether this definition is a multi-service Compose template
// rather than a single image.
func (b *Blueprint) IsCompose() bool {
	return b != nil && (b.Profile == ProfileCompose || len(b.Services) > 0)
}

// PublicService is the one service routed to the deployment's domain: the
// service that owns the template's only proxy port. It is nil for a
// single-image blueprint, and for a Compose template validation refuses.
func (b *Blueprint) PublicService() *Service {
	if b == nil {
		return nil
	}
	for index := range b.Services {
		for _, port := range b.Services[index].Ports {
			if port.Exposure == "proxy" {
				return &b.Services[index]
			}
		}
	}
	return nil
}

var ErrUnknownField = errors.New("blueprint contains an unsupported field")

// Parse decodes one blueprint with unknown fields rejected. A blueprint that
// uses a field this dashboard version does not understand is refused rather
// than silently rendered without it.
func Parse(raw []byte) (*Blueprint, error) {
	parsed, err := decodeDefinition(raw)
	if err != nil {
		return nil, err
	}
	if err := Validate(parsed); err != nil {
		return nil, err
	}
	return parsed, nil
}

func decodeDefinition(raw []byte) (*Blueprint, error) {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	var parsed Blueprint
	if err := decoder.Decode(&parsed); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUnknownField, err)
	}
	if decoder.Decode(&struct{}{}) != io.EOF {
		return nil, fmt.Errorf("%w: trailing data after the blueprint object", ErrUnknownField)
	}
	return &parsed, nil
}
