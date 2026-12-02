# 多机共用一个库：库放同步盘，路径存相对，机器私有的东西不进库

库里 3 万条素材的人工字段（标签、集合、评分、正文整理、提示词拆解）补不回来，所以「换台电脑就看不到自己的库」不能靠每次手动拷。现在的做法：**库目录本身放在 OneDrive 同步文件夹里，两台机器各在自己仓库根做一次目录联接指过去**，于是 server、十几个 `tools/*.mjs`、2 个 python 采集器全部不用改（它们都只认 `<repo>/library`）。

## 四个取舍

1. **`origin.path` 落库存相对库目录的路径，读时拼回绝对**。原来 3.2 万条素材存的是 `E:\...\library\gallery`，换盘、换机器就全失效——这库已经搬过一次（OneDrive → E:），不会是最后一次。换算只在 `server/db.mjs` 的 `encode`/`decode` 里做，库外的绝对路径（Eagle 库 `E:\学龙.library`）原样保留，`scan` 照旧。
2. **登录态、浏览器档案、库快照放机器私有的 `.local/`**，不进同步盘。Playwright 的 profile 同时只能被一个 Chrome 占用，让两份在云上合并会把登录态弄坏；三台机器共用一个 `bili-cookies.txt` 同理。`.local/` 已进 `.gitignore`。
3. **只允许单写者**。SQLite 是 WAL 模式，同步盘上没有跨机器的文件锁——两台机器同时开服务，OneDrive 会给出一份 `atlas (1).sqlite` 或副本，一方的改动就静默没了。这道防线只能靠纪律，代码只能做到「发现不对劲就大声说」：启动时（a）用 `VACUUM INTO` 拍一份当天快照到 `.local/backups/`（留 5 份），（b）扫库目录里 `atlas*.sqlite` 之外的副本并告警，（c）写一个跟着库走的 `.atlas-lock.json`，看到别的主机名在 24 小时内开过就告警。
4. **库放 OneDrive 而不是别的同步盘**：只有它在两台机器上都已经登录、且能按文件夹设「始终保留在此设备」。

## 落在哪

- `server/db.mjs`：`toStoredPath` / `toRuntimePath` + `encode`/`decode` 两处换算，`openDb` 记住库目录。
- `server/library-guard.mjs`（新）：快照、冲突副本告警、跨机锁；在 `server/index.mjs` 启动时调用，`NODE_TEST_CONTEXT` 下整段跳过（测试起的是临时库，不该往本机 `.local` 写东西）。
- `server/index.mjs` / `server/api.mjs` / `tools/favorites/collect/*.py`：cookie 与 Playwright 档案改指 `.local/`（`PRIVATE_DIR` 可覆盖）。
- `tools/library-move.mjs`（新）：搬库的一次性工具——robocopy 拷文件（跳过私有物）→ 把目标库的 `origin.path` 改成相对 → 自检「首帧文件是否都在 → 还剩几条绝对路径」。
- 搬完在仓库根做联接：`mklink /J "<repo>\library" "<同步目录>"`。联接是本地透明别名，同步的是真实目录。

## 已知边界

- 同时开两台机器的服务仍然会丢改动，告警不阻止启动（同步有延迟，挡住正常启动代价更大）。真要同时用，得改成一台跑服务、另一台走局域网访问，那是另一套方案。
- OneDrive 开了按需同步：库文件夹必须设成「始终保留在此设备」，并且永远不要对它跑「释放空间」，否则服务读图会一边读一边下载，离线时整库打不开。
- 首次上传 9.4GB / 9.5 万个小文件，同步要跑很久；`thumbs/` 会随着浏览不断新增（可重建的缓存，跟着同步只是为了省一遍生成）。
- 库快照保 5 份、一天一份，能救「库被写坏」，救不了「两台机器同时写」——那两种坏法不一样。
- OneDrive 的历史版本对 `.sqlite` 意义有限：它是单文件、还在 WAL 上，冲突时给的是副本而不是可对的版本。
