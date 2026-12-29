import type { ComponentType } from "react";
import { Puzzle } from "lucide-react";
import {
  PLUGIN_ICONS,
  isPluginIconName,
  type PluginIconName,
} from "./icon-names";

type IconComponent = ComponentType<{ className?: string }>;

/**
 * 历史别名 → 白名单内的规范名：老插件清单里写过这两个别名，不能把它们打断。
 * 新名字一律走 `icon-names.ts` 的全量白名单，这里只保留兼容映射。
 */
const ALIASES: Record<string, PluginIconName> = {
  "rss-icon": "rss",
  youtube: "monitor-play",
};

/**
 * 插件图标按 manifest 声明的 icon **名字**映射（不再按插件 id 硬编码）：
 * 先查全量白名单 `PLUGIN_ICONS`，再走历史别名回退链，都认不出（含社区/第三方插件、空值）
 * 统一回落 Puzzle。
 */
export function pluginIcon(icon?: string): IconComponent {
  if (icon) {
    if (isPluginIconName(icon)) return PLUGIN_ICONS[icon];
    const alias = ALIASES[icon];
    if (alias) return PLUGIN_ICONS[alias];
  }
  return Puzzle;
}
