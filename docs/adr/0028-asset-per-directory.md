# 一素材一目录：文件是权威，索引只用来查

`db.mjs:2` 那句「权威源是 assets 行的元数据」要反过来。素材会涨到几万条（视频转录尤其），而正文、整理版、提示词、评分这些人工字段今天只存在 `atlas.sqlite` 里：手改不了、搬库就丢、出一次事故就没了。ADR 0003/0004 当时选 sqlite 是对的（那时素材量小、要的是查询快），现在缺的是**人能在资源管理器里看见并修改自己录进去的东西**。

管理架构 §4.1A 已经写好了目标布局（`items/<id>/`、库根 `metadata.json`、`index/`、`backup/`）和四条硬约束（I3 名字只由 id 决定、I5 清空索引可重建、I9 临时→fsync→原子替换、I10 库级锁）。这次是把实现掰回文档，不是发明新格式。

## 决定

1. **一条素材 = `<library>/items/<ID>/`**。里面：原图（保留原文件名）、`thumb.webp`（派生值，可重建）、`metadata.json`（结构化字段，权威）、长文本各自一个文件：`body.md`、`body.clean.md`、`prompt.md`、`prompt.decomposed.md`、`desc.md`；多帧素材的其余帧在 `frames/`。
2. **`metadata.json` 的键名就是 `assets` 表的列名**，一条记录平铺，不嵌套；写回时**合并未知字段**（读进来不认识的键原样写回），加字段不用改代码。
3. **sqlite 降级成索引**：`assets` 行、`collections` 行、FTS 都是可以整库删掉、用 `tools/reindex.mjs` 从磁盘重建的派生值。判断标准只有一句：删掉 `atlas.sqlite`，人不会丢东西。
4. **库级不可重建状态进库根 `<library>/metadata.json`**：集合树与顺序、计数器 `lastId`、监控对象与水位、`schemaVersion`。LLM 提供商配置含密钥**不**进库（它属于这台机器，和 `.local/` 的登录态同理）。
5. **回收站 = `<library>/.trash/<ID>/`**（移入/移出目录），写入暂存 = `<library>/.incoming/<ID>/`（整个目录写完再 `rename`）。判据：**目录存在 = 素材存在**。
6. **目录名只由 id 决定，永不按集合分目录**——集合是软归属，换集合不该搬目录（I3）。
7. **兼容读**：老布局（`uploads/<id>/`、`gallery/{bili,mj}/…`、`thumbs/<id>#<n>.webp`、库外绝对路径的 Eagle 素材）继续按老路径读；**所有新写入一律进 `items/`**。等迁移工具把那台机器的 3 万条搬完，再删老分支。
8. **集合写穿**：建/改名/删/排序除了改索引，同时写库根 `metadata.json`，所以换台机器打开同一个库，集合还在。

## 明确不做的

- 不把 `atlas.sqlite` 搬进 `index/`：搬它要连带改 `library-guard` 的副本告警、`library-move` 的搬迁逻辑和测试夹具，收益只是目录好看一眼。**待办**，不是这次的取舍。
- 不做 `fs.watch` 自动重扫：Windows + 同步盘漏事件是常态。改成启动扫一次 + 网页「重建索引」。
- 不做多进程写锁：沿用 ADR 0027 已有的 `.atlas-lock.json`。
- 不顺手改前端：`/api/assets`、`/api/thumb/:id?frame=N` 契约不变，前端 0 处硬编码库内路径。

## 代价与边界

- 每条素材多出 1 个 `metadata.json` + 最多 5 个 md 文件；放同步盘的话小文件数从 9.5 万升到 20 万级，OneDrive 同步会明显变慢——库放本机、`robocopy` 镜像，是 ADR 0027 之后的事。
- 双写窗口：先写文件、再更新索引。索引落后用 reindex 修；反过来（先索引后文件）会造出"库里有、盘上没有"的素材，不做。
- 全量扫 5 万目录的耗时没实测，第一批做完要测（验收项）。
- `docs/素材本地存储方案.md` 整篇（sqlite 权威 + `eagle-export/` 离线包）作废，不再重写，指向本 ADR。
- 老 `thumbs/`、`uploads/`、`gallery/` 三个根在迁移完成前继续存在，同一份代码里两套取图分支并存。
