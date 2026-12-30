package vms

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"regexp"
	"strings"
)

const (
	azureARM            = "https://management.azure.com"
	azureComputeVersion = "2026-04-01"
	azureNetworkVersion = "2026-03-01"
	azureVMs            = "Microsoft.Compute/virtualMachines"
	azureNICs           = "Microsoft.Network/networkInterfaces"
	azureIPs            = "Microsoft.Network/publicIPAddresses"
	azureKeys           = "Microsoft.Compute/sshPublicKeys"
	azureImages         = "Microsoft.Compute/images"
	azureCollections    = "Microsoft.Compute/restorePointCollections"
)

type azureDriver struct{}

func (azureDriver) info() Provider {
	return Provider{
		ID: "azure", Name: "Microsoft Azure Virtual Machines", Cloud: true, Tool: "API", Create: "cloud",
		Scope:    "One resource group in Azure public cloud",
		SetupURL: "https://learn.microsoft.com/en-us/entra/identity-platform/howto-create-service-principal-portal",
		Fields: []CloudField{
			{Key: "subscription", Label: "Subscription ID"},
			{Key: "resourceGroup", Label: "Resource group", Help: "Grant the service principal access only to this group and the operations you need."},
			{Key: "tenant", Label: "Directory (tenant) ID"},
			{Key: "clientId", Label: "Application (client) ID"},
			{Key: "clientSecret", Label: "Client secret value", Secret: true},
		},
	}
}

var (
	azureGUID     = regexp.MustCompile(`(?i)^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$`)
	azureGroup    = regexp.MustCompile(`^[a-zA-Z0-9_().-]{1,90}$`)
	azureName     = regexp.MustCompile(`^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,79}$`)
	azureLocation = regexp.MustCompile(`^[a-z][a-z0-9]{1,62}$`)
)

func (azureDriver) validate(creds CloudCredentials) error {
	secret := creds["clientSecret"]
	if !azureGUID.MatchString(creds["subscription"]) || !azureGUID.MatchString(creds["tenant"]) ||
		!azureGUID.MatchString(creds["clientId"]) || !azureGroup.MatchString(creds["resourceGroup"]) ||
		strings.HasSuffix(creds["resourceGroup"], ".") || strings.TrimSpace(secret) == "" ||
		len(secret) > 4096 || strings.ContainsAny(secret, "\x00\r\n") {
		return errInvalid
	}
	return nil
}

type azureAPI struct {
	cloudClient
	root string
}

func azureOpen(ctx context.Context, c cloudClient) (azureAPI, error) {
	creds := c.credentials
	if err := (azureDriver{}).validate(creds); err != nil {
		return azureAPI{}, err
	}
	endpoint := "https://login.microsoftonline.com/" + creds["tenant"] + "/oauth2/v2.0/token"
	// Resource Manager's application ID URI ends in a slash, before /.default.
	client, err := vmOAuthClient(ctx, c, endpoint, url.Values{
		"grant_type": {"client_credentials"}, "scope": {azureARM + "//.default"},
		"client_id": {creds["clientId"]}, "client_secret": {creds["clientSecret"]},
	})
	if err != nil {
		return azureAPI{}, err
	}
	root := "/subscriptions/" + creds["subscription"] + "/resourceGroups/" + creds["resourceGroup"] + "/providers/"
	return azureAPI{cloudClient: client, root: root}, nil
}

func azureVersion(path string) string {
	if strings.HasPrefix(path, "Microsoft.Network/") {
		return azureNetworkVersion
	}
	return azureComputeVersion
}

func (api azureAPI) endpoint(path string) string {
	return azureARM + api.root + path + "?api-version=" + azureVersion(path)
}

type azureResource struct{ ID, Name, Location, ETag string }
type azureRef struct{ ID string }

func azureHasVersion(etag string) bool {
	return etag != "" && etag != "*" && len(etag) <= 256 && strings.TrimSpace(etag) == etag &&
		!strings.ContainsAny(etag, "\x00\r\n")
}

func (api azureAPI) name(id, kind string) string {
	index := strings.LastIndexByte(id, '/')
	name := id[index+1:]
	if !azureName.MatchString(name) || strings.HasSuffix(name, ".") || !strings.EqualFold(id, api.root+kind+"/"+name) {
		return ""
	}
	return name
}

func (api azureAPI) matches(r azureResource, kind string) bool {
	return r.Name != "" && strings.EqualFold(api.name(r.ID, kind), r.Name) && azureName.MatchString(r.Name)
}

// Rebuild the original request with only a continuation token. A nextLink
// can never switch authority, resource group, resource kind, or API version.
func (api azureAPI) cursor(link, path string) (string, string, error) {
	u, err := url.Parse(link)
	if err != nil || len(link) > 16384 || u.Scheme != "https" || u.Host != "management.azure.com" ||
		u.User != nil || u.Fragment != "" || !strings.EqualFold(u.Path, api.root+path) {
		return "", "", errCommand
	}
	query, err := url.ParseQuery(u.RawQuery)
	if err != nil || query.Get("api-version") != azureVersion(path) || len(query["api-version"]) != 1 || len(query) != 2 {
		return "", "", errCommand
	}
	for key, values := range query {
		switch strings.ToLower(key) {
		case "$skiptoken", "skiptoken", "continuationtoken":
			if len(values) == 1 && strings.TrimSpace(values[0]) != "" && len(values[0]) <= 8192 {
				return key, values[0], nil
			}
		}
	}
	return "", "", errCommand
}

func azurePages[T any](ctx context.Context, api azureAPI, path string) ([]T, error) {
	endpoint := api.endpoint(path)
	seen := map[string]bool{}
	var result []T
	for range 50 {
		var page struct {
			Value    []T
			NextLink string
		}
		if err := api.json(ctx, http.MethodGet, endpoint, nil, &page); err != nil {
			return nil, err
		}
		if page.Value == nil || len(page.Value)+len(result) > 5000 {
			return nil, fail("Azure returned an incomplete or oversized resource list. Check the resource group and retry.")
		}
		result = append(result, page.Value...)
		if page.NextLink == "" {
			return result, nil
		}
		key, cursor, err := api.cursor(page.NextLink, path)
		if err != nil || seen[cursor] {
			return nil, fail("Azure returned an invalid continuation link. Refresh before trying again.")
		}
		seen[cursor] = true
		endpoint = api.endpoint(path) + "&" + url.QueryEscape(key) + "=" + url.QueryEscape(cursor)
	}
	return nil, fail("The Azure resource list is too large to read safely. Use a smaller resource group.")
}

// Conditional PUT/PATCH protects an existing VM from a create, and a
// concurrently modified one from a resize. Azure can accept an operation
// asynchronously with an empty body. Never follow a returned operation URL.
func (api azureAPI) write(ctx context.Context, method, endpoint string, body any, etag string) error {
	headers := http.Header{"Authorization": {"Bearer " + api.credentials["token"]}}
	if etag == "*" {
		headers.Set("If-None-Match", "*")
	} else if etag != "" {
		if len(etag) > 256 || strings.ContainsAny(etag, "\x00\r\n") {
			return errConflict
		}
		headers.Set("If-Match", etag)
	}
	var data []byte
	if body != nil {
		var err error
		data, err = json.Marshal(body)
		if err != nil {
			return errInvalid
		}
		headers.Set("Content-Type", "application/json")
	}
	result, err := api.send(ctx, method, endpoint, headers, data)
	if err != nil || len(result) == 0 {
		return err
	}
	var response struct {
		Status     string
		Error      *struct{}
		Properties struct{ ProvisioningState string }
	}
	if json.Unmarshal(result, &response) != nil || response.Error != nil ||
		azureFailed(response.Status) || azureFailed(response.Properties.ProvisioningState) {
		return fail("Azure could not confirm the operation. Check the activity log before retrying.")
	}
	return nil
}

func azureFailed(status string) bool {
	return strings.EqualFold(status, "failed") || strings.EqualFold(status, "canceled")
}
