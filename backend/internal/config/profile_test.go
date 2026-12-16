package config

import "testing"

func TestValidProfile(t *testing.T) {
	for _, profile := range []string{"essentials", "full", "custom:git", "custom:deploy,databases,proxy,backups,git,github,network,remote-desktop,excalidraw,map,assistant"} {
		if !ValidProfile(profile) {
			t.Errorf("rejected %q", profile)
		}
	}
	for _, profile := range []string{"", "minimal", "custom", "custom:", "custom:git,", "custom:git,git", "custom:admin", "full:git", "custom:git\n"} {
		if ValidProfile(profile) {
			t.Errorf("accepted %q", profile)
		}
	}
}
