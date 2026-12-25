import { DataControl } from "./DataControl";
import { AboutSettings } from "./AboutSettings";

/**
 * 「关于与数据」合并页：原「数据控制」（导入导出 / 备份 / 清理缓存）在前，
 * 原「关于」（更新检查 / 应用信息 / 链接）在后。两块各自保留原有的内部间距，
 * 外层只负责两段之间的间距，不重复加标题。
 *
 * 注意：`DataControl` 的清理缓存区段由并行子任务 C 另行重构，这里只整页保留渲染，
 * 不依赖其内部 DOM 结构。
 */
export function AboutDataSettings() {
  return (
    <div className="flex flex-col gap-5">
      <DataControl />
      <AboutSettings />
    </div>
  );
}
