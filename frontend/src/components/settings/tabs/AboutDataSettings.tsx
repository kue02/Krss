import { DataControl } from "./DataControl";
import { AboutSettings } from "./AboutSettings";

/**
 * 「关于与数据」合并页：数据部分（导入与导出 / MCP 服务器 / 清理缓存）在前，
 * 关于部分（版本与更新 / 通道 / 自动检查 / 链接）在后。两段各自保留内部分组间距，
 * 外层只负责两段之间的间距，不重复加标题。
 */
export function AboutDataSettings() {
  return (
    <div className="flex flex-col gap-5">
      <DataControl />
      <AboutSettings />
    </div>
  );
}
