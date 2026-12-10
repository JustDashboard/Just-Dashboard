package dockerx

import (
	"sort"
	"strings"

	"gopkg.in/yaml.v3"
)

// What "3 stacks" meant in two places at once.
//
// A compose stack is two different objects wearing one name. There is the
// *configuration* — a compose file on disk, which may never have been
// deployed — and there is the *deployed project*, a set of containers Docker
// labelled with a project name, which may have no file this dashboard can
// find. The stack list mixed them: it grouped labelled containers, then folded
// in every compose file it discovered, and reported `Running/Total` where
// Total counted containers. So a stack that existed only as a file read as
//
//	0/0 up
//
// and the overview, which counted only labelled containers, said "3 stacks"
// while the stacks page said 7.
//
// The vocabulary below keeps the two apart. Total counts *services declared by
// the file*; Running counts containers; Deployed says whether Docker holds
// anything for this project at all; and the state is a word rather than a
// fraction, because "0/0" is not a state.

// StackState is what a compose project is doing, in one word.
type StackState string

const (
	// StackRunning — every declared service has a running container.
	StackRunning StackState = "running"
	// StackPartial — some services are up and some are not. This is the state
	// that quietly breaks an application while its front page still answers.
	StackPartial StackState = "partial"
	// StackDegraded — everything is up, but at least one service is failing
	// its health check. Running and not working.
	StackDegraded StackState = "degraded"
	// StackStopped — the project has containers and none of them is running.
	// Somebody took it down; the containers and their configuration remain.
	StackStopped StackState = "stopped"
	// StackNotDeployed — a compose file exists and Docker holds nothing for
	// it. Never brought up, or brought down with `down`.
	StackNotDeployed StackState = "not-deployed"
	// StackUnknown — containers carry the project label but no compose file is
	// reachable, so what the project *should* consist of cannot be known.
	StackUnknown StackState = "unknown"
	// StackFinished — nothing runs, and every service is a job that ran and
	// exited 0 with nobody asking it to (SettleFinishedJobs): done, not down.
	// The stack's page says Finished of the same stack from the same events.
	StackFinished StackState = "finished"
)

// describeStack works out the state and the sentence that goes with it.
//
// Declared is the service list from the compose file, and may be empty when no
// file is reachable — which is itself the answer, not a failure.
func describeStack(st *ComposeStack) (StackState, string) {
	declared := len(st.Declared)
	// Containers, for the answers about containers: whether Docker holds
	// anything for the project, and what it holds when no file says more.
	withContainers, runningContainers, finishedContainers := 0, 0, 0
	for _, svc := range st.Services {
		if svc.Missing {
			continue
		}
		withContainers++
		if svc.State == "running" {
			runningContainers++
		}
		if svc.finished {
			finishedContainers++
		}
	}
	_, running, unhealthy, finished := countServices(st)

	switch {
	case withContainers == 0 && declared == 0:
		// No containers and no file we can read. Nothing to say, and saying
		// "0/0 up" would be saying it anyway.
		return StackUnknown, "No containers, and no compose file this dashboard can read."
	case withContainers == 0:
		return StackNotDeployed, "Not deployed · " + plural(declared, "service defined", "services defined")
	case declared == 0:
		// Containers exist and carry the label, but the file is somewhere this
		// dashboard cannot see. Report what is true and do not invent a total.
		if runningContainers == 0 && finishedContainers == withContainers {
			return StackFinished, "Finished · " + plural(withContainers, "container", "containers") + " · compose file not found"
		}
		if runningContainers == 0 {
			return StackStopped, "Stopped · " + plural(withContainers, "container", "containers") + " · compose file not found"
		}
		return StackUnknown, itoa(runningContainers) + " of " + plural(withContainers, "container running", "containers running") + " · compose file not found"
	case running == 0 && finished == declared:
		return StackFinished, "Finished · " + plural(declared, "service ran", "services ran") + " and exited"
	case running == 0:
		return StackStopped, "Stopped · " + itoa(declared) + " services defined"
	case running+finished < declared:
		// A job that ran and is done is not what is missing.
		return StackPartial, "Partially running · " + itoa(running) + "/" + itoa(declared) + " services"
	case unhealthy > 0:
		return StackDegraded, "Degraded · " + itoa(running) + "/" + itoa(declared) +
			" services running, " + itoa(unhealthy) + " failing a health check"
	case finished > 0:
		return StackRunning, "Running · " + itoa(running) + "/" + itoa(declared) + " services · " + itoa(finished) + " finished"
	default:
		return StackRunning, "Running · " + itoa(running) + "/" + itoa(declared) + " services"
	}
}

// countServices counts a stack's services rather than its containers: a
// service scaled to three is one service, so "3/2 services" stops being a
// stack whose second service is down reading as running. Where the file is
// read, only the services it declares are counted against it: a container an
// old service left running (an orphan) is not the service that is missing.
// A service runs while any of its containers does, and fails its check while
// any running one does. It is finished when none runs and every one it has
// is a job that ran and is done.
func countServices(st *ComposeStack) (services, running, unhealthy, finished int) {
	declared := map[string]bool{}
	for _, name := range st.Declared {
		declared[name] = true
	}
	type seen struct{ running, unhealthy, undone bool }
	byName := map[string]*seen{}
	for _, svc := range st.Services {
		if svc.Missing || (len(declared) > 0 && !declared[svc.Name]) {
			continue
		}
		at := byName[svc.Name]
		if at == nil {
			at = &seen{}
			byName[svc.Name] = at
		}
		if !svc.finished {
			at.undone = true
		}
		if svc.State == "running" {
			at.running = true
			if svc.Health == "unhealthy" {
				at.unhealthy = true
			}
		}
	}
	for _, at := range byName {
		services++
		switch {
		case at.running:
			running++
		case !at.undone:
			finished++
		}
		if at.unhealthy {
			unhealthy++
		}
	}
	return services, running, unhealthy, finished
}

// SettleFinishedJobs marks in each stack the containers that are jobs which
// ran and are done: exited 0, with the last start or exit events say of
// them an exit nobody asked for (SettleAskedExits' rule, the one the stack's
// page draws Finished by), and says each stack's state again. Without it a
// stack whose migration ran once read Partially running on the list while
// its page said every service was running or finished. A container the
// events do not reach is left as it was: only the log can say nobody asked.
func SettleFinishedJobs(stacks []ComposeStack, events []Event) {
	last := map[string]Event{}
	for _, ev := range SettleAskedExits(events) {
		if ev.Type != "container" || ev.ID == "" || (ev.Action != "start" && ev.Action != "die") {
			continue
		}
		if prev, ok := last[ev.ID]; !ok || ev.Time.After(prev.Time) {
			last[ev.ID] = ev
		}
	}
	for i := range stacks {
		st := &stacks[i]
		changed := false
		for j := range st.Services {
			svc := &st.Services[j]
			code, exited := exitStatusCode(svc.Status)
			ev, known := last[svc.Container]
			done := !svc.Missing && svc.State == "exited" && exited && code == 0 &&
				known && ev.Action == "die" && !ev.Requested
			if done != svc.finished {
				svc.finished, changed = done, true
			}
		}
		if changed {
			st.State, st.Summary = describeStack(st)
		}
	}
}

// RestateStack recomputes a stack's orphans, state and summary after its
// declared service list has been replaced by a better one.
//
// The list view reads the YAML directly because it polls; the detail view asks
// compose, which resolves includes and profiles and can legitimately produce a
// different set. Everything derived from that set has to be recomputed, or the
// panel shows the good service list beside the sentence built from the weaker
// one.
func RestateStack(st ComposeStack) ComposeStack {
	st.Orphans = orphanServices(&st)
	st.Deployed = st.Containers > 0
	if st.Total == 0 {
		st.Total = st.Containers
	}
	st.State, st.Summary = describeStack(&st)
	return st
}

// Active reports whether a stack is holding running containers, which is the
// number the overview means by "active stacks" and the one that used to
// disagree with the stacks page.
func (s StackState) Active() bool {
	return s == StackRunning || s == StackPartial || s == StackDegraded || s == StackUnknown
}

// declaredServicesFromFile reads the top-level service names out of a compose
// file without running compose.
//
// The list is used for the *count* on a list that polls, where a subprocess
// per stack is not affordable. It is a weaker answer than `docker compose
// config --services`: it does not resolve `include`, profiles, `extends` or
// variable substitution, and the stack detail uses the real thing for exactly
// that reason. Where the two can disagree the model says which one it has —
// see ComposeStack.DeclaredSource — rather than presenting a guess as a fact.
func declaredServicesFromFile(paths []string) []string {
	seen := map[string]bool{}
	out := []string{}
	for _, path := range paths {
		// Bounded and regular only: the path is a container's label, and this
		// runs on every list poll, where /dev/zero read without end and a pipe
		// held every list request open.
		raw, err := ReadComposeFile(path)
		if err != nil {
			continue
		}
		var doc struct {
			Services map[string]yaml.Node `yaml:"services"`
		}
		if err := yaml.Unmarshal([]byte(raw), &doc); err != nil {
			continue
		}
		for name := range doc.Services {
			if name = strings.TrimSpace(name); name != "" && !seen[name] {
				seen[name] = true
				out = append(out, name)
			}
		}
	}
	sort.Strings(out)
	return out
}
