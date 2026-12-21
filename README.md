# Atlas 素材库

本地个人素材库：静态前端 + 本地服务端（Node 24，`node:sqlite`，唯一依赖 `sharp`）。素材按「一素材一目录」存在 `library/items/<ID>/`（见 `docs/adr/0028-asset-per-directory.md`），`library/atlas.sqlite` 只是可重建的索引。外部素材库（Eagle 等）一律显式配置路径后只读导入，不复制字节。

## 运行

```bash
npm install        # 只装 sharp（缩略图生成用）
npm start          # http://127.0.0.1:7788
run.bat            # 双击 = 重启：先结束本仓库已在跑的实例，再起服务并打开浏览器
npm test           # 后端接口与存储的 179 个用例
npm run reindex    # 只凭 library/items/ 重建索引（索引坏了或手改了文件就跑这个）
EAGLE_LIB=<Eagle 库路径> npm run scan   # 只读扫一遍 Eagle 库导进库
GALLERY_DB=<提示词生图集>/gallery.db node tools/import-prompts.mjs            # 导入提示词生图集
GALLERY_DB=<提示词生图集>/gallery.db node tools/import-prompts.mjs --dry-run  # 只统计不写库
MJ_ROOT=<MJ 仓库路径> node tools/import-mj.mjs                 # 导入 MJ 工作台的社区样本与自建素材，图片一并复制进库
MJ_ROOT=<MJ 仓库路径> node tools/import-mj.mjs --dry-run       # 只统计；对账清单写到 reports/
BILI_ROOT=<转录产物目录> node tools/import-bili.mjs             # 导入视频转录（CSV 全集 + 产物补正文）；重跑只补这一列
BILI_ROOT=<转录产物目录> node tools/import-bili.mjs --dry-run   # 只统计
node tools/fill-published.mjs --write    # 用平台接口补缺失的「发布时间」（目前只做 B站，只补空、不覆盖）
node tools/fetch-xhs-dates.mjs           # 老工具：只给库里已有小红书素材补发布时间（现由 tools/favorites 覆盖）
node tools/fill-published.mjs --from-jsonl reports/xhs-dates-<日期>.jsonl --write  # 把采集到的日期写库（只补空）
#   抖音缺失的发布时间用采集仓库（bilibili-subtitle-fetch）的 Playwright 读详情页「发布时间」，同样落 JSONL 再 --from-jsonl
npm run sync:fav -- login                # 收藏夹同步（小红书/抖音）：首次扫码（登录态存 .local/xhs-cookies.txt）
npm run sync:fav -- all                  # 以后日常：无头采快照 + 按 origin.id 幂等入「视频转录」（见 tools/favorites/README.md）
npm run sync:fav -- sync --no-details    # 只要元数据、不开详情页（快，且不容易撞验证码）
npm run sync:fav -- sync --dry-run --limit 5   # 冒烟：只处理 5 条，不写库
npm run sync:fav -- sync --gap 4000      # 撞到验证码时放慢；只补还没正文的，跑几次会自己收敛
npm run sync:fav -- sync --backfill     # 补历史字段：只填空、不动 updatedAt（排序不被刷）
node tools/import-bili.mjs --no-download # 完全离线，只挂本地已有封面
node tools/tag-bili.mjs --source llm --only-missing D --dry-run --limit 100   # 只补「内容形态」轴：先看 100 条样本
node tools/tag-bili.mjs --source llm --only-missing D --write --resume .tmp/form-progress.jsonl --dump .tmp/form-dump.jsonl  # 实写；--restore <dump> 回滚
node tools/tag-bili.mjs --only-missing D --free --dry-run --dump .tmp/form-free.jsonl   # 词表不够用时：池外自由命名（只落 dump）
node tools/tag-bili.mjs --apply-dump .tmp/form-apply.jsonl --write                      # 按人工过目的映射只并 D 落库（见 ADR 0012）
npm run tags:audit                       # 打标池体检：池覆盖率 / 池外标签（只读）
npm run tags:audit -- --collection "AI 生图参考"
cp .env.example .env                     # 填 LLM 三项（打标用，见下）
npm run collect:mj                       # 采集 → 打标 → 导入（一条命令）
npm run collect:mj -- --pages 1          # 只抓 1 页（冒烟）
npm run collect:mj -- --skip-tag         # 没配 LLM 时跳过打标
```

采集的工作区在 `library/mj-workspace/`（快照 + 图片暂存），导入时图片进各自的素材目录 `library/items/<ID>/`（多帧素材的第 0 帧在根、其余进 `frames/`）。窗口外的旧样本留在库里不动。

收藏夹同步是独立的可复用工具，在 `tools/favorites/`（自带说明书 `tools/favorites/README.md`）：`albums.json` 声明「哪个收藏夹 → 进哪个集合」，采集器在浏览器里截站点自己的列表接口响应落快照（抖音则直接读采集仓库的收藏产物），`sync.mjs` 只读快照做幂等入库。加一个收藏夹 = 加一条配置。

**来源监控**（侧栏「来源监控」）：盯一个 **B站 UP 主空间**、一个**收藏夹**（B站 / 小红书 / 抖音），或 **Midjourney 探索榜**，服务端按间隔把新内容导进素材库。收藏夹从 `tools/favorites/albums.json` 里选（加一个收藏夹仍然是加一条配置）。UP 主空间首次会导历史投稿、之后只导水位之后的新视频；收藏夹按「库里有没有这个条目」判增，只给还没入过库的开详情页（每轮上限 50，超出的标 `index-only`）。榜单只有一个，集合写死 `MJ 社区样本`，一轮跑「采集 → 打标 → 只导样本」，已经在库的作业连图都不再重下（建议每 24 小时一轮，参考 `npm run collect:mj` 的手动等价入口）。B站 空间要 `.local/bili-cookies.txt`（`npm run sync:fav -- login --platform bilibili`）；小红书收藏夹要 `.local/xhs-cookies.txt`，巡检时会起一次 headless Chrome 采集；抖音收藏夹读采集仓库的产物（那份产物要你手动开着 Chrome 跑一次采集，所以抖音这条是半自动）；榜单不要登录态。服务关了就停，不装系统计划任务。命令行等价入口：`npm run watch:once -- --all`（见 `docs/adr/0017-watch-up-space.md`、`0021-watch-favorites.md`、`0022-watch-mj-board.md`）。

**插件**（见 `docs/adr/0031-plugin-system.md`）：`plugins/<id>/` 一个目录就是一个插件——`plugin.json`（`id` 必须等于目录名、`apiVersion: 1`、`main`、可选 `ui`）加一个默认导出 `activate(ctx)` 的入口，返回 `{ routes, ui }`。插件路由是 `/api/plugins/<id>/p/<path>`；`ctx` 只有 `{ id, dir, dataDir, libraryDir, privateDir, log }`，**没有数据库句柄**，数据写 `.local/plugins/<id>/`。装、卸在「设置 → 插件」里（选一个文件夹，装前先给你看文件清单），**装完要重启服务才生效**；卸载只删代码、数据留着。样板是 `plugins/tag-audit/`，就是 `npm run tags:audit` 的图形版。

打标需要 `.env` 里的 `MJ_DECOMPOSE_BASE_URL / API_KEY / MODEL`（OpenAI 兼容接口，变量名沿用上游），
词表来自 `pools/mj.json`（唯一真源，见 `docs/tagging-pools.md`）。

端口被占：`PORT=7789 npm start`。库目录默认 `./library`（一素材一目录：`items/<ID>/` + 可重建的 `atlas.sqlite` 索引），换位置用 `LIB_DIR`；池目录用 `POOLS_DIR`（默认 `./pools`）。登录态、浏览器档案、库快照在机器私有的 `.local/`（`PRIVATE_DIR` 可改），**不要**放进同步盘。

**外部数据源必须显式配置**（项目不自带任何一个，也不再有指向本机其它目录的默认值）：`EAGLE_LIB`（Eagle 库，只读导入）、`BILI_ROOT`（B站转录产物）、`MJ_ROOT`（Midjourney 仓库）、`GALLERY_DB`（提示词生图集）、`DOUYIN_FAVORITES`（抖音收藏产物）。不配置就禁用对应功能，并在报错里说明怎么配——见 `.env.example`。

**两台电脑共用一个库**（见 `docs/adr/0027-shared-library-on-onedrive.md`）：把库目录放进 OneDrive，每台机器在仓库根做一次目录联接指过去，然后只在一台上开着服务。

```bat
node tools/library-move.mjs --to "%OneDrive%\Atlas-library" --apply   :: 拷库 + 把 origin.path 改成相对 + 自检
mklink /J "<本仓库>\library" "%OneDrive%\Atlas-library"                :: 每台机器各做一次
```

库里记的是相对路径，所以库可以整体搬家；但 SQLite 在同步盘上没有跨机锁——**两台机器同时开服务会丢改动**。服务启动时会把数据库快照到 `.local/backups/`，并在发现同步冲突副本或另一台机器的锁时告警。库文件夹要在 OneDrive 里设成「始终保留在此设备」，别对它用「释放空间」。

不能用 `file://` 直接打开页面：数据在服务端。服务没起时页面会显示"本地服务未启动"。

## 结构

- `server/`：`db.mjs`（唯一的 SQLite 写入口）· `assetdir.mjs`（一素材一目录：写文件、原子落盘、回收站）· `reindex.mjs`（只凭磁盘重建索引）· `pools.mjs`（打标池加载与写入裁决）· `scan.mjs`（Eagle 导入）· `thumbs.mjs`（缩略图派生）· `tidy.mjs`（正文整理）· `api.mjs`（REST）· `index.mjs`（静态 + 启动）· `seed.mjs`（样本素材）
- `tools/reindex.mjs`：重建索引（文件是权威，索引可删可重建）；`tools/migrate-legacy.mjs`：把老布局素材搬进 `items/`；`tools/adopt-library.mjs`：从另一个库整批搬过来
- `pools/`：集合 → 打标池（`pools.json` 清单 + 每池一个 JSON）；`docs/tagging-pools.md` 是契约
- `js/store.js`：前端唯一数据访问层，同步 API + 后台 HTTP 写入，失败回滚
- `js/settings.js`：设置弹层（左菜单 / 右内容；LLM 提供商，密钥只存本机、接口打码）
- `tools/tags-audit.mjs`：池覆盖率与池外标签体检（只读)；`plugins/tag-audit/` 是它的样板插件
- `server/plugins.mjs` + `js/plugins.js` + `plugins/`：插件系统（装载 / 路由 / 装卸 / 界面入口）与样板插件；契约见 `docs/adr/0031-plugin-system.md`
- `server/library-guard.mjs` + `tools/library-move.mjs`：库放同步盘时的防护（快照 / 冲突副本 / 跨机锁）与搬库工具
- `tools/favorites/`：收藏夹同步（小红书 + 抖音；`cli.mjs` 入口 · `sync.mjs` 平台无关导入 · `platforms/` 平台差异 · `albums.json` 配置 · 自带 README）
- `docs/adr/0004-server-backed-library.md`：为什么从浏览器 IndexedDB 改成服务端（取代 ADR 0003）
- `docs/adr/0016-xhs-album-sync.md`：小红书专辑同步为什么必须走浏览器截接口（附 406/-104 的实测证据）
- `docs/adr/0017-watch-up-space.md` / `0021-watch-favorites.md` / `0022-watch-mj-board.md`：来源监控为什么在服务端定时、为什么空间用水位而收藏夹/榜单用 origin.id 判增、榜单为什么算巡检的一步
- `docs/adr/0031-plugin-system.md`：插件为什么全信任、为什么只给两个贡献点、为什么不热重载、为什么不用 zip
- `CONTEXT.md`：词表；`docs/`：素材管理架构与治理方案
