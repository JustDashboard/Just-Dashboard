package api

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
)

// scope=all reads every error log, so it takes no site, and a scope this
// does not know is refused rather than read as the main log.
func TestSiteErrorsRefusesAScopeItCannotRead(t *testing.T) {
	s := &Server{}
	for _, query := range []string{"scope=all&site=shop", "scope=main", "scope=everything&window=1h"} {
		req := httptest.NewRequest(http.MethodGet, "/proxy/errors?"+query, nil)
		err := s.handleSiteErrors(httptest.NewRecorder(), req)
		var api *httpx.APIError
		if !errors.As(err, &api) || api.Status != http.StatusBadRequest {
			t.Fatalf("%s: err = %v", query, err)
		}
	}
}
