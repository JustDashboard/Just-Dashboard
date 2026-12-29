package config

import "strings"

// ValidProfile is the vocabulary shared with the installer. A custom profile
// adds optional sections to Essentials, never commands or package names.
func ValidProfile(profile string) bool {
	if profile == "essentials" || profile == "full" {
		return true
	}
	keys, custom := strings.CutPrefix(profile, "custom:")
	if !custom || len(keys) > 256 {
		return false
	}
	seen := make(map[string]bool)
	for key := range strings.SplitSeq(keys, ",") {
		switch key {
		case "deploy", "databases", "proxy", "backups", "git", "github", "network", "vms", "remote-desktop", "excalidraw", "map", "assistant":
		default:
			return false
		}
		if seen[key] {
			return false
		}
		seen[key] = true
	}
	return true
}
