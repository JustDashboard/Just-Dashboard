package vms

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strings"
)

type ociShape struct {
	Shape         string
	IsFlexible    bool
	OcpuOptions   struct{ Min, Max float64 }
	MemoryOptions struct{ MinInGBs, MaxInGBs, MinPerOcpuInGBs, MaxPerOcpuInGBs float64 }
}

// The dashboard counts vCPUs. A1 provides one per OCPU, even though A2,
// A4 and x86 provide two. Only these general-purpose and optimized shapes
// use the sizing rules below. Dense I/O and GPU have other constraints.
// https://docs.oracle.com/en-us/iaas/Content/Compute/References/computeshapes.htm
func ociThreads(name string) int {
	switch name {
	case "VM.Standard.A1.Flex":
		return 1
	case "VM.Standard.A2.Flex", "VM.Standard.A4.Flex",
		"VM.Standard.E3.Flex", "VM.Standard.E4.Flex", "VM.Standard.E5.Flex", "VM.Standard.E6.Flex",
		"VM.Standard3.Flex", "VM.Optimized3.Flex":
		return 2
	}
	return 0
}

func (shape ociShape) fits(ocpus, gb int) bool {
	c, m := float64(ocpus), float64(gb)
	co, mem := shape.OcpuOptions, shape.MemoryOptions
	return shape.IsFlexible && ociThreads(shape.Shape) > 0 && c >= 1 && c >= co.Min && c <= co.Max &&
		m >= c && m >= mem.MinInGBs && m <= mem.MaxInGBs && m >= c*mem.MinPerOcpuInGBs && m <= c*mem.MaxPerOcpuInGBs
}

type ociPlan struct {
	shape     string
	ocpus, gb int
}

func (plan ociPlan) option() CloudOption {
	if plan.ocpus == 0 {
		return CloudOption{Value: plan.shape, Label: plan.shape + " · x86 · 1 GB"}
	}
	arch := "x86"
	if strings.HasPrefix(plan.shape, "VM.Standard.A") {
		arch = "Arm"
	}
	return CloudOption{
		Value: fmt.Sprintf("%s-%d-%d", plan.shape, plan.ocpus, plan.gb),
		Label: fmt.Sprintf("%s · %s · %d OCPU · %d GB", plan.shape, arch, plan.ocpus, plan.gb),
	}
}

func (api ociAPI) plans(ctx context.Context, ad, image string) ([]ociPlan, error) {
	params := url.Values{}
	if ad != "" {
		params.Set("availabilityDomain", ad)
		params.Set("imageId", image)
	}
	shapes, err := ociPages[ociShape](ctx, api, "/shapes", params)
	if err != nil {
		return nil, err
	}
	var plans []ociPlan
	seen := map[string]bool{}
	for _, shape := range shapes {
		if ociThreads(shape.Shape) == 0 && shape.Shape != "VM.Standard.E2.1.Micro" {
			continue
		}
		if seen[shape.Shape] {
			return nil, errConflict
		}
		seen[shape.Shape] = true
		if shape.Shape == "VM.Standard.E2.1.Micro" && !shape.IsFlexible {
			plans = append(plans, ociPlan{shape: shape.Shape})
		}
		for _, size := range [][2]int{{1, 6}, {2, 12}, {4, 24}} {
			if shape.fits(size[0], size[1]) {
				plans = append(plans, ociPlan{shape.Shape, size[0], size[1]})
			}
		}
	}
	slices.SortStableFunc(plans, func(a, b ociPlan) int { return strings.Compare(a.shape, b.shape) })
	return plans, nil
}

func (ociDriver) change(ctx context.Context, c cloudClient, m Machine, change Change) error {
	if err := validateChange(m, change); err != nil {
		return err
	}
	api, err := ociOpen(c)
	if err != nil {
		return err
	}
	// Optional network and image reads may have taken time. Recheck the
	// instance itself, then bind the mutation to this exact OCI version.
	vm, tag, err := api.read(ctx, m.ID)
	if err != nil {
		return err
	}
	current := api.machine(vm)
	if tag == "" || current.State != m.State || validateChange(current, change) != nil {
		return errConflict
	}
	path := "/instances/" + vm.ID
	var result ociInstance
	switch change.Action {
	case "start", "force-stop":
		action := "START"
		if change.Action == "force-stop" {
			action = "STOP"
		}
		_, err = api.request(ctx, http.MethodPost, path, url.Values{"action": {action}}, nil, tag, &result)
	case "resize":
		if m.CPUs != current.CPUs || m.MemoryMiB != current.MemoryMiB || m.Project != current.Project {
			return errConflict
		}
		config, checkErr := api.resizeConfig(ctx, vm, change)
		if checkErr != nil {
			return checkErr
		}
		_, err = api.request(ctx, http.MethodPut, path, nil, map[string]any{"shapeConfig": config}, tag, &result)
	case "delete":
		if current.Project != m.Project {
			return errConflict
		}
		params := url.Values{"preserveBootVolume": {"true"}, "preserveDataVolumesCreatedAtLaunch": {"true"}}
		_, err = api.request(ctx, http.MethodDelete, path, params, nil, tag, nil)
		return err
	default:
		return errUnsupported
	}
	if err != nil {
		return err
	}
	if result.ID != vm.ID || !api.inScope(result) {
		return fail("OCI did not confirm the change for this instance. Refresh before retrying.")
	}
	return nil
}

func (api ociAPI) resizeConfig(ctx context.Context, vm ociInstance, change Change) (map[string]int, error) {
	// Never round a requested size up.
	ratio := ociThreads(vm.Shape)
	if ratio == 0 || change.CPUs%ratio != 0 || change.MemoryMiB%1024 != 0 {
		return nil, fail("Choose whole OCPUs and whole GB of memory for this OCI shape.")
	}
	ocpus, gb := change.CPUs/ratio, change.MemoryMiB/1024
	if float64(ocpus) == vm.ShapeConfig.OCPUs && float64(gb) == vm.ShapeConfig.MemoryInGBs {
		return nil, errInvalid
	}
	shapes, err := ociPages[ociShape](ctx, api, "/shapes", url.Values{
		"availabilityDomain": {vm.AvailabilityDomain}, "imageId": {vm.ImageID}, "shape": {vm.Shape},
	})
	if err != nil {
		return nil, err
	}
	if len(shapes) != 1 || shapes[0].Shape != vm.Shape || !shapes[0].fits(ocpus, gb) {
		return nil, fail("Choose a size supported by this image and its current OCI shape.")
	}
	return map[string]int{"ocpus": ocpus, "memoryInGBs": gb}, nil
}
