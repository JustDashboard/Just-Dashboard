package netsec

import "fmt"

// Where CrowdSec and Suricata come from differs by distribution, and a
// button that ends in "Unable to locate package" is worse than a sentence.
// The page asks the package manager whether it has the package (GET
// /packages/{name}) and offers Install where it does; where it does not, this
// says what the distribution needs first. What each one carries was checked
// in the distributions' own images (December 2026):
//
//	                      crowdsec            suricata
//	Debian 12             1.4.6               bookworm-backports only
//	Debian 13             1.4.6               7.0.10
//	Ubuntu 22.04          none                6.0.4 (universe)
//	Ubuntu 24.04          1.4.6 (universe)    7.0.3 (universe)
//	Ubuntu 26.04          1.4.6 (universe)    8.0.3 (universe)
//	Rocky/Alma/RHEL 9     none                7.0.x (EPEL)
//	Fedora                none                8.0.x
//	openSUSE Tumbleweed   none                8.0.x
//	openSUSE Leap 15.6    none                none
//	Arch                  none (AUR)          none (AUR)
//
// CrowdSec's own repository (packagecloud) carries current releases for the
// Debian and RHEL families; the 1.4.6 in Debian and Ubuntu predates the
// console, the AppSec component and two years of parser fixes.

// InstallHint is how a missing engine gets onto this distribution.
type InstallHint struct {
	// Distro is the distribution's own name for itself (PRETTY_NAME).
	Distro  string `json:"distro,omitempty"`
	Package string `json:"package"`
	// InRepos is the distribution's own repositories carrying the package;
	// the page still asks the package manager, which knows about repositories
	// added since.
	InRepos bool `json:"inRepos"`
	// Words say what to do where the package manager does not have it, and
	// Commands are what to run as root first, in order.
	Words    string   `json:"words"`
	Commands []string `json:"commands,omitempty"`
}

const crowdsecRepo = "curl -s https://install.crowdsec.net | sh"

func crowdsecInstallHint(r osRelease) InstallHint {
	h := InstallHint{Distro: r.pretty, Package: "crowdsec"}
	switch {
	case r.id == "ubuntu" && r.major() >= 24, r.id == "debian" && r.major() >= 12:
		h.InRepos = true
		h.Words = "The distribution's crowdsec is 1.4.6. CrowdSec's own repository has the current release; add it first to install that instead."
		h.Commands = []string{crowdsecRepo}
	case r.is("debian", "ubuntu"), r.is("rhel", "fedora", "centos"), r.id == "amzn":
		h.Words = "This distribution does not package CrowdSec. Add CrowdSec's own repository, then install crowdsec."
		h.Commands = []string{crowdsecRepo}
	default:
		h.Words = "CrowdSec publishes packages for the Debian and Red Hat families only. Here it runs from its container image or a release build."
	}
	return h
}

func suricataInstallHint(r osRelease) InstallHint {
	h := InstallHint{Distro: r.pretty, Package: "suricata"}
	switch {
	case r.id == "debian" && r.major() == 12:
		h.Words = "Debian 12 has Suricata only in bookworm-backports. Enable it, then install suricata from it."
		h.Commands = []string{
			"echo 'deb http://deb.debian.org/debian bookworm-backports main' > /etc/apt/sources.list.d/backports.list",
			"apt-get update",
			"apt-get install -t bookworm-backports suricata",
		}
	case r.id == "debian" || r.id == "ubuntu":
		h.InRepos = true
		h.Words = "suricata is in the distribution's repositories."
		if r.id == "ubuntu" {
			h.Words = "suricata is in Ubuntu's universe repository; enable universe if the package manager does not find it."
			h.Commands = []string{"add-apt-repository universe", "apt-get update"}
		}
	case r.id == "fedora":
		h.InRepos = true
		h.Words = "suricata is in Fedora's repositories."
	case r.is("rhel", "centos"):
		h.Words = "Suricata comes from EPEL on this distribution. Enable EPEL, then install suricata."
		h.Commands = []string{"dnf install epel-release"}
		// Rocky, Alma and CentOS carry epel-release; Red Hat's own
		// repositories do not, and EPEL's release package is fetched.
		if r.id == "rhel" && r.major() > 0 {
			h.Commands = []string{fmt.Sprintf("dnf install https://dl.fedoraproject.org/pub/epel/epel-release-latest-%d.noarch.rpm", r.major())}
		}
	case r.id == "opensuse-tumbleweed":
		h.InRepos = true
		h.Words = "suricata is in openSUSE Tumbleweed's repositories."
	case r.is("suse", "opensuse"):
		h.Words = "openSUSE Leap does not package Suricata in its main repositories; the security:Suricata project on the openSUSE Build Service does."
	case r.is("arch"):
		h.Words = "Arch packages Suricata only in the AUR, which the dashboard does not build from."
	default:
		h.Words = "This distribution was not checked for a Suricata package."
	}
	return h
}

// CrowdSecInstallHint and SuricataInstallHint read this host's distribution.
func CrowdSecInstallHint() InstallHint { return crowdsecInstallHint(readOSRelease()) }
func SuricataInstallHint() InstallHint { return suricataInstallHint(readOSRelease()) }
