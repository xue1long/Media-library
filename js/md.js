// 详情里的结构文本：拆解版 / 整理版是 LLM 产出的一版 Markdown，
// 这里只认这两份输出契约用到的那几样（## 小节、- 要点、**粗体**、空行分段），不引依赖。
// shortcut: 不支持表格、链接、有序列表、嵌套层级，契约一变就得改这里。
(function () {
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function inline(s) {
    return esc(s).replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  }

  function toHTML(text) {
    var lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
    var out = [];
    var para = [];
    var inList = false;

    function flushPara() {
      if (!para.length) return;
      out.push('<p>' + para.map(inline).join('<br>') + '</p>');
      para = [];
    }
    function closeList() {
      if (!inList) return;
      out.push('</ul>');
      inList = false;
    }

    lines.forEach(function (line) {
      var h = /^\s{0,3}#{1,6}\s+(.*)$/.exec(line);
      var li = /^\s*[-*+]\s+(.*)$/.exec(line);
      if (h) {
        flushPara(); closeList();
        out.push('<h3>' + inline(h[1]) + '</h3>');
      } else if (li) {
        flushPara();
        if (!inList) { out.push('<ul>'); inList = true; }
        out.push('<li>' + inline(li[1]) + '</li>');
      } else if (!line.trim()) {
        flushPara(); closeList();
      } else {
        closeList();
        para.push(line.replace(/^\s{0,3}#{1,6}\s*/, '').trim());
      }
    });
    flushPara(); closeList();
    return out.join('');
  }

  window.AtlasMd = { toHTML: toHTML };
})();
