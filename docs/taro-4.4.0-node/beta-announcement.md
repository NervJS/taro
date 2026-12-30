# Taro 4.4.0 Beta 公告：提升 Node.js 最低支持版本至 20+

> **详细迁移步骤**：[《Taro 4.4.0 Node.js 版本迁移说明》](./migration-guide.md)

## 核心变更摘要

从 **`4.4.0-beta.7`** 起，Taro 将最低支持的 Node.js 版本从 Node 18 提升至 **Node 20+**。后续调整仅将 Node.js 22.x 的最低支持版本从 22.12.0 提升至 22.13.0。

- **核心支持范围**：`^20.19.0 || >=22.13.0`（与 `@tarojs/rspack-runner` 对齐）
- **推荐版本**：**Node.js 24 LTS**（建议本地开发环境与 CI 优先升级到 24 LTS；`>=22.13.0` 不按奇偶版本号额外拦截）
- **4.3.x 维护线**：继续保留原有 Node 18 门槛不变；如后续发布 `4.3.x` 补丁版本，仅在预告提示中补充覆盖过渡版本，不改变原有安装与运行门槛

## 运行期与安装期行为说明

| Node.js 版本 | 包管理器严格安装（`npm --engine-strict` / `pnpm`） | CLI 运行期行为（已安装场景） |
| --- | --- | --- |
| `< 20`（16.x、18.x 等） | ❌ 拒绝安装 | 拒绝所有工作命令与复合参数（如 `build`、`init`、`build --help`、`info rn`），非零退出；**仅放行独立诊断命令** `-v`、`--version`、`-h`、`--help`、`info`（退出码 `0`） |
| 过渡版本（`20.0–20.18`、`21.x`、`22.0–22.12`） | ❌ **不保证通过**（严格模式会因核心包或传递依赖 `engines.node` 失败） | 每个进程仅输出**一次**强警告（含当前版本、核心范围、严格安装风险与升级建议）后继续执行，不改变原命令退出码 |
| 核心支持范围（`^20.19.0 \|\| >=22.13.0`） | 满足 Taro 核心包的引擎要求，完整安装取决于实际依赖树 | 通过版本检查，无版本警告 |

补充说明：

- **模板、工具包与传递依赖限制**：核心支持范围仅代表 Taro 核心包的默认 `engines.node` 要求；具体模板、可选原生/WASM 依赖（如部分路径引入的 `@napi-rs/wasm-runtime` 声明 `^20.19.0 || ^22.13.0 || >=23.5.0`）、独立工具包或 Runner（如 Rspack）可能存在更严格的版本要求，将在对应版本说明与模板文档中单独披露。
- **无绕过开关**：4.4.0 不提供 `TARO_SKIP_NODE_VERSION_CHECK` 等环境变量绕过检查。
- **安装钩子（`postinstall`）**：低于 Node 20 时会在加载网络模块前早退跳过可选插件探测，不产生报错日志；过渡版本不因强警告阻断。

## 升级顺序建议

1. **先升级 Node.js（本地与 CI/Docker 同步）**：推荐 **Node.js 24 LTS**。默认模板使用的 [eslint-config-taro](./migration-guide.md#eslint-config-taro) 升级至 typescript-eslint 8 后要求 `^20.19.0 || ^22.13.0 || >=24`，Node.js 22.12 和 23 下严格安装会失败。
2. **再同步升级与 Taro 主版本配套的依赖**：将与 Taro 主版本同步发布的核心包、平台插件、Runner 和配套工具统一升级至目标版本（包括 `babel-preset-taro`、`eslint-config-taro` 等），并更新锁文件；独立发版的扩展包（如 `@tarojs/test-utils-vue3`）按各自兼容范围选择版本。

## 暂缓升级：停留在 Taro 4.3.x 的方法

如短期内仍需在 Node 18 环境构建：

- 将 `package.json` 中与 Taro 主版本同步发布的核心包、平台插件、Runner 和配套工具（包括 `babel-preset-taro`、`eslint-config-taro` 等）精确锁定为经过验证的 `4.3.x` 版本（例如 `4.3.3`），**切勿使用 `^4.3.0`**；独立发版的扩展包保持已验证的兼容版本；
- 保留对应锁文件与 Node 18 构建镜像，在 CI 中启用冻结安装（`pnpm install --frozen-lockfile` / `npm ci`）；
- 使用项目本地 CLI 执行构建，避免仅降级全局 `@tarojs/cli`。

## Beta 观察期反馈

在 Beta 观察期（建议 7–14 天）内，如在 Node `20.19.0`、`22.13.0+`、`24 LTS` 或过渡版本下遇到安装、构建、原生 Binding 加载或模板建项问题，请在 [NervJS/taro Issues](https://github.com/NervJS/taro/issues) 反馈，并附上 `taro info` 输出、包管理器版本及完整错误日志。
