# 构建和验证超星学习通插件

兼容版 0.5.11 需要 [FduNav Desktop 的临时网页会话扩展](https://github.com/CPJiNan/FduNav-Desktop/pull/99)，已合入上游 [`738fdef`](https://github.com/CPJiNan/FduNav-Desktop/commit/738fdef88303783b8e87e91f1466254ce4ca3368)。原生版 1.0.2 需要 [API 2 宿主](https://github.com/CPJiNan/FduNav-Desktop/commit/a0cf5b9c84eb1496228cb07e8c796feef3606d0c)。两个产物共用 ID，安装前核对宿主和版本。

## 只验证原生版

1. 将 `FDUNAV_SDK` 和 `FDUNAV_HOST` 指向已构建的 API 2 宿主源码。运行 `npm run package:api2`，只检查原生入口与其依赖，生成 `package-api2.zip` 和 `deliveries/build-api2.json`。
2. 运行 `npm run test:boot:api2`。隐藏的 Electron 窗口从 ZIP 加载实际页面，在模拟父框架中逐项延迟或丢弃握手、路由、授权和首次请求。需要对照旧包时，可将 `CHAOXING_BOOT_ZIP` 指向其绝对路径。
3. 运行 `npm run test:ui:api2` 和 `npm run test:host:api2`，分别验证页面交互和真实宿主的隔离安装流程。设置 `FDUNAV_TEST_BOOT=1` 再运行宿主测试，可将首次授权的响应延迟至重读成功后，检查旧响应不再触发额外操作。
4. 取消 `FDUNAV_TEST_BOOT`，将 `FDUNAV_TEST_PREVIOUS` 指向 1.0.1 的 ZIP，再执行宿主测试验证升级。旧包仅用于测试，不会被修改。

## 双入口与后台

[main.ts](src/main.ts) 使用 `connectPlugin` 和后台操作页，同源页面通过会话存储传递一次性凭据。[native.ts](src/native.ts) 使用 `connect` 和插件内部事件授权，[backend.ts](src/backend.ts) 只接受有效期内尚未消费的凭据。原生后台把宿主路由中的随机窗口标识用于区分切换页面和宿主重载，标识不包含账号或会话凭据。更换窗口时销毁旧控制器。账号切换时页面立即清空数据，收到后台就绪通知后再读取。

[services.ts](src/services.ts) 将 API 2 服务的 `Result` 转换成控制器需要的接口。[commands.ts](src/commands.ts) 负责命令与进度版本，[updates.ts](src/updates.ts) 合并重复的恢复请求，失联时最多三次重读状态，不重放操作。[controller.ts](src/controller.ts) 管理登录、同步及缓存。课程查询共享同一登录期间的限速队列，原生后台使用进程内计时器，兼容版额外使用浏览器 Worker。

## 临时网页会话 API

学习通保留 API 1 的清单、独立内存会话和后台操作页。用户在官方窗口登录，窗口关闭后插件可以继续读取获准的课程页面。API 1 宿主在管理页显示「使用临时会话打开网页」。[API 2 基线 a0cf5b9](https://github.com/CPJiNan/FduNav-Desktop/commit/a0cf5b9c84eb1496228cb07e8c796feef3606d0c) 在插件卡片显示「页面 学习通」。域名和临时会话权限由兼容层校验，后台命令由宿主的插件进程转发。仅修改清单版本会使权限和操作声明失效。

### 权限和调用顺序

[插件清单](plugin.json) 在 `accessPermissions` 中声明 `browser`、`browser-session` 和 `net`。宿主只允许访问 `hostPermissions` 和窗口的 `allowedOrigins` 共同授权的具体 HTTPS 源。会话绑定当前插件、父窗口和账号，不能复用带 `auth` 的宿主身份窗口。Cookie 由宿主管理，不交给插件。

| 调用 | 行为 |
| --- | --- |
| `browser.open({url, allowedOrigins})` | 打开独立登录窗口，返回的 `sessionId` 仅用于当前会话。 |
| `browser.waitForReturn(sessionId, url)` | 等待主框架以 2xx 响应到达指定的 HTTPS 源和路径。目标地址不能含查询参数或片段，实际导航中的参数和片段不参与匹配。页面已经到达时立即处理。宿主不会返回导航地址。 |
| `net.fetch({sessionId, url, requestId})` | 使用原会话查询，另需 `net` 权限。仅支持无请求体、无自定义请求头的 GET 文本查询，解压后上限为 8 MiB。超时规则与普通查询相同，可用 `net.abort(requestId)` 取消单次查询。 |
| `browser.open({sessionId, url})` | 用户选择打开原页时复用已有窗口，必要时新建窗口并取消空闲计时。不能变更授权站点或采集规则。 |
| `browser.close(sessionId)` | 取消等待或断开会话，并终止在途查询。 |

### 登录返回与会话结束

同一窗口一次只能等待一个返回地址，等待期间插件不能重新指定导航地址。4 分钟内未返回时宿主自动关闭窗口。匹配成功后，宿主销毁登录窗口和 WebContents，最小化的主窗口保持原状。声明了响应采集规则或已调用采集的会话会保留采集器，并将窗口隐藏在空白页。学习通没有使用响应采集。

[登录流程](src/controller.ts) 先检查 `browser.waitForReturn` 是否可用。返回地址匹配后，还需通过业务响应确认登录状态。[读取流程](src/reader.ts) 遇到重定向时读取状态码与宿主校验过的绝对地址 `headers.location`，逐跳核对业务路径后再请求。

收窗后连续 2 小时没有查询，宿主会回收会话。手动关闭交互窗口、销毁父窗口、切换账号或撤销授权也会终止会话。插件重新检查用户名、登录状态和登录时间，同名账号重新登录时释放旧窗口。连续缺页沿用本次登录、本学期最后一份完整结果。新会话首次同步发生缺页时，不从上次登录拼入旧作业。权限边界与生命周期由[会话回归测试](tests/session-electron.mjs)覆盖。

## 构建

使用 Node.js 24.4 或更高版本和 npm。以下示例假设已经在本插件源码目录中，并在相邻目录准备官方宿主。构建双版本需要同时包含两种入口的 SDK。

```sh
cd ..
git clone https://github.com/CPJiNan/FduNav-Desktop.git FduNav-Desktop-Chaoxing
cd FduNav-Desktop-Chaoxing
git switch --detach a0cf5b9c84eb1496228cb07e8c796feef3606d0c
npm ci
npx install-electron
npm run build
cd ..
cd FduNav-Plugin-Chaoxing
npm ci
npm test
npm run package
```

脚本同时生成 `package.zip`（兼容版）和 `package-api2.zip`（原生版）。`deliveries/build.json` 记录源码与 SDK 的 Git 提交、工作区修改状态、Node 版本、依赖锁和两个包的 SHA-256。未提交源码请独立留档，只有提交号无法还原改动。

可将 `FDUNAV_SDK` 指向自选的 API 2 宿主源码根目录。未指定时采用 `FDUNAV_HOST`，两者均为空时按 `tsconfig.json` 中的候选顺序查找。Vite 和命令行类型检查使用同一个 SDK。若要在旧宿主运行兼容性回归，同时指定新版 `FDUNAV_SDK` 和测试用的旧版 `FDUNAV_HOST`。

历史 0.5.9 发布包使用当时的插件源码和 fork SDK。如需复现，在插件目录检出发布时的源码，并在全新克隆的宿主目录中使用下列命令替换上面的 `git switch`。当前工作树含后续修复，校验值会不同。插件没有声明或使用本机助手。

```sh
git fetch https://github.com/kgwdonkey/FduNav-Desktop.git 5147b367898065b624d6a6c9e3f446c02fd7d974
git switch --detach 5147b367898065b624d6a6c9e3f446c02fd7d974
git cherry-pick --no-commit 9261c79b7dc4f049a1602e05a049b53f728c6fbc 1b154e55dcca0abeb4d1491d01dcabe633c2e126 98a95c38ca523165ed0b4204c56be4ee494e3907
```

v0.5.9 发布包 SHA-256 为 `c1b633f6e694d6429297fa290a4811b4320d3fa1e0b87dba2fe5999065533363`。

## 隔离测试

测试在 Windows 11、Electron 45 上运行。以下命令从已构建的插件目录执行，使用合成课程和通知。会话测试还需要可执行的 `openssl`。

```sh
npm run test:ui
npm run test:host
npm run test:host:api2
npm run test:session
```

- 界面测试会在 `screenshots/` 重建截图，覆盖得分与满分、已读角标、课程拒收、深色与窄屏。
- 两个安装测试分别从压缩包安装，输出实际包摘要，检查无凭据调用拒绝、切页同步、窗口销毁、会话复用、收件箱和待办去重。兼容版额外检查浏览器 Worker，原生版直接运行独立后台。
- 设置 `FDUNAV_TEST_PREVIOUS` 为历史 0.5.9 发布包或上轮 0.5.10、1.0.0 验证包的本地绝对路径，可核对升级路径。Windows 上请先停止同步、禁用旧版，再安装本地包、重新启用。官方 API 2 宿主直接覆盖运行中的包可能因旧进程占用目录报告 `EBUSY`，并且本地安装会重新要求启用。测试只在临时空白配置中启用本机构建的插件。
- `tests/ui.cjs` 的 `checkNavigation` 覆盖长课返回位置、重新筛选、异步回执、同步中对话框互斥、键盘导航与通知返回焦点。设置 `FDUNAV_SKIP_SCREENSHOTS=1` 仍会做画面尺寸和交互检查，同时保留原有截图文件。
- 会话测试包含权限检查，覆盖目标站点、通配授权、宿主身份隔离、GET 限制与响应头。测试使用本地 HTTPS 服务及临时证书。断流、域名拒绝、取消与超时均为测试场景。
- 单独设置 `FDUNAV_PERMISSION_SHOT=1` 运行 `npm run test:host` 可核实清单含 `browser-session`，并检查对应宿主版本的插件卡片标签。常规安装回归前请取消该变量。
- `npm run test:compat -- dist dist-api2` 使用测试宿主检查两种清单和入口。可追加其他插件目录。

0.5.9 的批量知识点查询在合成数据上验证。实际服务可能拒绝请求或省略字段。插件保留无法核实的未知状态。不要将真实课程页面、通知正文、登录数据或个人缓存提交至仓库。
