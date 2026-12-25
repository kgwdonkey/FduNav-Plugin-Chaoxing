# 构建和验证超星学习通插件

0.5.9 需要 [FduNav Desktop 的临时网页会话扩展](https://github.com/CPJiNan/FduNav-Desktop/pull/99)。宿主需提供 API 1 的 `browser-session` 权限、`browser.waitForReturn`、带 `sessionId` 的 `net.fetch` 和 `browser.open`。不支持该权限的宿主会拒绝安装。不要通过删除清单权限安装。

## 构建

使用 Node.js 24.4 或更高版本和 npm。宿主源码目录须命名为 `FduNav-Desktop-Chaoxing`，与 `FduNav-Plugin-Chaoxing` 并排放置。以下命令在空的父目录中运行。宿主提交固定在本次测试使用的版本。

```sh
git clone https://github.com/kgwdonkey/FduNav-Desktop.git FduNav-Desktop-Chaoxing
cd FduNav-Desktop-Chaoxing
git switch --detach 1b154e55dcca0abeb4d1491d01dcabe633c2e126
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

安装时选择 `package.zip`。仓库的源码压缩包用于开发。插件的 Vite 和 TypeScript 配置直接引用相邻宿主的 SDK。上面的命令使用上游 main 加会话扩展和市场登记，适合验证独立宿主改动。

正式发布包沿用开发时的 fork SDK。在全新克隆的宿主目录中，如需复现同一份包，使用下列命令替换上面的 `git switch`，再执行后续构建。两个 SDK 的接口集合不同，因而打包校验值不同。插件没有声明或使用本机助手。

```sh
git switch --detach 5147b367898065b624d6a6c9e3f446c02fd7d974
git cherry-pick --no-commit 9261c79b7dc4f049a1602e05a049b53f728c6fbc 1b154e55dcca0abeb4d1491d01dcabe633c2e126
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
