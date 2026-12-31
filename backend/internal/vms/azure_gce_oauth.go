package vms

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"regexp"
	"strings"
)

// Google and Microsoft both issue bearer tokens. Keep the exchange local
// to one operation, so a token can never outlive or cross a connection.
var vmBearerToken = regexp.MustCompile(`^[A-Za-z0-9._~+/-]+=*$`)

func vmValidBearer(token string) bool {
	return len(token) <= 16384 && vmBearerToken.MatchString(token)
}

func vmOAuthClient(ctx context.Context, c cloudClient, endpoint string, form url.Values) (cloudClient, error) {
	data, err := c.send(ctx, http.MethodPost, endpoint, http.Header{
		"Content-Type": {"application/x-www-form-urlencoded"},
	}, []byte(form.Encode()))
	if err != nil {
		return cloudClient{}, err
	}
	var response struct {
		Token string `json:"access_token"`
		Type  string `json:"token_type"`
	}
	if json.Unmarshal(data, &response) != nil || !strings.EqualFold(response.Type, "Bearer") || !vmValidBearer(response.Token) {
		return cloudClient{}, fail("The sign-in service did not return a usable access token. Check the connection credentials.")
	}
	c.credentials = CloudCredentials{"token": response.Token}
	return c, nil
}
