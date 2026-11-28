package accesslog

import (
	"strings"
	"testing"
)

func TestDetailReadsWhatCaddyWroteAndWithholdsCredentials(t *testing.T) {
	line := `{"ts":1764340000.123456,"msg":"handled request","bytes_read":12,"user_id":"ada",` +
		`"request":{"remote_ip":"10.0.0.1","remote_port":"51034","client_ip":"203.0.113.7","method":"GET","host":"h","uri":"/a",` +
		`"headers":{"Accept":["text/html"],"Authorization":["Bearer s3cret"],"Cookie":["sid=s3cret"],"X-Api-Key":["s3cret"],"Cf-Access-Jwt-Assertion":["s3cret"],"X-Shopify-Hmac-Sha256":["s3cret"],"Key":["s3cret"],"Dpop":["s3cret"]},` +
		`"tls":{"resumed":true,"version":772,"cipher_suite":4865,"proto":"h2","server_name":"h"}},` +
		`"status":302,"size":0,"resp_headers":{"Location":["https://id.example/cb?code=s3cret&next=%2Fa#access_token=s3cret"],"Set-Cookie":["s=s3cret"],"Www-Authenticate":["Basic realm=x"],"Content-Type":["text/html"]}}`
	detail, ok := ParseDetail(line)
	if !ok {
		t.Fatal("the line did not parse")
	}
	if detail.PeerIP != "10.0.0.1" || detail.PeerPort != "51034" || detail.RemoteUser != "ada" ||
		detail.BytesRead == nil || *detail.BytesRead != 12 {
		t.Fatalf("detail = %+v", detail)
	}
	if detail.TLS == nil || detail.TLS.Version != "TLS 1.3" || detail.TLS.Cipher != "TLS_AES_128_GCM_SHA256" ||
		detail.TLS.ALPN != "h2" || detail.TLS.ServerName != "h" || !detail.TLS.Resumed {
		t.Fatalf("tls = %+v", detail.TLS)
	}
	shown := map[string]Header{}
	for _, h := range append(detail.RequestHeaders, detail.ResponseHeaders...) {
		shown[h.Name] = h
	}
	for _, name := range []string{"Authorization", "Cookie", "X-Api-Key", "Cf-Access-Jwt-Assertion", "Set-Cookie",
		"X-Shopify-Hmac-Sha256", "Key", "Dpop"} {
		if shown[name].Value != hidden || !shown[name].Hidden {
			t.Errorf("%s = %+v, want hidden", name, shown[name])
		}
	}
	if shown["Accept"].Value != "text/html" || shown["Content-Type"].Hidden || shown["Www-Authenticate"].Value != "Basic realm=x" {
		t.Errorf("plain headers = %+v", shown)
	}
	location := shown["Location"]
	if location.Value != "https://id.example/cb?code=hidden&next=%2Fa#access_token=hidden" || !location.Hidden {
		t.Errorf("location = %+v", location)
	}
	// The entry as written carries no value the headers withheld, and keeps
	// its numbers as they were spelled.
	if strings.Contains(detail.Raw, "s3cret") {
		t.Fatalf("the raw entry leaks a credential:\n%s", detail.Raw)
	}
	if !strings.Contains(detail.Raw, "1764340000.123456") || !strings.Contains(detail.Raw, "next=%2Fa") {
		t.Fatalf("raw =\n%s", detail.Raw)
	}
}

func TestDetailReadsNginxTrailingFields(t *testing.T) {
	line := `198.51.100.5 - ada [20/Nov/2026:11:59:31 +0000] "GET /x?a=1 HTTP/1.1" 502 17 "https://a.test/" "Mozilla/5.0 (a=b)" rt=0.250 urt="0.100, 0.150" host=a.test cs=MISS trace=- span=- parent=-`
	detail, ok := ParseDetail(line)
	if !ok {
		t.Fatal("the line did not parse")
	}
	if detail.RemoteUser != "ada" || detail.UpstreamTime != "0.100, 0.150" || detail.CacheStatus != "MISS" || detail.Raw != line {
		t.Fatalf("detail = %+v", detail)
	}
	if _, ok := ParseDetail("not a log line"); ok {
		t.Fatal("a line that is none parsed")
	}
}
