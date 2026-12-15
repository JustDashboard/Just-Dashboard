package dockerx

import (
	"context"
	"slices"
	"time"

	"github.com/docker/docker/api/types/container"
	dockerspec "github.com/moby/docker-image-spec/specs-go/v1"
)

// chosenHealth is the health check a container was given, read back for
// SpecOf, or nil when it has only the one its image defines.
//
// The Engine copies the image's HEALTHCHECK into the container's own config
// at creation, so inspect cannot tell "set on the container" from "came with
// the image". Reading every check back would pin the old image's check onto
// a replacement built from a newer tag; reading none back, as SpecOf did
// until 0.9.22, quietly dropped a check somebody set with --health-cmd the
// first time the container was edited and replaced. So the image is asked: a
// check that matches it is left to the image, anything else is carried. When
// the image cannot be read (removed, or the daemon refuses) the check is
// carried, since keeping a check is the safer of the two mistakes.
func (c *Client) chosenHealth(ctx context.Context, imageID string, check *container.HealthConfig) *HealthSpec {
	if check == nil || len(check.Test) == 0 {
		return nil
	}
	if imageID != "" {
		if cli, err := c.api(ctx); err == nil {
			if img, err := cli.ImageInspect(ctx, imageID); err == nil && img.Config != nil &&
				sameHealth(img.Config.Healthcheck, check) {
				return nil
			}
		}
	}
	return healthSpecOf(check)
}

func sameHealth(image *dockerspec.HealthcheckConfig, check *container.HealthConfig) bool {
	if image == nil {
		return false
	}
	return slices.Equal(image.Test, check.Test) && image.Interval == check.Interval &&
		image.Timeout == check.Timeout && image.StartPeriod == check.StartPeriod &&
		image.StartInterval == check.StartInterval && image.Retries == check.Retries
}

// healthSpecOf is HealthSpec.toEngine backwards: CMD-SHELL's one string is
// the spec's one-element test, CMD keeps its marker, NONE is Disable.
func healthSpecOf(check *container.HealthConfig) *HealthSpec {
	if check.Test[0] == "NONE" {
		return &HealthSpec{Disable: true}
	}
	test := slices.Clone(check.Test)
	if test[0] == "CMD-SHELL" && len(test) == 2 {
		test = test[1:]
	}
	return &HealthSpec{
		Test:             test,
		IntervalSec:      wholeSeconds(check.Interval),
		TimeoutSec:       wholeSeconds(check.Timeout),
		StartPeriodSec:   wholeSeconds(check.StartPeriod),
		StartIntervalSec: wholeSeconds(check.StartInterval),
		Retries:          check.Retries,
	}
}

// wholeSeconds rounds up, so a sub-second setting stays a setting rather
// than becoming zero, which the Engine reads as its own 30-second default.
func wholeSeconds(d time.Duration) int {
	if d <= 0 {
		return 0
	}
	return int((d + time.Second - 1) / time.Second)
}

// chosenSwapMB is the swap limit somebody set, or zero for the Engine's
// default. With a memory limit and no swap the daemon stores swap as twice
// the memory; carrying that figure would hold a replacement whose memory was
// edited to the old swap, so only a figure the default did not produce is
// read back. Unlimited swap beside a memory limit (--memory-swap -1) reads as
// NoLimit, so a replacement keeps it rather than getting the default's twice
// the memory; swap without a memory limit (none, or one lifted in place) is
// no limit the Engine would take at creation.
func chosenSwapMB(memory, swap int64) int64 {
	switch {
	case memory <= 0:
		return 0
	case swap == -1:
		return NoLimit
	case swap <= 0 || swap == 2*memory:
		return 0
	}
	return swap / (1024 * 1024)
}
