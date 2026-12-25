import { useTranslation } from "react-i18next";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { FeedsSettings } from "./FeedsSettings";
import { FoldersSettings } from "./FoldersSettings";
import type { FeedsFoldersSegment } from "../SettingsModal";

/**
 * 「订阅与文件夹」合并页（2026-12-25 设置页精简第一批）。
 *
 * 顶部用分段控件在「订阅源 / 文件夹」之间切换，两个原有管理器的功能全部保留。
 * 旧的 `feeds` / `folders` 深链入口由 `resolveSettingsTabDeepLink` 落到本页并切到对应分段。
 */
export function FeedsFoldersSettings({
  segment,
  onSegmentChange,
}: {
  segment: FeedsFoldersSegment;
  onSegmentChange: (segment: FeedsFoldersSegment) => void;
}) {
  const { t } = useTranslation();

  return (
    <div className="space-y-4">
      <div data-testid="feeds-folders-switch">
        <SegmentedControl
          value={segment}
          onValueChange={onSegmentChange}
          options={[
            { value: "feeds", label: t("settings.subscriptions") },
            { value: "folders", label: t("settings.folders") },
          ]}
        />
      </div>
      {segment === "feeds" ? <FeedsSettings /> : <FoldersSettings />}
    </div>
  );
}