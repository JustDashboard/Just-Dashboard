package netsec

import (
	"context"
	"strings"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
)

// Which unit runs sshd, and whether it runs at all.
//
// The page used to know sshd only by its configuration, so a server whose sshd
// was stopped read exactly like one where it was healthy. The unit is
// ssh.service on Debian and Ubuntu (with sshd.service as its alias) and
// sshd.service on the RHEL family, openSUSE and Arch. On Ubuntu 22.10 and later
// ssh.socket holds the listener and starts ssh.service on the first connection,
// so an inactive service behind an active socket is a server that answers.

// SSHService is the unit that runs sshd.
type SSHService struct {
	Unit string `json:"unit"`
	// Active is systemd's ActiveState: active, inactive, failed,
	// activating, deactivating, reloading.
	Active string `json:"active"`
	// Enabled is the unit file's state: enabled, disabled, masked, static,
	// alias, indirect, generated.
	Enabled string `json:"enabled,omitempty"`
	// Running says connections are answered now: the service is active, or
	// a socket unit stands in front of it.
	Running bool `json:"running"`
}

var sshServiceUnits = []string{"ssh.service", "sshd.service"}

// sshServiceProps are what readSSHService asks about them.
const sshServiceProps = "Id,LoadState,ActiveState,UnitFileState"

func systemctlShowRead(units []string, props string) hostexec.Read {
	return hostexec.Read{Name: "systemctl", Args: append([]string{"show", "-p", props}, units...)}
}

// systemctlShow runs `systemctl show` for the units and properties given.
var systemctlShow = func(ctx context.Context, units []string, props string) (string, bool) {
	if !hostexec.AvailableOnHost("systemctl") {
		return "", false
	}
	runCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	out, _, err := systemctlShowRead(units, props).Run(runCtx)
	if err != nil && out == "" {
		return "", false
	}
	return out, true
}

// readSSHService asks systemd about both names at once and takes the first one
// that is loaded. On Debian both answer with Id=ssh.service, since one is the
// other's alias.
func readSSHService(ctx context.Context) *SSHService {
	out, ok := systemctlShow(ctx, sshServiceUnits, sshServiceProps)
	if !ok {
		return nil
	}
	svc := parseUnitShow(out)
	if svc == nil {
		return nil
	}
	sock := readSSHSocket(ctx)
	svc.Running = svc.Active == "active" || svc.Active == "reloading" || sock.Active()
	return svc
}

// parseUnitShow reads `systemctl show` for several units: blocks of
// Key=Value lines separated by a blank line, one per unit in the order asked.
func parseUnitShow(out string) *SSHService {
	for _, block := range strings.Split(strings.ReplaceAll(out, "\r\n", "\n"), "\n\n") {
		props := map[string]string{}
		for _, line := range strings.Split(block, "\n") {
			if k, v, ok := strings.Cut(strings.TrimSpace(line), "="); ok {
				props[k] = v
			}
		}
		if props["LoadState"] != "loaded" {
			continue
		}
		return &SSHService{Unit: props["Id"], Active: props["ActiveState"], Enabled: props["UnitFileState"]}
	}
	return nil
}
