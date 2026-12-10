/* =========================================================================
 * 课表截图 → 事件（按坐标还原网格，纯计算，不碰 DOM）
 * -------------------------------------------------------------------------
 * 为什么需要单独一个模块：
 *   聊天截图是「一行一件事」，按行读就行。课表是二维网格 ——
 *   日期在顶部星期行，时间在左侧节次列，课程名在彩色块里，
 *   中间那片文字本身没有日期也没有钟点。只按行读文本，
 *   必然把三列课揉成一条，还会把「返回本周」按钮当成事件。
 *
 * 做法：
 *   ① 用星期表头（周一…周日）和它下面那行「11-02…11-08」定出 7 列，列宽取相邻中点；
 *   ② 用左侧的节次数字（1…10）拟合出每一节的行高与行中心；
 *   ③ 用左侧的时间文字（08:00 / 08:45）给每一节补上开始、结束时间；
 *   ④ 沿每列中心线扫描像素，色块（非白、有饱和度）连成一段就是一个课程块，
 *      段的上下边界决定它跨了第几节到第几节；
 *   ⑤ 把落在块内的词按行拼成课程名，按关键词猜分类。
 *
 * 输入里的 image 必须是「彩色原样」的像素（不能是灰度增强过的），
 * 否则色块和文字一起被拉平，第 ④ 步会全部失效。
 * ========================================================================= */

(function (root) {
  'use strict';

  var WEEK_CHAR = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '日': 0, '天': 0 };

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function ymd(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }

  /* 全角数字、全角冒号、全角横线统一成半角 */
  function normalize(str) {
    return String(str == null ? '' : str)
      .replace(/[\uFF10-\uFF19]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); })
      .replace(/[\uFF1A]/g, ':')
      .replace(/[\uFF0D\u2014\u2013\u2212]/g, '-')
      .replace(/[\u3000]/g, ' ')
      .replace(/\s+/g, '')
      .trim();
  }

  function isCjk(ch) {
    return /[\u3400-\u9fbf]/.test(ch || '');
  }

  /* ---------- ① 列：星期表头 + 日期行 ---------- */

  /* Tesseract 有时把「周四」切成「周」「四」两个词，把「11-02」切成「11」「-02」。
   * 表头和日期行必须整体匹配，所以先在同一行上把这类碎片拼回去。
   * 只拼「拼起来像星期或日期」的碎片，课程名不会被误并。 */
  function coalesce(list) {
    var sorted = list.slice().sort(function (a, b) {
      var ya = (a.y0 + a.y1) / 2, yb = (b.y0 + b.y1) / 2;
      if (Math.abs(ya - yb) > 6) return ya - yb;
      return a.x0 - b.x0;
    });
    var out = [];
    for (var i = 0; i < sorted.length; i++) {
      var cur = {
        t: sorted[i].t, x0: sorted[i].x0, y0: sorted[i].y0,
        x1: sorted[i].x1, y1: sorted[i].y1, c: sorted[i].c
      };
      while (i + 1 < sorted.length) {
        var nx = sorted[i + 1];
        var ya2 = (cur.y0 + cur.y1) / 2, yb2 = (nx.y0 + nx.y1) / 2;
        if (Math.abs(ya2 - yb2) > Math.max(8, (cur.y1 - cur.y0) * 0.6)) break;
        var h = Math.max(8, cur.y1 - cur.y0);
        var gap = nx.x0 - cur.x1;
        if (gap > h * 0.6 || gap < -h * 0.5) break;
        var merged = normalize(cur.t) + normalize(nx.t);
        var useful =
          /^(?:周|星期|礼拜)[一二三四五六日天]$/.test(merged) ||
          /^\d{1,2}[-/.]\d{1,2}$/.test(merged) ||
          /^(?:周|星期|礼拜)$/.test(merged) ||
          /^\d{1,2}[-/.]$/.test(merged);
        if (!useful) break;
        cur.t = merged;
        cur.x1 = Math.max(cur.x1, nx.x1);
        cur.y1 = Math.max(cur.y1, nx.y1);
        cur.y0 = Math.min(cur.y0, nx.y0);
        i++;
      }
      out.push(cur);
    }
    return out;
  }

  function findColumns(words, W, H) {
    var dates = [];
    var weeks = [];

    for (var i = 0; i < words.length; i++) {
      var w = words[i];
      var t = normalize(w.t);
      var mDate = t.match(/^(\d{1,2})[-/.](\d{1,2})$/);
      if (mDate) {
        dates.push({ x: (w.x0 + w.x1) / 2, y: (w.y0 + w.y1) / 2, mo: +mDate[1], day: +mDate[2], t: t });
        continue;
      }
      var mWeek = t.match(/^(?:周|星期|礼拜)([一二三四五六日天])$/);
      if (mWeek) {
        weeks.push({ x: (w.x0 + w.x1) / 2, y: (w.y0 + w.y1) / 2, wd: WEEK_CHAR[mWeek[1]], t: t });
      }
    }

    if (dates.length < 4 && weeks.length < 4) return null;

    // 同一行的才算表头：用出现最多的 y 聚类
    function clusterY(list, tol) {
      var best = null;
      for (var a = 0; a < list.length; a++) {
        var group = list.filter(function (v) { return Math.abs(v.y - list[a].y) <= tol; });
        if (!best || group.length > best.length) best = group;
      }
      return best || [];
    }

    var tol = Math.max(8, H * 0.012);
    var dateRow = clusterY(dates, tol);
    var weekRow = clusterY(weeks, tol);

    // 日期行更可靠（周一…周日 偶尔会被认成「周晶」「@Am」），优先用它
    var cols = [];
    if (dateRow.length >= 5) {
      dateRow.sort(function (a, b) { return a.x - b.x; });
      dateRow.forEach(function (d) {
        cols.push({ x: d.x, mo: d.mo, day: d.day, wd: null, y: d.y });
      });
      // 用星期表头补上 wd，供没有日期时兜底
      weekRow.forEach(function (w) {
        var bestCol = null;
        cols.forEach(function (c) { if (!bestCol || Math.abs(c.x - w.x) < Math.abs(bestCol.x - w.x)) bestCol = c; });
        if (bestCol && Math.abs(bestCol.x - w.x) < H * 0.05 && bestCol.wd == null) bestCol.wd = w.wd;
      });
    } else if (weekRow.length >= 5) {
      weekRow.sort(function (a, b) { return a.x - b.x; });
      weekRow.forEach(function (w) { cols.push({ x: w.x, mo: 0, day: 0, wd: w.wd, y: w.y }); });
    } else {
      return null;
    }

    cols.sort(function (a, b) { return a.x - b.x; });
    if (cols.length < 4) return null;

    // 列边界取相邻中心的中点，两边各外扩半个列宽
    var gap = (cols[cols.length - 1].x - cols[0].x) / (cols.length - 1);
    cols.forEach(function (c, i) {
      c.left = i === 0 ? c.x - gap / 2 : (cols[i - 1].x + c.x) / 2;
      c.right = i === cols.length - 1 ? c.x + gap / 2 : (c.x + cols[i + 1].x) / 2;
    });

    var headerBottom = Math.max.apply(null, cols.map(function (c) { return c.y; })) + tol;
    return { cols: cols, headerBottom: headerBottom };
  }

  /* ---------- ② 行：左侧节次数字 ---------- */

  function findRows(words, W, H, headerBottom) {
    var marks = [];
    for (var i = 0; i < words.length; i++) {
      var w = words[i];
      if (w.y1 < headerBottom) continue;
      if (w.x1 > W * 0.17) continue;             // 只看最左侧那一列
      var t = normalize(w.t);
      var m = t.match(/^(10|[1-9])$/);
      if (!m) continue;
      marks.push({ p: +m[1], y: (w.y0 + w.y1) / 2 });
    }
    if (marks.length < 4) return null;

    // 同一节次可能被重复认出，先用中位数去重
    var byPeriod = {};
    marks.forEach(function (m) {
      (byPeriod[m.p] = byPeriod[m.p] || []).push(m.y);
    });
    var pts = Object.keys(byPeriod).map(function (p) {
      var ys = byPeriod[p].sort(function (a, b) { return a - b; });
      return { p: +p, y: ys[Math.floor(ys.length / 2)] };
    }).sort(function (a, b) { return a.p - b.p; });

    if (pts.length < 4) return null;

    // 最小二乘拟合 y = a + b*p，容忍个别节次没认出来
    var n = pts.length, sx = 0, sy = 0, sxx = 0, sxy = 0;
    pts.forEach(function (v) { sx += v.p; sy += v.y; sxx += v.p * v.p; sxy += v.p * v.y; });
    var b = (n * sxy - sx * sy) / (n * sxx - sx * sx);
    var a = (sy - b * sx) / n;
    if (!isFinite(b) || b <= 0) return null;

    var maxP = Math.max.apply(null, pts.map(function (v) { return v.p; }));
    return { a: a, b: b, maxP: maxP, periodCount: maxP };
  }

  /* ---------- ③ 时间：左侧「开始 / 结束」两行 ----------
   * 左侧每一节是三行：节次数字、开始时间、结束时间，都挤在行带上半部分
   * （数字在 0%，开始约 22%，结束约 44%，下半部分是空的）。
   * 所以先按行带归组，再按带内相对位置判断谁是开始、谁是结束。 */
  function findPeriodTimes(words, W, H, rows, headerBottom) {
    var bands = {};
    for (var i = 0; i < words.length; i++) {
      var w = words[i];
      if (w.y1 < headerBottom) continue;
      if (w.x1 > W * 0.19) continue;
      var t = normalize(w.t).replace(/\./g, ':');
      var m = t.match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
      if (!m) continue;
      var yc = (w.y0 + w.y1) / 2;
      var p = Math.floor((yc - rows.a) / rows.b);
      if (p < 1 || p > rows.maxP) continue;
      var rel = (yc - (rows.a + rows.b * p)) / rows.b;
      (bands[p] = bands[p] || []).push({ hm: pad2(+m[1]) + ':' + m[2], rel: rel });
    }

    var start = {}, end = {};
    Object.keys(bands).forEach(function (key) {
      var list = bands[key].sort(function (a, b) { return a.rel - b.rel; });
      var p = +key;
      if (list.length >= 2) {
        start[p] = list[0].hm;
        end[p] = list[1].hm;
      } else if (list.length === 1) {
        if (list[0].rel > 0.33) end[p] = list[0].hm;
        else start[p] = list[0].hm;
      }
    });

    // 一节课 45 分钟是这类课表的通用设定；缺一头就按 45 分钟补
    // （实测这张图「第5节」的开始时间 14:30 被漏认，只认出结束 15:15）
    var defDur = 45;
    for (var p = 1; p <= rows.maxP; p++) {
      if (start[p] && !end[p]) end[p] = addMin(start[p], defDur);
      else if (!start[p] && end[p]) start[p] = addMin(end[p], -defDur);
    }
    return { start: start, end: end };
  }

  function addMin(hm, delta) {
    var m = String(hm).match(/^(\d{2}):(\d{2})$/);
    if (!m) return '';
    var total = (+m[1]) * 60 + (+m[2]) + delta;
    if (total < 0 || total >= 24 * 60) return '';
    return pad2(Math.floor(total / 60)) + ':' + pad2(total % 60);
  }

  /* ---------- ④ 色块：沿列中心线扫像素 ---------- */

  function isFill(data, idx) {
    var r = data[idx], g = data[idx + 1], b = data[idx + 2];
    var mn = Math.min(r, g, b);
    var mx = Math.max(r, g, b);
    // 纯白、浅灰分隔线都不算色块；彩色/浅彩色块才算
    return mn < 238 && (mx - mn) > 10;
  }

  function scanBlocks(image, col, headerBottom, minHeight) {
    var data = image.data, W = image.width, H = image.height;
    var runs = [];
    var startY = -1;

    /* 一个 y 算不算「色块」看这一行上的多数采样点，而不是单个像素：
     * 色块里是白字，单点扫描会被字形打断，把一块课程切成两三条。
     * 15 个采样点里 ≥30% 是彩色就算这一行属于色块；行间留白是 0%，仍然能分开。 */
    var span = Math.max(4, Math.round((col.right - col.left) * 0.34));
    var x0 = Math.max(0, Math.round(col.x - span));
    var x1 = Math.min(W - 1, Math.round(col.x + span));
    var step = Math.max(1, Math.floor((x1 - x0 + 1) / 15));
    var samples = [];
    for (var sx = x0; sx <= x1; sx += step) samples.push(sx);
    if (!samples.length) samples.push(Math.round(col.x));

    for (var y = Math.round(headerBottom); y < H; y++) {
      var rowBase = y * W;
      var hit = 0;
      for (var k = 0; k < samples.length; k++) {
        if (isFill(data, (rowBase + samples[k]) * 4)) hit++;
      }
      var filled = hit / samples.length >= 0.3;
      if (filled && startY < 0) startY = y;
      else if (!filled && startY >= 0) {
        if (y - startY >= minHeight) runs.push({ y0: startY, y1: y });
        startY = -1;
      }
    }
    if (startY >= 0 && H - startY >= minHeight) runs.push({ y0: startY, y1: H });

    // 太短的段多半是「+」按钮、悬浮胶囊、圆角色块边缘，丢掉
    var kept = runs.filter(function (r) { return r.y1 - r.y0 >= minHeight; });

    /* 顺手记下每段的平均饱和度：
     * 「+」按钮、浅灰占位块几乎是中性色，课程色块的饱和度明显更高。
     * 后面若一段里一个字都没认出来，就靠它区分「空白块」和「界面按钮」。 */
    kept.forEach(function (r) {
      var sum = 0, n = 0;
      for (var y = r.y0 + 2; y < r.y1 - 2; y += 7) {
        for (var x = x0; x <= x1; x += 7) {
          var i = (y * W + x) * 4;
          sum += Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]);
          n++;
        }
      }
      r.sat = n ? sum / n : 0;
    });
    return kept;
  }

  /* 色块的像素范围 → 第几节到第几节。
   * 不用「取中点四舍五入」：色块上下各有留白，边界会恰好落在两节的分界线上，
   * 一舍入就多算一节（实测「第1-2节」被算成「第1-3节」）。
   * 改成按重叠比例：某一节与色块的重叠超过 35% 才算这一节被占。 */
  function periodsOf(run, rows) {
    var pStart = 0, pEnd = 0;
    for (var p = 1; p <= rows.maxP; p++) {
      var top = rows.a + rows.b * p;
      var bottom = top + rows.b;
      var overlap = Math.min(run.y1, bottom) - Math.max(run.y0, top);
      if (overlap >= rows.b * 0.35) {
        if (!pStart) pStart = p;
        pEnd = p;
      }
    }
    return { pStart: pStart || 1, pEnd: pEnd || pStart || 1 };
  }

  /* ---------- 文本拼接 ---------- */

  function joinWords(list, lineH) {
    if (!list.length) return '';
    var sorted = list.slice().sort(function (a, b) {
      var ya = (a.y0 + a.y1) / 2, yb = (b.y0 + b.y1) / 2;
      if (Math.abs(ya - yb) > lineH * 0.55) return ya - yb;
      return a.x0 - b.x0;
    });

    var out = '';
    var prev = null;
    var lineY = null;
    sorted.forEach(function (w) {
      var yc = (w.y0 + w.y1) / 2;
      var t = normalize(w.t).replace(/[|｜]/g, '');
      if (!t) return;
      if (lineY === null || Math.abs(yc - lineY) > lineH * 0.55) lineY = yc;
      if (!out) {
        out = t;
        prev = w;
        return;
      }
      var sameLine = Math.abs(yc - lineY) <= lineH * 0.55;
      var needSpace = sameLine && prev && !isCjk(t.charAt(0)) && !isCjk(out.charAt(out.length - 1)) &&
        /[A-Za-z0-9]$/.test(out) && /^[A-Za-z0-9]/.test(t);
      out += (needSpace ? ' ' : '') + t;
      prev = w;
    });
    return out;
  }

  function cleanCourseText(raw) {
    var t = String(raw || '');
    t = t.replace(/[·•]+/g, '');
    // 识别残渣：方括号、竖线、下划线、波浪号这类符号基本不会出现在课程名里
    t = t.replace(/[\[\]{}【】|｜/\\_~^`'"*+=<>@#￥%&]/g, '');
    // 行首行尾只剩标点的，一起剥掉
    t = t.replace(/^[^\u4e00-\u9fa5A-Za-z0-9]+/, '');
    t = t.replace(/[^\u4e00-\u9fa5A-Za-z0-9）]+$/, '');
    return t;
  }

  function cjkLen(s) {
    return String(s || '').replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, '').length;
  }

  /* ---------- 主流程 ---------- */

  function extract(opts) {
    var rawWords = (opts && opts.words) || [];
    var rawTextWords = (opts && opts.textWords) || null;
    var image = opts && opts.image;
    var today = (opts && opts.today) || new Date();
    var categories = (opts && opts.categories) || [];
    var scheduleCategory = (opts && opts.scheduleCategory) || '';

    if (!image || !image.data || !rawWords.length) return { events: [], reason: 'no-input' };

    var W = image.width, H = image.height;
    var norm = function (list) {
      return coalesce(list.map(function (w) {
        return { t: normalize(w.t), x0: w.x0, y0: w.y0, x1: w.x1, y1: w.y1, c: w.c };
      })).filter(function (w) { return w.t; });
    };

    // 定位用彩色原图的识别结果；块内文字用二值化图的识别结果（两者同一坐标系）
    var words = norm(rawWords);
    var textWords = rawTextWords && rawTextWords.length ? norm(rawTextWords) : words;

    var grid = findColumns(words, W, H);
    if (!grid) return { events: [], reason: 'no-weekday-header' };

    var rows = findRows(words, W, H, grid.headerBottom);
    if (!rows) return { events: [], reason: 'no-period-column' };

    var times = findPeriodTimes(words, W, H, rows, grid.headerBottom);
    var minBlock = Math.max(24, rows.b * 0.55);
    var lineH = Math.max(12, rows.b * 0.22);

    var events = [];
    var debug = { cols: [], rows: { a: Math.round(rows.a), b: Math.round(rows.b), maxP: rows.maxP }, blocks: [] };

    grid.cols.forEach(function (col) {
      var date = columnDate(col, today);
      debug.cols.push({ x: Math.round(col.x), date: date, wd: col.wd });

      scanBlocks(image, col, grid.headerBottom, minBlock).forEach(function (run) {
        var span = periodsOf(run, rows);
        var pStart = span.pStart, pEnd = span.pEnd;

        // 只收落在这一块里的词，并且不是表头 / 节次 / 时间
        var pick = function (pool) {
          return pool.filter(function (w) {
            var cx = (w.x0 + w.x1) / 2, cy = (w.y0 + w.y1) / 2;
            if (cx < col.left || cx > col.right) return false;
            if (cy < run.y0 - lineH * 0.5 || cy > run.y1 + lineH * 0.5) return false;
            if (w.y1 < grid.headerBottom) return false;
            if (w.x1 < W * 0.19) return false;                  // 左侧节次/时间列
            if (w.c != null && w.c < 35) return false;          // 置信度太低的词多半是残渣
            if (/^\d{1,2}[-/.]\d{1,2}$/.test(normalize(w.t))) return false;  // 日期行漏网的
            if (/^(?:周|星期|礼拜)[一二三四五六日天]$/.test(normalize(w.t))) return false;
            return true;
          });
        };

        // 二值化图里这一块没读出来时，退回用彩色原图那一遍的词
        var joined = joinWords(pick(textWords), lineH);
        if (cjkLen(cleanCourseText(joined)) < 2) {
          var alt = joinWords(pick(words), lineH);
          if (cjkLen(cleanCourseText(alt)) > cjkLen(cleanCourseText(joined))) joined = alt;
        }

        // 先按 @ 把教室拆出来，再清残渣（清完之后 @ 就没了）
        var rawTitle = joined, loc = '';
        var at = rawTitle.indexOf('@');
        if (at > 0) {
          loc = rawTitle.slice(at + 1);
          rawTitle = rawTitle.slice(0, at);
        }
        var text = cleanCourseText(rawTitle);
        loc = cleanCourseText(loc);
        // 教室太短就不带（「（二）」这种是残渣，不如没有）
        if (loc && cjkLen(loc) >= 2) text += '（' + loc + '）';

        // 一个字都没认出来的块也保留：日期和节次是准的，课名留给你补。
        // 但如果这段本来颜色就很淡（「+」按钮那种），它根本不是课，直接跳过。
        if (cjkLen(text) < 2) {
          if ((run.sat || 0) < 22) return;
          text = '未识别课程';
        }

        var cat = '';
        if (root.WBParse && root.WBParse.matchCategory) {
          cat = root.WBParse.matchCategory(text, categories) || '';
        }
        if (!cat) cat = scheduleCategory;

        events.push({
          text: text.slice(0, 100),
          date: date,
          time: times.start[pStart] || '',
          timeEnd: times.end[pEnd] || '',
          period: pStart === pEnd ? ('第' + pStart + '节') : ('第' + pStart + '-' + pEnd + '节'),
          category: cat,
          confidence: 2
        });

        debug.blocks.push({
          col: Math.round(col.x), date: date, y0: run.y0, y1: run.y1,
          p: pStart + '-' + pEnd, text: text
        });
      });
    });

    events.sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      return (a.time || '99:99') < (b.time || '99:99') ? -1 : 1;
    });

    return { events: events, debug: debug };
  }

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

  /* 有「11-02」这种真实日期就直接用；没有就用星期几推算最近一次 */
  function columnDate(col, today) {
    if (col.mo && col.day) {
      var y = today.getFullYear();
      var d = new Date(y, col.mo - 1, col.day);
      // 跨年：日期比今天早太多就认为是明年
      if (d.getTime() < today.getTime() - 180 * 864e5) d = new Date(y + 1, col.mo - 1, col.day);
      return ymd(d);
    }
    if (col.wd != null) {
      var delta = (col.wd - today.getDay() + 7) % 7;
      var dd = new Date(today.getFullYear(), today.getMonth(), today.getDate() + delta);
      return ymd(dd);
    }
    return ymd(today);
  }

  var api = { extract: extract, normalize: normalize };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.WBGrid = api;
})(typeof window !== 'undefined' ? window : this);
