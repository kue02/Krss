# 插件安全边界（P4 隔离 / 沙箱）

本文记录 Krss 外部进程插件在 **进程 / 权限 / 文件 / 令牌** 各层的隔离措施、平台差异、
未落地的 OS 级沙箱评估，以及明确承认的残留边界。配套代码：`backend/internal/service/plugin_host.go`、
`plugin_proc_unix.go` / `plugin_proc_windows.go`、`sdk/serve.go`、`sdk/limits_*.go`。

## 1. 信任模型（先说清楚：授权门不挡恶意插件）

- 外部插件与宿主是**同一个 OS 用户**运行。插件进程可以直接读宿主数据库、别的插件目录、
  宿主配置文件，绕过宿主的所有授权门。
- 因此「声明 ≠ 授权」的授权门（能力词 / 逐域名授权 / 站点凭证白名单）防的是**诚实插件越界**
  和被攻陷的**渲染面**，不是恶意插件。信任模型等同于 VS Code 扩展：**安装外部插件 = 信任作者**。
- 本轮（P4 沙箱批）落地的是「最小进程 / 权限边界」，降低插件被攻陷后的逃逸面与横移面；
  不等于把插件关进了强沙箱。

## 2. 本轮落地的隔离措施

### 2.1 进程边界

| 措施 | 实现 | 平台 |
| --- | --- | --- |
| 独立进程组 | `Setpgid=true`（Pgid=0 ⇒ 进程组 ID = 子进程 pid），与宿主及其他插件不同组 | macOS / Linux（Unix） |
| 停用时杀整棵进程树 | 停用 / 崩溃重启 / 卸载 / 更新收尾时，按整组发 `SIGTERM` → 宽限后 `SIGKILL`；插件自己 fork 的孙进程随组一并退出，不残留逃逸 | macOS / Linux |
| 可执行文件可信解析 | entrypoint 一律解析为**插件目录内的绝对路径**再 `exec`；解析后逃逸出插件目录（`..` / 拼接越界）直接拒收；不走宿主 PATH 查找，避免 PATH 劫持 | 全平台 |
| 最小 fd 继承 | Go `os/exec` 只把 stdin/stdout/stderr + `ExtraFiles` 传给子进程，宿主其余打开的文件描述符不下传给插件 | 全平台 |
| 进程存活探测 | Unix 用 `kill(pid, 0)`（ESRCH 视为已退出）；Windows 用 `OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION)` | 全平台 |

### 2.2 文件 / 目录 / socket

| 对象 | 权限 / 措施 |
| --- | --- |
| 插件目录 | 启动就绪后 `chmod 0700`（同机其他本地用户不可读） |
| Unix socket | SDK `listen` 后 `chmod 0600`，宿主侧就绪后再 `chmod 0600` 纵深兜底；只监听本机 Unix socket，不开 TCP / 局域网 |
| 插件日志 `plugin.log` | `0600`，按 5 MiB 轮转一代 |
| 工作目录 | `cmd.Dir = 插件目录`，插件相对路径解析都落在自己目录内 |
| 上传 zip 包 | 解压前拒绝绝对路径 / `..` 越界 / 符号链接；校验解压总量、单文件大小、文件数（防 zip 炸弹）；entrypoint 必须是目录内存在的普通文件 |

### 2.3 环境变量

- 子进程**不继承** `os.Environ()`，只走最小白名单：`PATH`、`HOME`、`TMPDIR`、`TMP`、`TEMP`、
  `LANG`、`LC_ALL`、`TZ`、`SSL_CERT_FILE`、`SSL_CERT_DIR`，以及代理变量（大小写两套）。
- 代理 URL 里内嵌的 `user:pass@` 会被**剥掉**再下发，避免把宿主代理凭据泄漏给插件。
- 宿主注入四个 `KRSS_PLUGIN_SOCKET / TOKEN / ID / API`，其余宿主变量（数据库口令、第三方 key 等）不进插件环境。

### 2.4 资源限制（Unix rlimit，SDK 启动期自限）

> Go 标准库 `exec.Cmd` **不提供子进程 rlimit 钩子**，宿主在不引入额外包装二进制 / CGO 的前提下
> 无法对任意第三方插件强制资源上限。因此由 SDK 在插件进程启动时自限：**用本 SDK 编译的插件生效**；
> 基于旧版 SDK 编译的插件不受此限制（见 §4 残留边界）。

| 资源 | 上限 | macOS | Linux |
| --- | --- | --- | --- |
| 打开文件数 `RLIMIT_NOFILE` | 1024 | ✅ | ✅ |
| 单文件大小 `RLIMIT_FSIZE` | 64 MiB | ✅ | ✅ |
| CPU 累计时间 `RLIMIT_CPU` | 300 s | ✅ | ✅ |
| 地址空间 `RLIMIT_AS`（内存） | 2 GiB | ❌ `Setrlimit(RLIMIT_AS)` 返回 EINVAL，不可设 | ✅ |
| 可派生进程数 `RLIMIT_NPROC` | 64 | ❌ 无该 rlimit 常量 | ✅ |

### 2.5 令牌 / 路由权限边界

- 插件进程没有登录态，凭 spawn 时新生成的随机 token（16 字节 hex）访问宿主。
- 中间件只在以下两条路径放行插件 token，且 token 换回的插件 id **必须等于路径里的 id**（一枚 token 只能碰自己）：
  - `GET/PUT/DELETE /api/plugins/<自己>/data/...`（插件专属 KV）
  - `POST /api/plugins/<自己>/net`（宿主代抓出网）
- 其余路由（`/settings`、`/net/audit`、`/entries`、市场 / 授权 / 凭证接口等）一律要登录态 JWT，插件 token 不认。
- socket 上每个请求都校验 `X-Krss-Plugin-Token`；token 每次 spawn 重新生成，停用 / 崩溃后旧 token 失效。

### 2.6 包签名与本地上传确认

**签名策略**（设置项 `plugin.signing_policy` / 环境变量 `KRSS_PLUGIN_SIGN_POLICY`）：

- `off`：不要求签名，有无签名都放行；
- `warn`：未签名放行并记一条 warn；签名存在但不可信 / 不通过一律拒绝；
- `enforce`：未签名也拒绝；签名不可信 / 不通过同样拒绝。
- **缺省推导**：未显式配置策略时，配了任一可信公钥（内置 / 设置 / 环境变量）自动收紧到 `enforce`；没有任何可信公钥维持 `warn` 并记告警。显式配置的 `off` / `warn` / `enforce` 一律优先，不被缺省推导覆盖。

**可信公钥**三源合并，优先级：内置 < 设置项 < 环境变量，同名 `keyId` 后者覆盖前者：

- **内置官方公钥**：发布构建经 ldflags `-X github.com/kue02/krss/backend/internal/service.builtinOfficialSigningKeysJSON=<JSON>` 注入，格式 `{ "<keyId>": "<base64url 32 字节 ed25519 公钥>" }`。仓库默认留空——不在缺少真实官方私钥的条件下内置任何「官方公钥」，避免伪造身份；测试经 `service.RegisterBuiltinTrustedSigningKey` 注入测试密钥验机制。
- 设置项 `plugin.signing_keys` / 环境变量 `KRSS_PLUGIN_SIGN_KEYS`：同格式 JSON 对象。

**本地上传确认**：本地 zip 不携带 detached 签名，一律按未签名包处理，不再被自动视为显式信任。`enforce` 策略下未签名上传直接拒绝；`off` 策略显式不要求签名、不卡确认；`warn` 策略下必须由用户在前端确认弹窗里显式同意，请求带 `acknowledgeUnsigned=true`（表单字段）才放行，缺确认回 400（`code=plugin_upload_unsigned_ack_required`）。装上后仍默认停用，需用户再手动启用。

> 剩余边界：内置官方公钥要在真正发布签名体系落地后，由发布流水线把对应公钥经 ldflags 注入发布构建；仓库内不存放官方私钥，也不伪造测试签名冒充生产签名。

## 3. OS 级沙箱评估（本轮未启用）

| 方案 | 现状评估 | 本轮决定 |
| --- | --- | --- |
| macOS `sandbox-exec` | 二进制仍在（legacy seatbelt profile 语言），但 Apple 已转向 App Sandbox；profile 作者化脆弱、难以随插件清单自动生成，且不同 macOS 版本行为不一 | 不启用；需要强隔离时再按插件白名单写 profile |
| Linux Landlock / namespaces | 需要内核 5.13+ 与 syscall 接线；挂载命名空间 / 隔离文件系统需部署模型配合 | 本轮不做；后续可作为独立用户 / 命名空间隔离批次 |
| Linux cgroup v2 | `SysProcAttr.CgroupFD` 可把进程放进 cgroup 做内存 / CPU 强限；需宿主创建 cgroup 并传 fd | 本轮不做；是 Linux 侧资源强限的后续方向 |
| Windows Job Object | `AssignProcessToJobObject` 可在进程树退出时一并 TerminateProcess；需 Windows 专属代码路径 | 本轮未接；Windows 路径目前只终止主进程 |
| 独立 OS 用户 / chroot / seccomp | 需要部署模型改造（容器内降权、独立用户、打包根文件系统） | 不在本轮范围 |

## 4. 残留边界（明确承认，不假装已防护）

1. **同用户文件系统访问**：插件与宿主同 OS 用户，仍可直接读宿主数据库 / 配置 / 其他插件目录；
   授权门挡不住恶意插件。要真正收口需要独立用户 / 命名空间 / 容器降权，属后续批次。
2. **旧 SDK 插件不被自限**：rlimit 由 SDK 启动期自限，未升级到新 SDK 的插件不受 §2.4 约束。
3. **macOS 资源上限缺口**：`RLIMIT_AS` 不可设、无 `RLIMIT_NPROC`，内存与进程数在 macOS 上不通过 rlimit 收紧。
4. **Windows 进程树回收**：未接 Job Object，插件派生的孙进程不会随主进程自动终止。
5. **网络层**：插件出网走宿主 `/net` 代抓 + SSRF 拦截。直连腿在拨号期由 ConnGuard 复核实际连接 IP；走 HTTP/SOCKS 代理时宿主只看到代理 IP、看不到代理最终连上的目标 IP，因此出网前由宿主对目标 hostname 做本地 DNS 解析并逐个校验私网 / 回环 / 链路本地 / 元数据等地址，重定向每跳重复校验，解析失败按 fail-closed 拒绝。**残留边界**：代理侧自行解析、或前置解析与代理连接之间发生 DNS rebinding，宿主都看不到代理最终连接的 IP，这一层窗口宿主无法闭环；见设计文档 §10.3。
6. **代理凭据**：虽已剥离 URL 内嵌 userinfo，但插件仍可读自己的环境变量；任何进环境变量的敏感值都不应视为对插件保密。

## 5. 实测证据

测试均在 macOS（本机）真拉起子进程跑通；命令与结果见 `docs/dev/变更记录.md` 本批条目。

- `TestPluginHost_ProcessGroupIsolated`：插件 pgid = 子进程 pid，且与宿主进程组不同。
- `TestPluginHost_StopKillsGrandchildren`：插件 fork 的 `sleep` 孙进程在停用后随整组被杀。
- `TestPluginHost_SocketFileMode0600`：socket 文件权限 `0600`。
- `TestPluginChildEnv_OnlyWhitelistedAndInjected`：宿主敏感变量不外泄；代理 URL 内嵌口令被剥离。
- `TestResolvePluginEntry_RejectsEscape`：entrypoint 逃逸目录被拒收。
- `TestJWTAuthMiddleware_PluginDataToken`：跨插件 `/data`、跨插件 `/net`、`/net/audit`、非插件路由一律 401。
- `TestApplyProcessLimits_ConstrainsResources`：rlimit 读回确认被收紧到 SDK 常量以内。
- `TestInstallPackage_UnsignedUploadNeedsAck` / `TestInstallPackage_EnforceRejectsUnsignedUpload`：未确认未签名本地上传被拒、enforce 策略下确认也不放行。
- `TestInstallFromMarket_DefaultEnforceWhenBuiltinKeyPresent` / `TestInstallFromMarket_ExplicitWarnOverridesBuiltinKey` / `TestInstallFromMarket_ExplicitOffAllowsMissingSignature`：有可信公钥缺省收紧、显式策略优先。
- `TestPluginNet_ProxyLegPrivateResolutionRejected` / `TestPluginNet_ProxyLegUnresolvableFailClosed`：代理腿前置解析命中私网被拦、代理未被打到；解析失败 fail-closed。
- `TestPluginNet_DeclaredRequestHeaderPassed` / `TestPluginNet_SensitiveAndInvalidDeclaredHeadersDropped` / `TestPluginNet_UndeclaredZhihuHeadersNotWhitelisted`：声明头透传、敏感 / 非法头剔除、未声明知乎头不再隐式放行。
