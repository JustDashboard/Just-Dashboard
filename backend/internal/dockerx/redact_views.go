package dockerx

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
// arguments, the labels and the annotations.
func WithholdDetail(d *ContainerDetail) {
	d.Container = WithheldContainer(d.Container)
	d.Args = MaskCommandWords(d.Args)
	d.Entrypoint = MaskCommandWords(d.Entrypoint)
	d.Annotations = MaskLabels(d.Annotations)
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
	spec.Command = MaskCommandWords(spec.Command)
	spec.Entrypoint = MaskCommandWords(spec.Entrypoint)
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
	d.Entrypoint = MaskCommandWords(d.Entrypoint)
	d.Command = MaskCommandWords(d.Command)
	if d.Layers != nil {
		layers := make([]ImageLayer, len(d.Layers))
		for i, layer := range d.Layers {
			layer.CreatedBy = MaskCommandText(layer.CreatedBy)
			layers[i] = layer
		}
		d.Layers = layers
	}
}
