package service

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func TestFeedCandidates_DerivedOrder(t *testing.T) {
	s := &updateService{repo: "kue02/krss"}
	cands := s.feedCandidates("stable")
	require.Equal(t, []string{
		"https://cdn.jsdelivr.net/gh/kue02/krss@update-feed/stable.json",
		"https://raw.githubusercontent.com/kue02/krss/update-feed/stable.json",
	}, cands)
}

func TestFeedCandidates_EnvTemplate(t *testing.T) {
	s := &updateService{repo: "kue02/krss", feedURL: "https://example.com/feeds/{channel}.json"}
	require.Equal(t, []string{"https://example.com/feeds/dev.json"}, s.feedCandidates("dev"))
}

func TestFeedCandidates_EnvNoPlaceholder(t *testing.T) {
	s := &updateService{repo: "kue02/krss", feedURL: "https://example.com/feeds"}
	require.Equal(t, []string{"https://example.com/feeds/stable.json"}, s.feedCandidates("stable"))
}
