package model

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func boolPtr(v bool) *bool    { return &v }
func strPtr(v string) *string { return &v }

func TestFeedIconBadgeOverrides_Normalize(t *testing.T) {
	require.Nil(t, (*FeedIconBadgeOverrides)(nil).Normalize())
	require.Nil(t, (&FeedIconBadgeOverrides{}).Normalize())
	require.Nil(t, (&FeedIconBadgeOverrides{
		Scope:      strPtr("bogus"),
		Visibility: map[string]string{"": "show", "view": "bogus"},
	}).Normalize())

	got := (&FeedIconBadgeOverrides{
		Enabled: boolPtr(false),
		Scope:   strPtr(FeedBadgeScopeBoth),
		Visibility: map[string]string{
			"view":          FeedBadgeVisibilityHide,
			"icon":          FeedBadgeVisibilityShow,
			"sync:miniflux": "bogus",
			"":              "hide",
		},
	}).Normalize()
	require.NotNil(t, got)
	require.NotNil(t, got.Enabled)
	require.False(t, *got.Enabled)
	require.NotNil(t, got.Scope)
	require.Equal(t, FeedBadgeScopeBoth, *got.Scope)
	require.Equal(t, map[string]string{
		"view": FeedBadgeVisibilityHide,
		"icon": FeedBadgeVisibilityShow,
	}, got.Visibility)
}

func TestIsValidFeedBadgeScope(t *testing.T) {
	require.True(t, IsValidFeedBadgeScope(FeedBadgeScopeSidebar))
	require.True(t, IsValidFeedBadgeScope(FeedBadgeScopeEntries))
	require.True(t, IsValidFeedBadgeScope(FeedBadgeScopeBoth))
	require.False(t, IsValidFeedBadgeScope("all"))
	require.False(t, IsValidFeedBadgeScope(""))
}
