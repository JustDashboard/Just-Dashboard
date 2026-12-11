package dockerx

import (
	"context"
	"encoding/json"
)

// VolumeInspectRaw is the Engine's own `docker volume inspect` document,
// unmodified, as InspectRaw is a container's: the volume page's Inspect view
// is the check on what its other views say.
func (c *Client) VolumeInspectRaw(ctx context.Context, name string) (map[string]any, error) {
	cli, err := c.api(ctx)
	if err != nil {
		return nil, err
	}
	_, raw, err := cli.VolumeInspectWithRaw(ctx, name)
	if err != nil {
		return nil, err
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		return nil, err
	}
	return doc, nil
}
