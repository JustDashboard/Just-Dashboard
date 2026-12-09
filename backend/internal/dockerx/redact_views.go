package dockerx

import (
	"slices"
	"strings"

	"github.com/docker/docker/api/types/registry"
	"github.com/docker/docker/api/types/system"
)

// The views a reader below system.admin is sent, with every credential the
// rules in redact_command.go and IsSecretEnv find withheld. Each returns or
// fills fresh slices and maps and never writes to what it was given: the
// container listing, the live feed and the inspect snapshot share theirs
// with every other reader, an administrator's included.

// WithheldContainer is one row of the container listing below
// system.admin: its command line and its labels read for credentials.
func WithheldContainer(c Container) Container {
	c.Command = MaskCommandText(c.Command)
	c.Labels = MaskLabels(c.Labels)
	return c
}

// WithheldContainers is the listing below system.admin, as a new slice.
func WithheldContainers(list []Container) []Container {
	if list == nil {
		return nil
	}
	out := make([]Container, len(list))
	for i := range list {
		out[i] = WithheldContainer(list[i])
	}
	return out
}

// WithholdDetail withholds the credentials in a container's detail other
// than its environment, which the inspect handler redacts with the image's
// split (RedactEnv, KeysNotRedacted): the command, the entrypoint, the
// arguments, the labels, the annotations, and a start's error, which can
// quote the command. The entrypoint and the command are read as the one argv
// they run as, and the arguments with the program Docker keeps apart from
// them (Path): `ENTRYPOINT ["redis-cli"]` names the client whose `-a` the
// command's next word is the password of.
func WithholdDetail(d *ContainerDetail) {
	c := d.Container
	// The clients the whole argv names, whichever part names them.
	named := clientsIn(strings.Join(d.Entrypoint, " ") + " " + c.Command + " " + strings.Join(d.Args, " "))
	if d.cmd != nil {
		parts := MaskCommandParts(d.Entrypoint, d.cmd)
		d.Entrypoint, c.Command = parts[0], strings.Join(parts[1], " ")
	} else {
		c.Command, _ = maskCommandText(c.Command, RedactedEnvValue, named)
		d.Entrypoint = maskWordsNaming(d.Entrypoint, named)
	}
	d.Args = maskWordsNaming(d.Args, named)
	c.Labels = MaskLabels(c.Labels)
	d.Container = c
	d.Annotations = MaskLabels(d.Annotations)
	d.Error = MaskCommandText(d.Error)
}

// maskWordsNaming is MaskCommandWords with the clients named elsewhere.
func maskWordsNaming(words []string, named []clientPasswordFlag) []string {
	if words == nil {
		return nil
	}
	out, _ := maskCommandWordsNaming(words, RedactedEnvValue, named)
	return out
}

// WithholdSpec withholds the credentials in a container read back as its
// specification: each variable IsSecretEnv names, and the command, the
// entrypoint, the health check, the labels and the log options read as the
// detail's are.
func WithholdSpec(spec *ContainerSpec) {
	if spec.Env != nil {
		env := make([]EnvVar, len(spec.Env))
		for i, e := range spec.Env {
			if IsSecretEnv(e.Name, e.Value) {
				e.Value = RedactedEnvValue
			}
			env[i] = e
		}
		spec.Env = env
	}
	parts := MaskCommandParts(spec.Entrypoint, spec.Command)
	spec.Entrypoint, spec.Command = parts[0], parts[1]
	if spec.Health != nil {
		health := *spec.Health
		health.Test = MaskCommandWords(health.Test)
		spec.Health = &health
	}
	if spec.Labels != nil {
		labels := make([]LabelSpec, len(spec.Labels))
		for i, l := range spec.Labels {
			l.Value, _ = maskLabelValue(l.Name, l.Value, RedactedEnvValue)
			labels[i] = l
		}
		spec.Labels = labels
	}
	spec.Logging.Options = MaskLabels(spec.Logging.Options)
}

// MaskedField names the first place a specification holds the mask a
// reader below system.admin is shown, or "" when it holds none. A
// replacement written with it would hold the mask as its value, and the old
// container, with the real one, is gone once the replacement runs.
func MaskedField(spec *ContainerSpec) string {
	for _, e := range spec.Env {
		if HoldsMask(e.Value) {
			return e.Name
		}
	}
	for _, field := range []struct {
		name  string
		words []string
	}{{"The command", spec.Command}, {"The entrypoint", spec.Entrypoint}} {
		for _, word := range field.words {
			if HoldsMask(word) {
				return field.name
			}
		}
	}
	if spec.Health != nil {
		for _, word := range spec.Health.Test {
			if HoldsMask(word) {
				return "The health check"
			}
		}
	}
	for _, l := range spec.Labels {
		if HoldsMask(l.Value) {
			return "Label " + l.Name
		}
	}
	for name, value := range spec.Logging.Options {
		if HoldsMask(value) {
			return "Log option " + name
		}
	}
	return ""
}

// WithheldImage is one row of the image listing below system.admin.
func WithheldImage(img Image) Image {
	img.Labels = MaskLabels(img.Labels)
	return img
}

// WithholdImageDetail withholds the credentials an image carries: its
// environment by IsSecretEnv, its labels, its command and entrypoint, and the
// instructions of its history, where an `ENV DB_PASSWORD=…` or a build
// argument shows what the environment withholds.
func WithholdImageDetail(d *ImageDetail) {
	d.Env = RedactEnv(d.Env)
	d.Labels = MaskLabels(d.Labels)
	parts := MaskCommandParts(d.Entrypoint, d.Command)
	d.Entrypoint, d.Command = parts[0], parts[1]
	if d.Layers != nil {
		layers := make([]ImageLayer, len(d.Layers))
		for i, layer := range d.Layers {
			layer.CreatedBy = MaskCommandText(layer.CreatedBy)
			layers[i] = layer
		}
		d.Layers = layers
	}
}

// WithholdEvents withholds the dashboard's own labels an event carries
// (Owner), read as labels are: io.just-dashboard.* is a namespace anyone
// can label a container under. The events are the reader's copies; the maps
// in them, shared with the ring, are not written to.
func WithholdEvents(events []Event) []Event {
	for i := range events {
		events[i].Owner = MaskLabels(events[i].Owner)
	}
	return events
}

// WithholdInfo withholds what the daemon's own report carries below
// system.admin: its labels, written as `key=value` lines, read as a
// container's are, and a password in a proxy's or a registry mirror's
// address. The registry configuration is replaced, not written to.
func WithholdInfo(info *system.Info) {
	info.Labels = maskLabelLines(info.Labels)
	info.HTTPProxy = MaskCommandText(info.HTTPProxy)
	info.HTTPSProxy = MaskCommandText(info.HTTPSProxy)
	if info.RegistryConfig == nil {
		return
	}
	config := *info.RegistryConfig
	config.Mirrors = maskLines(config.Mirrors)
	if config.IndexConfigs != nil {
		config.IndexConfigs = make(map[string]*registry.IndexInfo, len(info.RegistryConfig.IndexConfigs))
		for name, index := range info.RegistryConfig.IndexConfigs {
			if index != nil {
				copied := *index
				copied.Mirrors = maskLines(index.Mirrors)
				index = &copied
			}
			config.IndexConfigs[name] = index
		}
	}
	info.RegistryConfig = &config
}

// maskLabelLines is MaskLabels for labels written as `key=value` lines, in
// their order: the same slice when nothing is hidden, a new one otherwise.
func maskLabelLines(labels []string) []string {
	var out []string
	for i, line := range labels {
		name, value, _ := strings.Cut(line, "=")
		masked, n := maskLabelValue(name, value, RedactedEnvValue)
		if n == 0 {
			continue
		}
		if out == nil {
			out = slices.Clone(labels)
		}
		out[i] = name + "=" + masked
	}
	if out == nil {
		return labels
	}
	return out
}

// maskLines reads each line as a command line, into a new slice when
// anything is hidden.
func maskLines(lines []string) []string {
	var out []string
	for i, line := range lines {
		masked := MaskCommandText(line)
		if masked == line {
			continue
		}
		if out == nil {
			out = slices.Clone(lines)
		}
		out[i] = masked
	}
	if out == nil {
		return lines
	}
	return out
}
