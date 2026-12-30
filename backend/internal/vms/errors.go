package vms

import (
	"context"
	"errors"
)

var (
	errInvalid     = errors.New("Check the virtual machine settings and try again.")
	errUnavailable = errors.New("The provider is unavailable. Check its tools and service on this server.")
	errUnsupported = errors.New("The provider does not support this operation for this machine.")
	errConflict    = errors.New("The machine or its state changed. Refresh and check it before trying again.")
	errMissing     = errors.New("This virtual machine or provider could not be found.")
	errBusy        = errors.New("Another operation is in progress. Wait for it to finish and refresh.")
	errCommand     = errors.New("The provider could not finish the operation. Check its service logs and refresh before retrying.")
	errTimeout     = errors.New("The provider did not answer in time. Check its current state before retrying.")
	errOutput      = errors.New("The provider returned too much data to read safely.")
)

// Only explanations written by a driver are safe to return. A CLI's error
// stream, or even a JSON decoder's error, can include credentials.
type explanation string

func (e explanation) Error() string { return string(e) }
func fail(message string) error     { return explanation(message) }

func publicError(err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) {
		return errTimeout
	}
	var message explanation
	if errors.As(err, &message) {
		return message
	}
	for _, known := range []error{errInvalid, errUnavailable, errUnsupported, errConflict, errMissing, errBusy, errTimeout, errOutput} {
		if errors.Is(err, known) {
			return known
		}
	}
	return errCommand
}

// ErrorCode separates a stale view from a missing tool and a bad request.
func ErrorCode(err error) string {
	switch publicError(err) {
	case errInvalid:
		return "vm_invalid"
	case errUnavailable:
		return "vm_unavailable"
	case errMissing:
		return "vm_not_found"
	case errBusy:
		return "vm_busy"
	case errUnsupported:
		return "vm_unsupported"
	case errTimeout:
		return "vm_timeout"
	case errOutput, errCommand:
		return "vm_provider_error"
	default:
		return "vm_conflict"
	}
}
