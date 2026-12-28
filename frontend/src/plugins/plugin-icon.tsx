import type { ComponentType } from "react";
import {
  AtSign,
  Bell,
  BookOpenText,
  MessageCircle,
  MessagesSquare,
  MonitorPlay,
  Puzzle,
  Rss,
} from "lucide-react";

/**
 * 插件图标按 manifest 声明的 icon **名字**映射（不再按插件 id 硬编码）：
 * 插件写 `icon: "bell"` 就命中这里，认不出的（含社区/第三方插件）统一回落 Puzzle。
 */
const ICON_NAMES: Record<string, ComponentType<{ className?: string }>> = {
  bell: Bell,
  rss: Rss,
  "messages-square": MessagesSquare,
  youtube: MonitorPlay,
  "message-circle": MessageCircle,
  "at-sign": AtSign,
  "book-open-text": BookOpenText,
  "rss-icon": Rss,
  puzzle: Puzzle,
};

export function pluginIcon(
  icon?: string,
): ComponentType<{ className?: string }> {
  return (icon ? ICON_NAMES[icon] : undefined) ?? Puzzle;
}
