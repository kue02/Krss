package service

import "testing"

func TestCanonicalCredentialSite(t *testing.T) {
	cases := map[string]string{
		"":                                "",
		"  Bilibili.COM  ":                "bilibili",
		"api.bilibili.com":                "bilibili",
		"https://space.bilibili.com/x":    "bilibili",
		"b23.tv":                          "bilibili",
		"zhihu.com":                       "zhihu",
		"api.zhihu.com":                   "zhihu",
		"x.com":                           "x",
		"api.twitter.com":                 "x",
		"https://api.deepl.com/v2":        "api.deepl.com",
		"https://reader.example.org/":     "reader.example.org",
		"https://example.org:443/path":    "example.org",
		"http://127.0.0.1:8080/":          "127.0.0.1:8080",
		"https://reader.example.org:8443": "reader.example.org:8443",
		"deepl.com":                       "deepl.com",
		"reader.example.org":              "reader.example.org",
	}
	for raw, want := range cases {
		if got := canonicalCredentialSite(raw); got != want {
			t.Errorf("canonicalCredentialSite(%q) = %q, want %q", raw, got, want)
		}
		if got := canonicalCredentialSite(canonicalCredentialSite(raw)); got != canonicalCredentialSite(raw) {
			t.Errorf("canonicalCredentialSite not idempotent for %q: %q", raw, got)
		}
	}
}

func TestCredentialSiteFromHostPattern(t *testing.T) {
	cases := map[string]string{
		"":                     "",
		"*":                    "",
		"*.b23.tv":             "bilibili",
		"api-free.deepl.com":   "deepl.com",
		"api.deepl.com":        "deepl.com",
		"www.zhihu.com":        "zhihu",
		"127.0.0.1:8080":       "127.0.0.1:8080",
		"localhost:3000":       "localhost:3000",
		"*.example.org":        "example.org",
		"*.reader.example.org": "example.org",
	}
	for raw, want := range cases {
		if got := credentialSiteFromHostPattern(raw); got != want {
			t.Errorf("credentialSiteFromHostPattern(%q) = %q, want %q", raw, got, want)
		}
	}
}

func TestCredentialSiteFromURLPreservesInstance(t *testing.T) {
	cases := map[string]string{
		"https://reader.example.org/feed":  "reader.example.org",
		"https://reader.example.org:8443/": "reader.example.org:8443",
		"http://reader.example.org:80/":    "reader.example.org",
		"http://127.0.0.1:8080":            "127.0.0.1:8080",
		"reader.example.org":               "reader.example.org",
		"":                                 "",
		"://bad":                           "",
	}
	for raw, want := range cases {
		if got := credentialSiteFromURL(raw); got != want {
			t.Errorf("credentialSiteFromURL(%q) = %q, want %q", raw, got, want)
		}
	}
}
