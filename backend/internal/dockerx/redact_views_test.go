package dockerx

import (
	"testing"

	"github.com/docker/docker/api/types/registry"
	"github.com/docker/docker/api/types/system"
)

// The daemon's report is withheld into new slices and a new registry
// configuration: what it was read from keeps every value.
func TestWithholdInfoLeavesWhatItWasGiven(t *testing.T) {
	mirror := "https://u:s3cret@mirror.example.test/"
	index := &registry.IndexInfo{Name: "docker.io", Mirrors: []string{mirror}}
	config := &registry.ServiceConfig{Mirrors: []string{mirror}, IndexConfigs: map[string]*registry.IndexInfo{"docker.io": index}}
	labels := []string{"com.example.token=s3cret", "env=prod", "plain"}
	info := system.Info{Labels: labels, HTTPSProxy: "http://u:s3cret@proxy:3128", RegistryConfig: config}

	WithholdInfo(&info)

	hidden := "https://u:" + RedactedEnvValue + "@mirror.example.test/"
	if info.Labels[0] != "com.example.token="+RedactedEnvValue || info.Labels[1] != "env=prod" || info.Labels[2] != "plain" {
		t.Errorf("labels = %q", info.Labels)
	}
	if info.HTTPSProxy != "http://u:"+RedactedEnvValue+"@proxy:3128" {
		t.Errorf("proxy = %q", info.HTTPSProxy)
	}
	if info.RegistryConfig.Mirrors[0] != hidden || info.RegistryConfig.IndexConfigs["docker.io"].Mirrors[0] != hidden {
		t.Errorf("mirrors = %q, %q", info.RegistryConfig.Mirrors, info.RegistryConfig.IndexConfigs["docker.io"].Mirrors)
	}
	if labels[0] != "com.example.token=s3cret" || config.Mirrors[0] != mirror || index.Mirrors[0] != mirror {
		t.Errorf("what was given was written to: %q %q %q", labels, config.Mirrors, index.Mirrors)
	}

	// Nothing to hide: the same slice back.
	plain := []string{"env=prod"}
	clean := system.Info{Labels: plain}
	WithholdInfo(&clean)
	if &clean.Labels[0] != &plain[0] {
		t.Errorf("clean labels were copied: %q", clean.Labels)
	}
}
