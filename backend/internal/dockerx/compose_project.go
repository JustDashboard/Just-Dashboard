package dockerx

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"gopkg.in/yaml.v3"
)

// ComposeProject is how compose is run for one stack: the project name, the
// directory, the files and the env files, as whoever made the stack's
// containers ran it.
//
// A stack started with `docker compose -p shop -f compose.prod.yaml
// --env-file prod.env up` and then redeployed from the dashboard as plain
// `docker compose up` in its folder reads another file, fills its variables
// from another env, and with a folder named other than the project starts a
// second copy of every container under a new project. Compose writes what it
// was given onto every container it makes, so the dashboard runs it the same
// way again.
type ComposeProject struct {
	// Name is passed as --project-name. Empty leaves the name to compose,
	// which is how a stack found only on disk, with no name of its own, is
	// named by the folder the same way discovery names it.
	Name string
	Dir  string
	// Files are passed as -f, in order. Empty means compose's default files
	// in Dir (defaultComposeFiles).
	Files []string
	// EnvFiles are passed as --env-file, in order. Empty means compose reads
	// Dir/.env, which is what it did when none were given.
	EnvFiles []string
	// A disk-only action has no container label to settle its name. Verify
	// the files still identify the same project before each step.
	checkDiskName bool
}

// maxComposeProjectFiles bounds how many files a label may name: compose
// itself takes any number, but no stack is written in sixteen files, and a
// label is written by whoever made the container.
const maxComposeProjectFiles = 16

// ErrComposeProject is a stack whose recorded invocation does not check out:
// a name compose would refuse, a file that is gone or is no file. The label
// that names it was written by whoever made the container, so the dashboard
// refuses rather than runs it.
var ErrComposeProject = errors.New("this stack cannot be run as it was")

// An interpolation expression or its value must never appear in a refusal
// that a linked command can carry off this machine.
var errAmbiguousProject = fmt.Errorf("%w: the project name is uncertain. Check .env and the compose files and use a literal project name", ErrComposeProject)

// composeOwnEnvironment are the variables through which compose reads a
// project's name, files and profiles from its environment. They are the
// dashboard process's own and never a stack's: one COMPOSE_FILE in the
// dashboard's environment would otherwise run every stack from that file.
var composeOwnEnvironment = []string{
	"COMPOSE_FILE", "COMPOSE_PROJECT_NAME", "COMPOSE_PROFILES", "COMPOSE_ENV_FILES",
	"COMPOSE_PATH_SEPARATOR",
}

// StackProject is how the stack was run: the project, files and env files its
// containers' labels record, or, for a stack found only on disk, its folder
// with the name discovery gave it from the file or the folder's .env.
func StackProject(st *ComposeStack) ComposeProject {
	if st == nil {
		return ComposeProject{}
	}
	project := ComposeProject{Dir: st.WorkingDir, Name: st.declaredName}
	if st.Containers > 0 {
		// The containers carry the name compose gave the project, which is
		// the name the page and every label use; passing it is what keeps a
		// folder named otherwise from becoming a second project.
		project.Name = st.Name
	}
	if st.recordedFiles {
		project.Files = slices.Clone(st.ConfigFiles)
	}
	project.EnvFiles = slices.Clone(st.envFiles)
	return project
}

// StackActionProject pins the name guarded by the API, even when discovery
// derived it from the directory. A display name alone is not proof that
// Compose would choose that project without --project-name.
func StackActionProject(st *ComposeStack) ComposeProject {
	p := StackProject(st)
	if st != nil && st.Containers == 0 {
		p.Name, p.checkDiskName = st.Name, true
	}
	return p
}

// composeBase is the compose argv before the action, checked: the project
// name compose would accept, Dir an existing absolute folder, and every file
// and env file there, a regular file, and readable as ReadComposeFile reads
// one. A missing Dir is os.ErrNotExist; anything else that does not check out
// is ErrComposeProject.
func (p ComposeProject) composeBase() ([]string, error) {
	if p.Dir == "" || !filepath.IsAbs(p.Dir) {
		return nil, fmt.Errorf("%w: the folder %q is not an absolute path", ErrComposeProject, p.Dir)
	}
	dir := filepath.Clean(p.Dir)
	if !dirExists(dir) {
		return nil, os.ErrNotExist
	}
	if p.Name != "" && !validComposeProjectName(p.Name) {
		return nil, fmt.Errorf("%w: %q is not a compose project name", ErrComposeProject, p.Name)
	}
	if len(p.Files) > maxComposeProjectFiles || len(p.EnvFiles) > maxComposeProjectFiles {
		return nil, fmt.Errorf("%w: it names more files than a stack is read from", ErrComposeProject)
	}
	files := p.Files
	if len(files) == 0 {
		var err error
		if files, err = defaultComposeFiles(dir); err != nil {
			return nil, err
		}
	}
	base := []string{"compose"}
	if p.Name != "" {
		base = append(base, "--project-name", p.Name)
	}
	base = append(base, "--project-directory", dir)
	for _, file := range files {
		path, err := checkedComposeInput(dir, file, "compose file")
		if err != nil {
			return nil, err
		}
		base = append(base, "-f", path)
	}
	if p.checkDiskName {
		name, _, err := diskProjectName(dir, files)
		if err != nil {
			return nil, err
		}
		if name != p.Name {
			return nil, fmt.Errorf("%w: the project name changed on disk. Refresh the stack before trying again", ErrComposeProject)
		}
	}
	for _, file := range p.EnvFiles {
		path, err := checkedComposeInput(dir, file, "env file")
		if err != nil {
			return nil, err
		}
		base = append(base, "--env-file", path)
	}
	return base, nil
}

// Check says whether the project can be run as it is recorded, without
// running anything: a caller that writes down the state a deploy replaces
// asks first, so a refused run leaves no record of a deploy.
func (p ComposeProject) Check() error {
	_, err := p.composeBase()
	return err
}

// checkedComposeInput is one file compose is told to read: joined with dir
// when relative, as compose joins it, and refused unless it is a regular file
// read the way ReadComposeFile reads one. A FIFO there held the command open
// for good, and a device read without end.
func checkedComposeInput(dir, file, kind string) (string, error) {
	file = strings.TrimSpace(file)
	if file == "" {
		return "", fmt.Errorf("%w: an empty %s", ErrComposeProject, kind)
	}
	if !filepath.IsAbs(file) {
		file = filepath.Join(dir, file)
	}
	file = filepath.Clean(file)
	if _, err := ReadComposeFile(file); err != nil {
		switch {
		case errors.Is(err, os.ErrNotExist):
			return "", fmt.Errorf("%w: the %s %s is not on disk", ErrComposeProject, kind, file)
		case errors.Is(err, ErrComposeNotRegular):
			return "", fmt.Errorf("%w: the %s %s is not a regular file", ErrComposeProject, kind, file)
		case errors.Is(err, ErrComposeTooLarge):
			return "", fmt.Errorf("%w: the %s %s is larger than a compose file is read", ErrComposeProject, kind, file)
		default:
			return "", fmt.Errorf("%w: the %s %s cannot be read", ErrComposeProject, kind, file)
		}
	}
	return file, nil
}

// defaultComposeFiles are the files compose reads in dir when it is given
// none: COMPOSE_FILE from the folder's .env, else the first of its default
// names and the override beside it. Named explicitly so the dashboard's port
// override can be added after them without replacing them.
func defaultComposeFiles(dir string) ([]string, error) {
	if env, err := ReadComposeFile(filepath.Join(dir, ".env")); err == nil {
		if configured := dotenvValue(env, "COMPOSE_FILE"); configured != "" {
			separator := dotenvValue(env, "COMPOSE_PATH_SEPARATOR")
			if separator == "" {
				separator = string(os.PathListSeparator)
			}
			files := []string{}
			for _, file := range strings.Split(configured, separator) {
				if file = strings.TrimSpace(file); file != "" {
					files = append(files, file)
				}
			}
			if len(files) > 0 {
				return files, nil
			}
		}
	}
	files := []string{}
	for _, name := range []string{"compose.yaml", "compose.yml", "docker-compose.yml", "docker-compose.yaml"} {
		if _, err := os.Stat(filepath.Join(dir, name)); err == nil {
			files = append(files, filepath.Join(dir, name))
			break
		}
	}
	if len(files) == 0 {
		return nil, errors.New("no Compose configuration found")
	}
	prefix := "compose.override"
	if strings.HasPrefix(filepath.Base(files[0]), "docker-compose") {
		prefix = "docker-compose.override"
	}
	for _, suffix := range []string{".yml", ".yaml"} {
		if _, err := os.Stat(filepath.Join(dir, prefix+suffix)); err == nil {
			files = append(files, filepath.Join(dir, prefix+suffix))
			break
		}
	}
	return files, nil
}

// composeEnvironment is the dashboard's environment for a compose command,
// without the variables compose would read a project's name, files or
// profiles from, and with extra appended.
func composeEnvironment(extra ...string) []string {
	out := []string{}
	for _, entry := range os.Environ() {
		key, _, _ := strings.Cut(entry, "=")
		if !slices.Contains(composeOwnEnvironment, key) {
			out = append(out, entry)
		}
	}
	return append(out, extra...)
}

// dotenvValue is the last value .env text gives key, unquoted, or "".
func dotenvValue(env, key string) string {
	value := ""
	for line := range strings.SplitSeq(strings.TrimPrefix(env, "\ufeff"), "\n") {
		// Compose also accepts KEY: value and whitespace after export.
		// Missing an assignment here could make a name look absent.
		at := strings.IndexAny(line, "=:")
		if at < 0 {
			continue
		}
		k := strings.TrimSpace(line[:at])
		if strings.HasPrefix(k, "export ") || strings.HasPrefix(k, "export\t") {
			k = strings.TrimSpace(k[len("export"):])
		}
		if k != key {
			continue
		}
		value = strings.TrimSpace(line[at+1:])
		// Compose permits a comment after a quoted value or after
		// whitespace in a bare value. Keep hashes inside the value.
		if len(value) > 0 && (value[0] == '"' || value[0] == '\'') {
			for i := 1; i < len(value); i++ {
				if value[i] == '\\' {
					i++
					continue
				}
				if value[i] != value[0] {
					continue
				}
				if tail := strings.TrimSpace(value[i+1:]); tail == "" || strings.HasPrefix(tail, "#") {
					value = value[1:i]
				}
				break
			}
		} else {
			for i := 1; i < len(value); i++ {
				if value[i] == '#' && (value[i-1] == ' ' || value[i-1] == '\t') {
					value = strings.TrimSpace(value[:i])
					break
				}
			}
		}
	}
	return value
}

// diskProjectName is the name compose gives the project in dir when it is
// run there with no name: COMPOSE_PROJECT_NAME from the folder's .env, else a
// top-level name: in its files (the last that sets one), else the folder's
// name normalised as compose normalises it. An error leaves a display name
// for discovery, but refuses actions that could target a different project.
//
// Discovery names a stack found on disk by this, so a folder /srv/shop-prod
// whose file says name: shop is the running project shop and not a second
// stack beside it that deploys into it.
func diskProjectName(dir string, files []string) (name string, declared bool, problem error) {
	if env, err := ReadComposeFile(filepath.Join(dir, ".env")); err == nil {
		if value := dotenvValue(env, "COMPOSE_PROJECT_NAME"); validComposeProjectName(value) {
			return value, true, nil
		} else if value != "" {
			problem = errAmbiguousProject
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		problem = errAmbiguousProject
	}
	for i := len(files) - 1; i >= 0; i-- {
		file := files[i]
		if !filepath.IsAbs(file) {
			file = filepath.Join(dir, file)
		}
		raw, err := ReadComposeFile(file)
		if err != nil {
			problem = errAmbiguousProject
			continue
		}
		var doc struct {
			Name string `yaml:"name"`
		}
		decoder := yaml.NewDecoder(strings.NewReader(raw))
		if err := decoder.Decode(&doc); err != nil && err != io.EOF {
			problem = errAmbiguousProject
			continue
		}
		if decoder.Decode(&struct{}{}) != io.EOF {
			problem = errAmbiguousProject
		}
		if doc.Name == "" {
			continue
		}
		if validComposeProjectName(doc.Name) {
			return doc.Name, true, problem
		}
		problem = errAmbiguousProject
		break
	}
	base := filepath.Base(dir)
	if normalised := normaliseProjectName(base); normalised != "" {
		return normalised, false, problem
	}
	return base, false, problem
}

// ValidComposeService is a service name compose accepts (the spec's
// [a-zA-Z0-9._-]+), less one that starts with a dash, which is what keeps one
// from reaching compose's argv as a flag: the name arrives in a query string,
// and `?service=--volumes` after `down` or `-t0` after `stop` would be read as
// an option rather than a service. A leading dot or underscore is a name
// compose runs (`_migrate`), so it is one the verbs run too. `.` and `..`,
// which compose also takes, are not: the name becomes a log source's id and
// an export's file name, where they are path segments. Such a service is
// still run with its whole stack.
func ValidComposeService(name string) bool {
	if name == "" || len(name) > 128 || name[0] == '-' || name == "." || name == ".." {
		return false
	}
	for _, r := range name {
		switch {
		case (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9'):
		case r == '_' || r == '.' || r == '-':
		default:
			return false
		}
	}
	return true
}

// normaliseProjectName is compose's own normalisation of a folder name into a
// project name: lower case, only letters, digits, dashes and underscores, no
// leading dash or underscore.
func normaliseProjectName(name string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(name) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '-' || r == '_' {
			b.WriteRune(r)
		}
	}
	return strings.TrimLeft(b.String(), "-_")
}
