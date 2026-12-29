package service

import (
	"github.com/kue02/krss/sdk/model"
	"github.com/kue02/krss/sdk/plugin"
)

// 宿主事件发射小工具（entry / feed / folder / filter 各服务共用）。
// 总线未装配（单测 / 精简启动）时零开销直接返回；Active 判断与 publishEntryCreated 同口径。

func emitPluginEvent(name string, payload any) {
	bus := PluginEventBusFn()
	if bus == nil || !bus.Active() {
		return
	}
	bus.Publish(name, payload)
}

// publishEntryStateEvent 投递 entry.read / unread / starred / unstarred。
//   - ids 非空：单条 / 批量操作（feedID 已知时带上）；
//   - all=true 且 ids 为空：一键「全部已读」等按范围操作（feedID / folderID 0 = 不限定）。
func publishEntryStateEvent(read bool, eventRead, eventUnread string, entryIDs []int64, feedID, folderID int64, all bool) {
	name := eventUnread
	if read {
		name = eventRead
	}
	payload := plugin.EventEntriesStatePayload{
		EntryIDs: entryIDs,
		FeedID:   feedID,
		FolderID: folderID,
		All:      all,
	}
	emitPluginEvent(name, payload)
}

func publishFeedEvent(name string, feed model.Feed) {
	emitPluginEvent(name, plugin.EventFeedPayload{Feed: feed})
}

func publishFolderEvent(name string, folder model.Folder) {
	emitPluginEvent(name, plugin.EventFolderPayload{Folder: folder})
}

func publishFilterEvent(name string, filter model.Filter) {
	emitPluginEvent(name, plugin.EventFilterPayload{Filter: filter})
}

// int64PtrValue 安全解引用可空 id（nil → 0）。
func int64PtrValue(v *int64) int64 {
	if v == nil {
		return 0
	}
	return *v
}
