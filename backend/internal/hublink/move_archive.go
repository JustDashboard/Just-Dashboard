package hublink

import (
	"errors"
	"regexp"
)

// MoveArchive is the same public identity on the sender, keeper and restore.
// CommandID names backup.run. The restore command has its own ID.
type MoveArchive struct {
	CommandID string `json:"commandId"`
	Sender    string `json:"sender"`
	Keeper    string `json:"keeper"`
	Project   string `json:"project"`
	JobID     int64  `json:"jobId"`
	RunID     int64  `json:"runId"`
	ArchiveID string `json:"archiveId"`
	SHA256    string `json:"sha256"`
}

var moveULID = regexp.MustCompile(`^[0-7][0-9A-HJKMNP-TV-Z]{25}$`)
var moveSHA = regexp.MustCompile(`^[0-9a-f]{64}$`)

func (a MoveArchive) Valid() bool {
	return moveULID.MatchString(a.CommandID) && moveULID.MatchString(a.ArchiveID) &&
		serverIDPattern.MatchString(a.Sender) && serverIDPattern.MatchString(a.Keeper) && a.Sender != a.Keeper &&
		projectArgPattern.MatchString(a.Project) && a.JobID > 0 && a.JobID <= maxSafeInt &&
		a.RunID > 0 && a.RunID <= maxSafeInt && moveSHA.MatchString(a.SHA256)
}

func parseMoveArchive(v any) (MoveArchive, error) {
	var pin MoveArchive
	a, ok := v.(map[string]any)
	if !ok || exactKeys(a, "commandId", "sender", "keeper", "project", "jobId", "runId", "archiveId", "sha256") != nil {
		return pin, errors.New("expected a complete archive identity")
	}
	pin.CommandID, _ = a["commandId"].(string)
	pin.Sender, _ = a["sender"].(string)
	pin.Keeper, _ = a["keeper"].(string)
	pin.Project, _ = a["project"].(string)
	pin.ArchiveID, _ = a["archiveId"].(string)
	pin.SHA256, _ = a["sha256"].(string)
	pin.JobID, _ = intArg(a, "jobId", 1, maxSafeInt)
	pin.RunID, _ = intArg(a, "runId", 1, maxSafeInt)
	if !pin.Valid() {
		return pin, errors.New("invalid archive identity")
	}
	return pin, nil
}
