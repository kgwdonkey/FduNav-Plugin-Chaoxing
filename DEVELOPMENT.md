# 构建和验证超星学习通插件

0.5.9 需要 [FduNav Desktop 的临时网页会话扩展](https://github.com/CPJiNan/FduNav-Desktop/pull/99)，已合入上游 [`738fdef`](https://github.com/CPJiNan/FduNav-Desktop/commit/738fdef88303783b8e87e91f1466254ce4ca3368)。不支持 `browser-session` 权限的宿主会拒绝安装。不要通过删除清单权限安装。

## 临时网页会话 API

学习通使用宿主 API 1 的独立内存会话。用户在官方窗口登录，窗口关闭后插件可以继续读取获准的课程页面。插件管理页将 `browser-session` 显示为「使用临时会话打开网页」。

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

收窗后连续 2 小时没有查询，宿主会回收会话。手动关闭交互窗口、销毁父窗口、切换账号或撤销授权也会终止会话。权限边界与生命周期由[会话回归测试](tests/session-electron.mjs)覆盖。

## 构建

使用 Node.js 24.4 或更高版本和 npm。宿主源码目录须命名为 `FduNav-Desktop-Chaoxing`，与 `FduNav-Plugin-Chaoxing` 并排放置。以下命令在空的父目录中运行。宿主提交固定在本次测试使用的版本。

```sh
git clone https://github.com/CPJiNan/FduNav-Desktop.git FduNav-Desktop-Chaoxing
cd FduNav-Desktop-Chaoxing
git switch --detach 738fdef88303783b8e87e91f1466254ce4ca3368
npm ci
npx install-electron
npm run build
cd ..
git clone https://github.com/kgwdonkey/FduNav-Plugin-Chaoxing.git
cd FduNav-Plugin-Chaoxing
npm ci
npm test
npm run package
```

安装时选择 `package.zip`。仓库的源码压缩包用于开发。插件的 Vite 和 TypeScript 配置直接引用相邻宿主的 SDK。上面的命令使用已包含会话扩展和市场登记的上游版本。

正式发布包沿用开发时的 fork SDK。在全新克隆的宿主目录中，如需复现同一份包，使用下列命令替换上面的 `git switch`，再执行后续构建。两个 SDK 的接口集合不同，因而打包校验值不同。插件没有声明或使用本机助手。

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
npm run test:session
```

- 界面测试会在 `screenshots/` 重建截图，覆盖得分与满分、已读角标、课程拒收、深色与窄屏。
- 安装测试在临时目录导入插件，检查窗口销毁、会话复用、打包的 Worker、收件箱和待办去重。
- 会话测试包含权限检查，覆盖目标站点、通配授权、宿主身份隔离、GET 限制与响应头。测试使用本地 HTTPS 服务及临时证书。断流、域名拒绝、取消与超时均为测试场景。
- 单独设置 `FDUNAV_PERMISSION_SHOT=1` 运行 `npm run test:host` 可核实「使用临时会话打开网页」完整可见并生成权限截图。常规安装回归前请取消该变量。
- `npm run test:compat -- <插件目录>` 检查其他插件的清单、入口和部分服务路由。可传入多个目录。环境变量 `FDUNAV_HOST` 只用于切换安装、会话和兼容测试的宿主，构建仍使用同级目录。

0.5.9 的批量知识点查询在合成数据上验证。实际服务可能拒绝请求或省略字段。插件保留无法核实的未知状态。不要将真实课程页面、通知正文、登录数据或个人缓存提交至仓库。
