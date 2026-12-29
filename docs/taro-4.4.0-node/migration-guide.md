# Taro 4.4.0 Node.js 版本迁移说明

[Beta 公告](./beta-announcement.md)

从 Taro `4.4.0-beta.7` 起（正式版 `4.4.0` 沿用同一规则），Taro 提升最低支持的 Node.js 版本，不再支持 Node.js 18 及以下环境。`4.3.x` 维护线保持原有 Node.js 18 门槛不变。

## 一、三层版本策略

Taro 4.4.0 将“核心支持范围”“包管理器安装限制”与“CLI 运行时过渡”拆分为三个独立层次，避免混淆：

| 层次 | Taro 4.4.0 规则 | 用户可观察到的行为 |
| --- | --- | --- |
| **1. 核心支持范围** | `^20.19.0 \|\| >=22.12.0`（推荐 **Node.js 24 LTS**） | 重点验证 Node 20.19.0、22.x、24.x，并覆盖 26.x 冒烟；`>=22.12.0` 不按奇偶版本号额外拦截，但放行不代表每个非常规版本均已全量实测 |
| **2. 包安装限制（`engines.node`）** | 根目录及各发布包默认声明 `^20.19.0 \|\| >=22.12.0`，另见 [eslint-config-taro 的安装要求](#eslint-config-taro) | 严格安装模式（如 `npm --engine-strict`、`pnpm` 严格引擎校验）会在 CLI 启动前直接检查各包及传递依赖的 `engines.node`；过渡版本**不保证**严格安装通过 |
| **3. CLI 运行期过渡** | `<20` 拒绝工作命令；`20.0–20.18`、`21.x`、`22.0–22.11` 强警告后继续；核心范围内静默放行 | 仅适用于**已安装且能启动入口**的 CLI；不提供 `TARO_SKIP_NODE_VERSION_CHECK` 等绕过开关；特定 Runner（如 Rspack）在选中时仍按自身硬要求校验 |

### CLI 入口与程序化调用明细

1. **Node.js `< 20`（如 16.x、18.x）**：
   - **允许的独立诊断命令（退出码 `0`）**：仅限精确匹配的独立参数 `-v`、`--version`、`-h`、`--help`、`info`。其中独立 `info` 绕过原有项目配置链，直接输出 CLI 版本、Node 版本、OS、架构、核心支持范围和升级建议，不加载项目配置、插件或原生 Binding。
   - **拒绝的工作命令与复合参数（非零退出）**：`build`、`init`、`doctor`、`inspect`、`update`、自定义命令及任何复合参数（例如 `build --help`、`info rn`）均会在加载 `@tarojs/helper`、插件或项目配置前立即终止，并输出一次当前版本、支持范围和升级建议。
   - **程序化调用**：导入 `@tarojs/cli` 不会终止宿主进程；在 `< 20` 环境下实例化 `CLI` 或 `Project` 时会抛出可捕获的 `Error`（共享去重逻辑）。
   - **安装钩子（`postinstall`）**：在 `< 20` 环境下早退跳过可选插件探测，不发起网络请求、不拉起子进程、不打印失败报错。
2. **过渡版本（`20.0–20.18`、`21.x`、`22.0–22.11`）**：
   - 每次进程生命周期内仅输出**一次**强警告（含当前版本、核心范围、严格安装风险与升级建议），随后继续执行原命令并完整保留命令本身的退出码。
   - `postinstall` 钩子不因强警告阻断。

## 二、严格安装限制与包管理器差异

**默认仅提供 CLI 运行期过渡，不承诺过渡版本（`20.0–20.18`、`21.x`、`22.0–22.11`）在严格模式下能够安装成功。**

- **`npm` 严格模式（`--engine-strict` / `engine-strict=true`）**：在 Node `<20` 以及 `20.0–20.18`、`21.x`、`22.0–22.11` 下安装 Taro 4.4.0 包会直接报 `EBADENGINE` 并终止安装。
- **`pnpm` 严格模式（`engine-strict=true`）**：不仅检查 `@tarojs/*` 自身 `engines.node`，也会检查上游传递依赖（例如部分传递依赖如 `sass` 已要求 Node `>=20.19.0`）；在低于核心范围的环境中会直接拒绝安装。
- **`npm` 默认模式（未开启 `engine-strict`）**：可能仅打印 `EBADENGINE` 警告并继续安装；安装完成后，运行时由 CLI 入口按上文规则执行拒绝或强警告。
- **不要以关闭严格模式或忽略脚本来规避版本门槛**：生产环境与 CI 应直接升级到核心支持范围内的 Node 版本。

### eslint-config-taro

默认模板包含 `eslint-config-taro`。升级到 typescript-eslint 8 后，该包随传递依赖 `eslint-visitor-keys@5` 要求 Node.js `^20.19.0 || ^22.13.0 || >=24`。此例外只适用于该工具包，Taro 核心与 CLI 的范围保持不变。

- 使用 Node.js 22.12 或 23 的项目在严格模式下会安装失败。请将本地和 CI 同步升级至 22.13 及以上的 22.x，或使用 Node.js 24 LTS。
- 使用 ESLint `^8.57.0` 和原有的 `.eslintrc` 配置。TypeScript 项目需使用 `>=4.8.4 <6.1.0`，包括 6.0.x。
- 如果项目直接依赖 `@typescript-eslint/parser` 或 `@typescript-eslint/eslint-plugin`，请将直接依赖的版本同步到 `^8.58.0`，避免解析器和插件混用不同主版本。
- pnpm 10 使用隔离安装时，如果 ESLint 8 提示找不到 `@typescript-eslint/eslint-plugin`，可在项目的 `.npmrc` 中添加 `public-hoist-pattern[]=*eslint*` 并重新安装，让 ESLint 从项目根目录解析插件。

## 三、推荐升级步骤（本地与 CI）

建议严格遵循 **“先升级 Node.js，再统一升级 Taro 依赖”** 的顺序：

### 1. 升级本地与 CI/Docker 的 Node.js 版本

- 优先升级至 **Node.js 24 LTS**。保留 20.x 时至少使用 20.19.0。保留 22.x 时核心包至少使用 22.12.0，包含 `eslint-config-taro` 的项目至少使用 22.13.0。
- 同步更新以下位置中的 Node 版本声明：
  - `.nvmrc` / `.node-version` / `volta` / `mise` 配置
  - GitHub Actions / GitLab CI / Jenkins 等流水线中的 `node-version`（例如将 `18.x` 改为 `24.x` 或 `20.19.0`）
  - Dockerfile 基础镜像（例如将 `node:18-bullseye` 替换为 `node:24-bookworm` 或 `node:20.19.0-bullseye`）
- 校验本地环境：

```bash
node -v
pnpm -v # 若使用 pnpm，Taro 仓库自身固定为 pnpm 10.0.0
```

### 2. 同步升级与 Taro 主版本配套的依赖

- 将与 Taro 主版本同步发布的核心包、平台插件、Runner 和配套工具统一升级至目标版本（包括 `babel-preset-taro`、`eslint-config-taro` 等），避免全局 CLI 与项目本地依赖版本错配；独立发版的扩展包（如 `@tarojs/test-utils-vue3`）按各自兼容范围选择版本。
- 升级前先备份当前可用的锁文件（`pnpm-lock.yaml` / `package-lock.json` / `yarn.lock`）以便回退；随后优先定向更新与目标 Runner 配套的编译器依赖（例如将 `webpack` 对齐至 4.4.0 Runner 要求的 `5.104.1`，消除沿用旧版如 `5.91.0` 产生的 peer 依赖告警）并更新锁文件。如定向更新后仍存在依赖解析冲突，再在隔离环境下清理旧锁执行干净重装，并完成完整构建与回归测试。

## 四、暂缓升级：如何安全停留在 Taro 4.3.x

如果团队当前受限于构建机、容器镜像或第三方原生依赖，暂时无法升级 Node.js 18，请按以下方式锁定 `4.3.x`：

1. **精确锁定同步发版的 Taro 依赖**：在 `package.json` 中将与 Taro 主版本同步发布的核心包、平台插件、Runner 和配套工具（包括 `babel-preset-taro`、`eslint-config-taro` 等）写为精确的 `4.3.x` 版本号（例如 `4.3.3`），**避免使用 `^4.3.0`**，防止重新解析依赖时自动拉取 `4.4.0`；独立发版的扩展包（如 `@tarojs/test-utils-vue3`）保持已验证的兼容版本。
2. **锁定锁文件与全局 CLI**：在 CI 中使用 `--frozen-lockfile` / `npm ci`，并优先使用项目本地 `npx taro` / `pnpm taro`，避免仅降级全局 `@tarojs/cli` 而项目依赖仍漂移。
3. **固定构建镜像**：保留已验证通过的 Node 18 构建镜像标签（建议带具体版本或摘要）。

## 五、常见问题与已知说明

- **为什么没有提供跳过检查的环境变量？**
  Taro 4.4.0 明确不新增 `TARO_SKIP_NODE_VERSION_CHECK` 等绕过开关，以免低版本 Node 在加载上游 ESM/Runner/原生绑定后产生隐蔽错误或损坏构建产物。
- **项目中 `@types/node` 是否需要同时升级？**
  本轮 4.4.0 不强制修改根目录与模板的 `@types/node` 依赖版本；业务项目可按自身 TypeScript 配置择机将 `@types/node` 升级至 20+。
- **Node 23 / 25 / 26 是否会被拦截？**
  CLI 不按奇偶版本号拦截。Node 23 不满足 [eslint-config-taro](#eslint-config-taro) 的安装要求，生产环境仍推荐使用 **Node 24 LTS**。
