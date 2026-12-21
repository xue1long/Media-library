// 样板插件：把 tools/tags-audit.mjs 的只读体检挂成一条路由 + 一个设置面板（ADR 0031）。
// 只读：插件自己用只读连接开库，核心不给 db 句柄——库可能落在同步盘，多一个写入口出事分不清是谁。
import path from 'node:path';
import { auditTags } from '../../tools/tags-audit.mjs';
import { sendJson } from '../../server/plugins.mjs';

export default function activate(ctx) {
  return {
    routes: {
      // 插件看到的是自己的小路由：req.url 已经是 /audit（含查询串）。
      'GET /audit': (req, res) => {
        const collection = new URL(req.url, 'http://127.0.0.1').searchParams.get('collection') || '';
        let report;
        try {
          report = auditTags({ dbFile: path.join(ctx.libraryDir, 'atlas.sqlite'), collection });
        } catch (err) {
          return sendJson(res, { error: String((err && err.message) || err) }, 500);
        }
        sendJson(res, report);
      }
    }
  };
}
