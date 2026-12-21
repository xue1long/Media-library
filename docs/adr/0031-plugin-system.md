# 插件系统：全信任的代码包，只给两个贡献点

`plugins/<id>/` 一个目录就是一个插件：`plugin.json`（`id` 必须等于目录名、`apiVersion: 1`、`main`、可选 `ui`）加一个默认导出 `activate(ctx)` 的入口，返回 `{ routes, ui }` 这两个**贡献点**。核心启动时扫一遍目录、调 `activate`，把返回的路由挂到 `/api/plugins/<id>/p/…` 下；带 `ui` 的插件，它的脚本会被注入 `index.html`，自己调 `AtlasPlugins.register()` 在设置里挂一个面板。样板插件 `plugins/tag-audit/` 是 `npm run tags:audit` 的图形版。

## 被否掉的选项

1. **沙箱（子进程 + RPC + 权限声明）**。插件代码在 `node:http` 那个进程里跑，等于全权限：能读整块磁盘、能把 `.env` 里的模型密钥发出去。做隔离要子进程 + 序列化 RPC + 资源限制，工程量顶得上一个插件系统本身，而这是单机单人工具，收益近乎零。代价写清楚：**插件代码 = 你自己的权限**。全信任下唯一诚实的补偿是安装前把文件清单交给用户看、再让点一次确认（`js/plugins.js`）；不写「危险 API 静态扫描」那种假安全——`eval`、动态 `import`、混淆一眼就绕过去了。

2. **通用钩子表**（`beforeImport` / `afterTidy` / `onAssetSaved` …）。真痛点只有一个：加一个「界面上有入口、背后有几条接口」的功能，得同时改 `server/api.mjs`、`index.html`、`js/app.js`。监控 kind（`watch.mjs` 的 `KINDS`）、导入来源（`tools/favorites/platforms/`）、LLM 处理步骤（`skill/*.md`）都已经有更简单、更贴近现场的挂点，塞进同一张钩子表只会让它们失去形状；而且没有任何插件在用之前，判断不出哪些钩子该长成什么样。

3. **热重载**。ESM 模块缓存要么 cache-busting query 重新 `import`、要么上 `vm`/子进程，而旧实例留下的 `setInterval`、重复注册的路由、重复注入的 `<script>` 会变成最难查的那类 bug。装完提示重启（`run.bat` 本来就是重启语义），两秒的事。

4. **zip 插件包**。Node 24 的 `node:zlib` 只有 gzip/deflate，没有 ZIP 中央目录解析——上 zip 就等于加第四个依赖加一个解析器加 zip-slip 那一整类洞。改成「选一个文件夹」：前端用 `input[webkitdirectory]` 拿相对路径、逐文件 POST，零依赖，而且文件清单在上传**之前**就在本地拿到了，正好喂给上面那条「装前看一眼」。

5. **给插件一个 db 句柄**。库可能放在 OneDrive 上、跨机没有锁（ADR 0027 明说同时写会丢改动），「`db.mjs` 是唯一的 SQLite 写入口」这条约束比插件少写几行重要。插件要读库就自己开只读连接（样板插件就是这么做的），要写就自己承担后果——核心不为它的写操作背书。

6. **覆盖安装 / 卸载连数据一起删**。覆盖会静默毁掉手改过的插件文件，跟「人工字段优先于外部来源」一个道理；代码和数据分开（代码在 `plugins/`、数据在机器私有目录），卸载只删代码并提示数据路径，跟「删集合不删素材」一个道理。目标目录存在就拒装，升级走「卸载再装」两步，看得见。

## 契约

```
plugin.json   { id, name, version, apiVersion: 1, main, ui? }
index.mjs     export default function activate(ctx) { return { routes: { 'GET /x': fn }, ui: 'ui.js' } }
ctx           { id, dir, dataDir, libraryDir, privateDir, log }     dataDir = <privateDir>/plugins/<id>
              没有 db 句柄
路由          /api/plugins/<id>/p/<path>；handler 拿到的 req.url 是 /path（含查询串）
界面          ui.js 由服务端注入 index.html，调 AtlasPlugins.register({ id, title, mount(el) })
管理端点      GET /api/plugins · POST /api/plugins/install · DELETE /api/plugins/<id>
静态          /plugins/<id>/<file>，只认已装载的插件，越界路径 404
```

## 生效路径

```
启动   server/index.mjs → createPlugins(...).load() → plugins.mjs 扫目录、校验清单、import、调 activate
请求   api.mjs 在 if-chain 之前整段接管 /api/plugins/*（插件不用改核心那一串 if）
界面   serveStatic 把 ui.js 注入 index.html 的 </body> 前；js/plugins.js 管 tab 与懒挂载
安装   POST → 写 .stage-* → 校验清单与路径 → rename 进 plugins/<id>/（半路失败不留半个插件）
卸载   DELETE → 删插件目录；数据目录不动
```

- 加载失败（清单不合法、`main` 不存在、`activate` 抛错、路由格式错）只进 `errors[]`，在设置 → 插件里列为「加载失败」，**不挡服务启动**——同 `server/skills.mjs` 的先例。
- 某个插件的某个请求抛错 → 该请求 500 + 日志，不影响别的插件也不影响核心。
- 装载失败的插件不贡献路由、不注入脚本。

## 已知边界

- `apiVersion` 只有 1。核心改了 ctx 或声明格式就 +1，旧插件被拒载，而不是半死不活。
- 插件不能加侧栏导航项、不能挂卡片动作、不能注册新的监控 kind 或导入来源。这些能力等真有人需要再谈——放开就意味着核心要给它们做契约。
- 热重载不做：装卸后重启服务才生效。
- 安装只收 UTF-8 文本文件（js/json/md/css/svg），二进制资源暂不支持。
- 路由只做精确匹配，没有路径参数；要参数就从查询串自己解析。
