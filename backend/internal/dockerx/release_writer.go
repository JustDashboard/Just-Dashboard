package dockerx

import (
	"context"
	"strconv"
)

// HealthyReleaseWriter gets a new engine observation even when a calling
// heartbeat already has a read snapshot. Never accept a replacement by name.
func (c *Client) HealthyReleaseWriter(ctx context.Context, id string, environment, release int64) bool {
	if len(id) != 64 || environment <= 0 || release <= 0 {
		return false
	}
	cli, err := c.api(ctx)
	if err != nil {
		return false
	}
	d, err := cli.ContainerInspect(ctx, id)
	if err != nil || d.ContainerJSONBase == nil || d.ID != id || d.State == nil || d.Config == nil {
		return false
	}
	st, labels := d.State, d.Config.Labels
	return st.Status == "running" && st.Running && !st.Paused && !st.Restarting && !st.Dead &&
		st.Health != nil && st.Health.Status == "healthy" &&
		labels["io.just-dashboard.managed"] == "true" &&
		labels["io.just-dashboard.environment-id"] == strconv.FormatInt(environment, 10) &&
		labels["io.just-dashboard.release-id"] == strconv.FormatInt(release, 10)
}
