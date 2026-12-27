package db_test

import (
	"testing"

	"github.com/stretchr/testify/require"

	"krss/backend/internal/db"
)

// 迁移 81：同步源四张表与关键约束（映射随 feed/entry 级联删除，feed_id/entry_id 全局唯一映射）。
func TestMigrate_SyncSourceTables(t *testing.T) {
	conn, err := db.Open(":memory:")
	require.NoError(t, err)
	t.Cleanup(func() { conn.Close() })

	for _, table := range []string{"plugin_sync_state", "plugin_sync_feeds", "plugin_sync_entries", "plugin_sync_outbox"} {
		var name string
		require.NoError(t, conn.QueryRow(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`, table).Scan(&name))
		require.Equal(t, table, name)
	}

	var version int
	require.NoError(t, conn.QueryRow(`PRAGMA user_version`).Scan(&version))
	require.Equal(t, db.SchemaVersion, version)
	require.GreaterOrEqual(t, version, 81)

	// 级联：删除 feed 后 feed 映射与 entry 映射及 outbox 一并清掉。
	_, err = conn.Exec(`INSERT INTO feeds (id, title, url, created_at, updated_at) VALUES (10, 'f', 'https://example.com/f', 'now', 'now')`)
	require.NoError(t, err)
	_, err = conn.Exec(`INSERT INTO entries (id, feed_id, hash, url, created_at, updated_at) VALUES (20, 10, 'h', 'https://example.com/1', 'now', 'now')`)
	require.NoError(t, err)
	_, err = conn.Exec(`INSERT INTO plugin_sync_feeds (plugin_id, remote_feed_key, feed_id, created_at) VALUES ('mf', 'rf', 10, 'now')`)
	require.NoError(t, err)
	_, err = conn.Exec(`INSERT INTO plugin_sync_entries (plugin_id, remote_entry_key, entry_id, feed_id, created_at) VALUES ('mf', 're', 20, 10, 'now')`)
	require.NoError(t, err)
	_, err = conn.Exec(`INSERT INTO plugin_sync_outbox (plugin_id, entry_id, action, created_at, updated_at) VALUES ('mf', 20, 'read', 'now', 'now')`)
	require.NoError(t, err)
	_, err = conn.Exec(`DELETE FROM feeds WHERE id = 10`)
	require.NoError(t, err)
	for _, table := range []string{"plugin_sync_feeds", "plugin_sync_entries", "plugin_sync_outbox"} {
		var count int
		require.NoError(t, conn.QueryRow(`SELECT COUNT(*) FROM `+table).Scan(&count))
		require.Equal(t, 0, count, table+" 必须随 feed 级联清空")
	}

	// 唯一约束：一个本地 feed 只能映射到一个远端 feed key。
	_, err = conn.Exec(`INSERT INTO feeds (id, title, url, created_at, updated_at) VALUES (11, 'f2', 'https://example.com/f2', 'now', 'now')`)
	require.NoError(t, err)
	_, err = conn.Exec(`INSERT INTO plugin_sync_feeds (plugin_id, remote_feed_key, feed_id, created_at) VALUES ('mf', 'rf1', 11, 'now')`)
	require.NoError(t, err)
	_, err = conn.Exec(`INSERT INTO plugin_sync_feeds (plugin_id, remote_feed_key, feed_id, created_at) VALUES ('other', 'rf2', 11, 'now')`)
	require.Error(t, err)
}
