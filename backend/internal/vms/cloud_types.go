package vms

import (
	"context"
	"net/http"
)

// CloudCredentials are only available to the provider adapter for the
// signed-in administrator's connection. They must never enter a response.
type CloudCredentials map[string]string

type CloudField struct {
	Key         string        `json:"key"`
	Label       string        `json:"label"`
	Help        string        `json:"help,omitempty"`
	Placeholder string        `json:"placeholder,omitempty"`
	Secret      bool          `json:"secret,omitempty"`
	Multiline   bool          `json:"multiline,omitempty"`
	Optional    bool          `json:"optional,omitempty"`
	Options     []CloudOption `json:"options,omitempty"`
}

type CloudOption struct {
	Value string `json:"value"`
	Label string `json:"label"`
}

type cloudDriver interface {
	info() Provider
	validate(CloudCredentials) error
	list(context.Context, cloudClient) ([]Machine, error)
	detail(context.Context, cloudClient, Machine) (Machine, error)
	change(context.Context, cloudClient, Machine, Change) error
	choices(context.Context, cloudClient) ([]CloudField, error)
	create(context.Context, cloudClient, CreateRequest) error
}

type cloudClient struct {
	provider    string
	credentials CloudCredentials
	client      *http.Client
	current     func(context.Context) bool
}
