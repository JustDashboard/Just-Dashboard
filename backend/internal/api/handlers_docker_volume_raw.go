package api

import (
	"net/http"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
)

// handleVolumeRaw is a volume's escape hatch, as handleContainerRaw is a
// container's: the Engine's inspect document, unmodified for an
// administrator and masked below one as the typed read masks it.
func (s *Server) handleVolumeRaw(w http.ResponseWriter, r *http.Request) error {
	doc, err := s.modules.docker.VolumeInspectRaw(r.Context(), httpx.URLParam(r, "name"))
	if err != nil {
		return s.dockerErr(err)
	}
	if !httpx.MustPrincipal(r).Can(auth.CapSystemAdmin) {
		redactRawVolume(doc)
	}
	httpx.JSON(w, http.StatusOK, doc)
	return nil
}

// redactRawVolume withholds the credentials inside a decoded volume inspect
// document, so the raw read is no way around the typed one
// (handleVolumeInspect). The driver options are read as labels
// (dockerx.MaskLabels): an option named for a credential (`sftp-pass`,
// `password`) is withheld whole, and any other is read as a line, which
// finds the `password=`, `pass=`, `credentials=` and `secret=` parts of a
// CIFS or Ceph share's `o` and a URL's password in a `device`. A cluster
// volume's contexts are maps a CSI plugin fills in, read the same way, and
// so is Status, what a volume driver says of the volume in any shape it
// likes, which the typed read never sends.
func redactRawVolume(doc map[string]any) {
	rawLabels(doc, "Options")
	rawLabels(doc, "Labels")
	if status, ok := doc["Status"]; ok {
		doc["Status"] = rawDriverStatus("", status)
	}
	cluster, ok := doc["ClusterVolume"].(map[string]any)
	if !ok {
		return
	}
	if info, ok := cluster["Info"].(map[string]any); ok {
		rawLabels(info, "VolumeContext")
	}
	published, _ := cluster["PublishStatus"].([]any)
	for _, entry := range published {
		if status, ok := entry.(map[string]any); ok {
			rawLabels(status, "PublishContext")
		}
	}
}

// rawDriverStatus reads a driver's status as labels at every depth: each
// string under a key by that key's name, and each string in a list as a
// line, so a credential nested in an object a plugin chose is withheld as
// one at the top is. A key named for a credential is withheld whole, as a
// label so named is, whatever it holds: a number (a PIN), a list, or an
// object whose own keys say nothing (`"token": {"value": …}`).
func rawDriverStatus(name string, value any) any {
	if name != "" && dockerx.IsSecretLabel(name) && holdsSomething(value) {
		return dockerx.RedactedEnvValue
	}
	switch v := value.(type) {
	case string:
		if name == "" {
			return dockerx.MaskCommandText(v)
		}
		return dockerx.MaskLabels(map[string]string{name: v})[name]
	case map[string]any:
		for key, item := range v {
			v[key] = rawDriverStatus(key, item)
		}
	case []any:
		for i, item := range v {
			v[i] = rawDriverStatus("", item)
		}
	}
	return value
}

// holdsSomething is a status value other than a string that could carry a
// credential: a number, or a list or object with something in it. A string
// is read as a label's value is, which keeps an empty one and the mask.
func holdsSomething(value any) bool {
	switch v := value.(type) {
	case nil, bool, string:
		return false
	case map[string]any:
		return len(v) > 0
	case []any:
		return len(v) > 0
	}
	return true
}
