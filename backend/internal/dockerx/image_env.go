package dockerx

import (
	"context"
	"strings"
	"sync"
)

// imageEnvCacheSize bounds the image environments kept. An image id names its
// configuration by digest, so an entry never goes stale; the bound only stops
// a host that churns through builds from growing the map without end.
const imageEnvCacheSize = 256

// imageEnvCache holds each image's baked-in environment by image id. The
// container page polls its inspect every ten seconds, and the image under a
// container does not change while it exists, so one image inspect per image
// is all the split between "given" and "inherited" ever costs.
type imageEnvCache struct {
	mu   sync.Mutex
	envs map[string][]string
}

// ImageEnv returns the environment the image with this id carries in its
// configuration (Dockerfile ENV lines and its base images'), unredacted.
func (c *Client) ImageEnv(ctx context.Context, imageID string) ([]string, error) {
	c.imageEnv.mu.Lock()
	env, ok := c.imageEnv.envs[imageID]
	c.imageEnv.mu.Unlock()
	if ok {
		return env, nil
	}
	cli, err := c.api()
	if err != nil {
		return nil, err
	}
	insp, err := cli.ImageInspect(ctx, imageID)
	if err != nil {
		return nil, err
	}
	env = []string{}
	if insp.Config != nil {
		env = orEmpty(insp.Config.Env)
	}
	c.imageEnv.mu.Lock()
	if c.imageEnv.envs == nil || len(c.imageEnv.envs) >= imageEnvCacheSize {
		c.imageEnv.envs = map[string][]string{}
	}
	c.imageEnv.envs[imageID] = env
	c.imageEnv.mu.Unlock()
	return env, nil
}

// ImageEnvKeys names the variables of a container's environment that its
// image already set to the same value: the image's defaults (PATH, LANG,
// NODE_VERSION…) as opposed to what whoever ran the container chose. A key the
// container overrode with a different value is the container's own. It reads
// the values unredacted, so it runs before RedactEnv; what it returns is only
// names, in the order the container lists them.
func ImageEnvKeys(env, imageEnv []string) []string {
	baked := make(map[string]string, len(imageEnv))
	for _, entry := range imageEnv {
		name, value, _ := strings.Cut(entry, "=")
		baked[name] = value
	}
	keys := []string{}
	for _, entry := range env {
		name, value, _ := strings.Cut(entry, "=")
		if inherited, ok := baked[name]; ok && inherited == value {
			keys = append(keys, name)
		}
	}
	return keys
}

// WithoutSecretKeys drops the credential-shaped names from a list of keys.
// Below system.admin a credential's value is hidden on both the container and
// its image, and saying that the two are equal would still say something about
// it — that a password is the image's published default, for one — so such a
// variable is left among the container's own.
func WithoutSecretKeys(keys []string) []string {
	out := make([]string, 0, len(keys))
	for _, key := range keys {
		if !IsSecretEnvKey(key) {
			out = append(out, key)
		}
	}
	return out
}
