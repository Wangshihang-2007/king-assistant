/* =========================================================================
 * 文本 → 事件候选（纯函数，不碰 DOM，也不碰 localStorage）
 * -------------------------------------------------------------------------
 * 输入：一段识别出来的文字（聊天截图、课表截图、随手粘贴的通知）
 * 输出：[{ text, date, time, timeEnd, category, confidence }]
 *
 * 识别出来的文字难免有噪声，所以这里只做「尽量猜对」，
 * 真正的确认交给页面上那排可编辑的预览行 —— 猜错也能改。
 *
 * 真实聊天截图里最难的不是「找日期」，而是把噪声挡掉：
 *   ① 状态栏、群名头、成员数  → 整行丢弃
 *   ② 发言人名字              → 短行且没有数字/关键词，丢弃
 *   ③ 消息折行                → 上一行没有句末标点就接上去
 *   ④ 图片/表情残留（O) NOXO） → 中文占比过低，丢弃
 * 这四类占真实截图噪声的绝大多数，处理掉之后「一行一条事件」才成立。
 * ========================================================================= */

(function (root) {
  'use strict';

  var WEEK_MAP = {
    '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '日': 0, '天': 0,
    '1': 1, '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 0
  };

  /* 上课节次 → 默认时间。课表截图里往往只有「第1-2节」，没有具体钟点。 */
  var PERIODS = [
    [1, 2, '08:00'],
    [3, 4, '10:10'],
    [5, 6, '14:00'],
    [7, 8, '16:10'],
    [9, 10, '19:00'],
    [11, 12, '20:30']
  ];

  /* 明显不是待办的行，直接丢掉 */
  var NOISE = [
    '查看详情', '查看更多', '点击进入', '点击进入即可', '点击查看', '展开全文',
    '撤回了一条消息', '对方正在输入', '以上是打招呼内容', '以下是新消息',
    '微信', '微信支付', '支付宝', '发送', '取消', '确定', '编辑', '复制',
    '知道了', '收到', '好的', '谢谢', '嗯嗯', '在吗', '哈哈哈',
    '昨天', '前天', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六', '星期日',
    '上午', '下午', '晚上', '中午', '早上'
  ];

  /* 出现这些词的句子，即使没有日期时间，也算一件「要做的事」，不能当噪声丢掉 */
  var ACTIONS = [
    '交', '提交', '截止', '报名', '参加', '签到', '开会', '会议', '上课', '考试', '测验',
    '提交', '领取', '交作业', '记得', '别忘了', '准备', '带', '复习', '预习', '预约'
  ];

  function pad2(n) { return n < 10 ? '0' + n : String(n); }

  function ymd(d) {
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function makeDate(y, m, d) {
    var dt = new Date(y, m - 1, d);
    if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
    return ymd(dt);
  }

  /* 全角数字、全角冒号、各种横线统一成半角，后面正则只写一套 */
  function normalize(text) {
    return String(text == null ? '' : text)
      .replace(/[\uFF10-\uFF19]/g, function (c) {
        return String.fromCharCode(c.charCodeAt(0) - 0xFEE0);
      })
      .replace(/[\uFF1A]/g, ':')
      .replace(/[\uFF0F]/g, '/')
      .replace(/[\uFF0D\u2014\u2013\u2212\u2015]/g, '-')
      .replace(/[\u3000]/g, ' ')
      // 识别常把时间里的冒号认成句点：「10.00」→「10:00」。
      // 前后都排除数字，避免把「1.5 小时」这类小数误改。
      .replace(/(?<![.\d])([01]?\d|2[0-3])[.．](\d{2})(?![.\d])/g, '$1:$2')
      // 区间后半段常丢冒号：「10:00_1130」→「10:00-11:30」
      .replace(/(:\d{2})\s*[-_~～]\s*([0-2]?\d)([0-5]\d)(?!\d)/g, '$1-$2:$3')
      // 识别中文时 tesseract 会在每个字之间插空格：「张 三」→「张三」。
      // 注意用 [^\S\r\n] 而不是 \s：只吃行内空格，不能把换行吃掉（会把两行粘成一行）。
      .replace(/(?<=[\u4e00-\u9fa5，。、；：！？])[^\S\r\n]+(?=[\u4e00-\u9fa5])/g, '')
      .replace(/(?<=[\u4e00-\u9fa5])[^\S\r\n]+(?=[\u4e00-\u9fa5，。、；：！？])/g, '');
  }

  /* ---------- 基础统计 ---------- */

  function cjkLen(s) {
    var m = String(s).match(/[\u4e00-\u9fa5]/g);
    return m ? m.length : 0;
  }

  function cjkRatio(s) {
    var t = String(s).replace(/\s+/g, '');
    if (!t.length) return 0;
    return cjkLen(t) / t.length;
  }

  function hasAction(text) {
    for (var i = 0; i < ACTIONS.length; i++) {
      if (text.indexOf(ACTIONS[i]) > -1) return true;
    }
    return false;
  }

  /* ---------- 日期 ---------- */

  function takeDate(line, today) {
    var m, dt;

    m = line.match(/(20\d{2})\s*[-/年]\s*(\d{1,2})\s*[-/月]\s*(\d{1,2})\s*[日号]?/);
    if (m) {
      var full = makeDate(+m[1], +m[2], +m[3]);
      if (full) return { date: full, rest: cut(line, m.index, m[0].length) };
    }

    m = line.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/);
    if (m) {
      var y = today.getFullYear();
      var one = makeDate(y, +m[1], +m[2]);
      // 已经过去很久的日期，多半是明年的（比如 12 月看到「1月5日」）
      if (one) {
        var gap = (new Date(one) - today) / 86400000;
        if (gap < -180) one = makeDate(y + 1, +m[1], +m[2]) || one;
      }
      if (one) return { date: one, rest: cut(line, m.index, m[0].length) };
    }

    m = line.match(/(?:^|[^\d])(\d{1,2})\/(\d{1,2})(?![\d/])/);
    if (m) {
      var two = makeDate(today.getFullYear(), +m[1], +m[2]);
      if (two) {
        var index = line.indexOf(m[1] + '/' + m[2]);
        return { date: two, rest: cut(line, index, m[1].length + 1 + m[2].length) };
      }
    }

    m = line.match(/今天|今日/);
    if (m) return { date: ymd(today), rest: cut(line, m.index, m[0].length) };

    m = line.match(/大后天/);
    if (m) return { date: shift(today, 3), rest: cut(line, m.index, m[0].length) };

    m = line.match(/明天|明日/);
    if (m) return { date: shift(today, 1), rest: cut(line, m.index, m[0].length) };

    m = line.match(/后天/);
    if (m) return { date: shift(today, 2), rest: cut(line, m.index, m[0].length) };

    // 周一 / 星期三 / 礼拜天
    m = line.match(/(?:下|这|本)?(?:周|星期|礼拜)([一二三四五六日天1-7])/);
    if (m) {
      var target = WEEK_MAP[m[1]];
      var delta = (target - today.getDay() + 7) % 7;   // 当天就是这天 → 算今天
      if (/下(周|星期|礼拜)/.test(m[0])) delta += 7;
      return { date: shift(today, delta), rest: cut(line, m.index, m[0].length) };
    }

    return null;
  }

  function shift(today, days) {
    var d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + days);
    return ymd(d);
  }

  /* ---------- 时间 ---------- */

  var MERIDIEM = '(上午|下午|中午|晚上|早上|凌晨|傍晚)?';
  var CLOCK = '([01]?\\d|2[0-3])[:：]([0-5]\\d)';

  function to24(hour, part) {
    var h = +hour;
    if ((part === '下午' || part === '晚上' || part === '傍晚') && h < 12) h += 12;
    if (part === '中午' && h < 11) h += 12;
    if (part === '凌晨' && h === 12) h = 0;
    return Math.min(23, h);
  }

  function takeTime(line) {
    var m;

    // ① 时间区间：10:00-11:30 / 下午2点到4点 / 10:00~11:30
    //    真实通知（考试、活动）几乎都是区间，只取开始时间会丢掉一半信息，
    //    所以这里同时给出结束时间，页面上显示成「10:00–11:30」。
    m = line.match(new RegExp(MERIDIEM + '\\s*' + CLOCK + '\\s*[-~～至到_]{1,2}\\s*' + MERIDIEM + '\\s*' + CLOCK));
    if (m) {
      var sPart = m[1] || '';
      var ePart = m[4] || sPart;          // 「下午2点到4点」的第二段沿用前面的上午/下午
      var sh = to24(m[2], sPart);
      var eh = to24(m[5], ePart);
      var start = pad2(sh) + ':' + m[3];
      var end = pad2(eh) + ':' + m[6];
      if (eh < sh) end = '';              // 结束早于开始，多半是识别错，宁可不显示
      return { time: start, timeEnd: end, rest: cut(line, m.index, m[0].length) };
    }

    // ② 单个钟点，允许带「上午/下午」
    m = line.match(new RegExp(MERIDIEM + '\\s*' + CLOCK + '(?!\\d)'));
    if (m) {
      var h1 = to24(m[2], m[1] || '');
      return {
        time: pad2(h1) + ':' + m[3],
        timeEnd: '',
        rest: cut(line, m.index, m[0].length)
      };
    }

    // ③ 「3点」「三点半」这种口语写法
    m = line.match(/(上午|下午|中午|晚上|早上|凌晨|傍晚)?\s*(\d{1,2})\s*[点时](半|\d{1,2}\s*分?)?/);
    if (m) {
      if (+m[2] > 24) return null;
      var h = to24(m[2], m[1] || '');
      var min = 0;
      if (m[3] === '半') min = 30;
      else if (m[3]) min = Math.min(59, parseInt(m[3], 10) || 0);
      return { time: pad2(h) + ':' + pad2(min), timeEnd: '', rest: cut(line, m.index, m[0].length) };
    }

    return null;
  }

  /* 第1-2节 / 1~2节 → 用默认作息换算成时间 */
  function takePeriod(line) {
    var m = line.match(/第?\s*(\d{1,2})\s*[-~到至]\s*(\d{1,2})\s*节/);
    if (!m) return null;
    var start = +m[1];
    var time = '';
    for (var i = 0; i < PERIODS.length; i++) {
      if (start >= PERIODS[i][0] && start <= PERIODS[i][1]) { time = PERIODS[i][2]; break; }
    }
    if (!time) time = pad2(7 + start) + ':00';
    return { time: time, rest: cut(line, m.index, m[0].length) };
  }

  /* 从字符串里挖掉 [index, index+len) 这一段 */
  function cut(str, index, len) {
    if (index < 0) return str;
    return str.slice(0, index) + ' ' + str.slice(index + len);
  }

  /* ---------- 分类 ---------- */

  /* 多个分类都命中时，命中「更长的关键词」的那个赢：
     「交实验报告」同时有「实验」（课程）和「实验报告」（作业），按后者算。 */
  function matchCategory(text, categories) {
    var bestId = '';
    var bestLen = 0;

    for (var i = 0; i < categories.length; i++) {
      var words = categories[i].keywords || [];
      for (var j = 0; j < words.length; j++) {
        var w = String(words[j] || '').trim();
        if (w && text.indexOf(w) > -1 && w.length > bestLen) {
          bestLen = w.length;
          bestId = categories[i].id;
        }
      }
    }
    return bestId;
  }

  /* ---------- 行级清洗 ---------- */

  /* 聊天截图里，头像位置常被识别成一两个汉字加句号（「清国。」「戎鸭。」）；
     状态栏左边还会带「<」「—」这类符号。统一在行首把这些切掉。 */
  function stripLeadGarbage(line) {
    var t = line;
    t = t.replace(/^[^\u4e00-\u9fa5\d]+/, '');          // 行首的非中文非数字（<  — | 等）
    t = t.replace(/^[A-Za-z]{2,}[!！.,，]?\s*/, '');     // 行首的英文残片（BRIEREE!）
    if (cjkLen(t) > 8) {
      t = t.replace(/^[\u4e00-\u9fa5]{1,3}[。．.]\s*/, ''); // 头像残留「清国。」
    }
    return t.trim();
  }

  function isNoise(line) {
    if (line.length < 2) return true;
    if (/^[\d\s:./\-]+$/.test(line)) return true;
    for (var i = 0; i < NOISE.length; i++) {
      if (line === NOISE[i]) return true;
    }
    return false;
  }

  /* 一眼就知道不可能是事件的行，返回 true 表示丢掉 */
  function dropLine(line) {
    if (isNoise(line)) return true;

    // 完全没有中文：状态栏「16:18 5G」、「O) NOXO」这类
    if (cjkLen(line) === 0) return true;

    // 只有一两个汉字、其余全是符号：表情/图标残留
    if (cjkLen(line) <= 2 && cjkRatio(line) < 0.5) return true;

    // 群名头：「周二-(1-2) 健身健美专选(50)」里的 (50) 是成员数
    if (/[（(]\s*\d{1,4}\s*[)）]/.test(line)) return true;

    // 以钟点开头、又几乎没有中文：顶部时间栏
    if (/^([01]?\d|2[0-3])[:：][0-5]\d(?!\d)/.test(line) && cjkRatio(line) < 0.7) return true;

    return false;
  }

  /* ---------- 标题清洗 ---------- */

  function cleanTitle(str) {
    var t = String(str).replace(/[|｜]/g, ' ');
    // 去掉行首的说话人、「提醒」「记得」这类虚词和分隔符
    t = t.replace(/^[\s\-–—:：·•,，、。.!！?？\[\]()（）]+/, '');
    // 「区再次提醒」：OCR 常在气泡边上多认出一个字，后面紧跟「提醒/通知」时切掉
    t = t.replace(/^[\u4e00-\u9fa5]\s*(?=(?:再次)?(?:提醒|通知|公告|注意))/, '');
    // 群通知里高频的开场白，留着会让标题变长且没有信息量
    t = t.replace(/^(?:再次提醒|再次|提醒|通知|公告|注意|关于)\s*[!！,，:：]?\s*/, '');
    // 「好的，那…」「嗯…」这类口头语去掉，标题更像一件正事
    t = t.replace(/^(?:(?:好的|好|嗯|哦|那|所以|然后|对了|那个)[\s，,、]*)+/, '');
    t = t.replace(/^(记得|别忘了|提醒你?|请|要)\s*/, '');
    t = t.replace(/[\s\-–—:：·•,，、。]+$/, '');
    t = t.replace(/\s{2,}/g, ' ');
    return t.trim();
  }

  /* ---------- 主函数 ---------- */

  function extractEvents(text, options) {
    var opts = options || {};
    var today = opts.today instanceof Date ? opts.today : new Date();
    var categories = Array.isArray(opts.categories) ? opts.categories : [];
    var maxItems = opts.maxItems || 20;

    var lines = normalize(text)
      .split(/\r?\n/)
      .map(function (l) { return l.trim(); })
      .filter(Boolean);

    /* ---- 第一步：按「消息块」聚合 ---- */
    var blocks = [];
    for (var i = 0; i < lines.length; i++) {
      var line = stripLeadGarbage(lines[i]);
      if (!line || dropLine(line)) continue;

      // 「张三 10:20」这种聊天发言人 + 时间戳，整行没有事件内容，跳过
      if (/^[^\s:：]{1,10}\s+([01]?\d|2[0-3]):[0-5]\d$/.test(line)) continue;
      // 发言人名：四个字以内、没有数字、不是任何分类关键词
      if (cjkLen(line) <= 4 && !/\d/.test(line) && !matchCategory(line, categories)) continue;

      var dateInfo = takeDate(line, today);
      var probe = dateInfo ? dateInfo.rest : line;
      var timeInfo = takeTime(probe);
      var periodInfo = null;
      if (!timeInfo) periodInfo = takePeriod(probe);

      var isAnchor = !!(dateInfo || timeInfo || periodInfo);
      /* 判断「是不是一件要做的事」只用动作词，不用分类关键词：
         分类关键词里「跑步」这类词在叙述句里也会出现（「跑步机已修好」），
         拿它当准入门槛会把公告误当成事件。 */
      var keyword = hasAction(line);

      // 没有日期/时间/关键词，还很长的一段 → 纯叙述，不当作事件
      if (!isAnchor && !keyword && cjkLen(line) > 6) continue;
      // 没有锚点的零碎残片（「0 思由」）也不可能是一条事件
      if (!isAnchor && !keyword && cjkLen(line) <= 3) continue;

      var last = blocks.length ? blocks[blocks.length - 1] : null;
      var unfinished = last && !/[。！？!?]$/.test(last.lines[last.lines.length - 1]);

      if (!isAnchor && unfinished && last.lines.length < 3) {
        // 折行：上一行没说完，接上
        last.lines.push(line);
        continue;
      }
      if (!isAnchor && !keyword) continue;   // 既不是新事件，也接不上，丢了

      blocks.push({
        lines: [line],
        date: dateInfo ? dateInfo.date : '',
        time: (timeInfo && timeInfo.time) || (periodInfo && periodInfo.time) || '',
        timeEnd: (timeInfo && timeInfo.timeEnd) || '',
        period: !!periodInfo
      });
    }

    /* ---- 第二步：每个消息块 → 一条事件 ---- */
    var out = [];
    var seen = {};

    for (var b = 0; b < blocks.length && out.length < maxItems; b++) {
      var block = blocks[b];
      var body = block.lines[0];

      // 日期、时间从第一行里挖掉，标题只留正事
      var d2 = takeDate(body, today);
      if (d2) body = d2.rest;
      var t2 = takeTime(body);
      if (t2) body = t2.rest;
      else {
        var p2 = takePeriod(body);
        if (p2) body = p2.rest;
      }

      // 后续行只去掉重复的日期时间，其余原样接在标题后面
      for (var k = 1; k < block.lines.length; k++) {
        var extra = block.lines[k];
        var ed = takeDate(extra, today);
        if (ed) extra = ed.rest;
        var et = takeTime(extra);
        if (et) extra = et.rest;
        body += ' ' + extra;
      }

      var title = cleanTitle(body);
      if (title.length < 2) continue;
      if (isNoise(title)) continue;

      var time = block.time;
      var date = block.date || (time ? ymd(today) : '');

      var key = title + '|' + date + '|' + time;
      if (seen[key]) continue;
      seen[key] = 1;

      var matchedCategory = matchCategory(title + ' ' + block.lines.join(' '), categories);
      // 只有「第1-2节」而没有具体钟点的，基本是课表 → 归到课程分类
      if (!matchedCategory && block.period && opts.scheduleCategory) {
        matchedCategory = opts.scheduleCategory;
      }

      out.push({
        text: title.slice(0, 100),
        date: date,
        time: time,
        timeEnd: block.timeEnd,
        category: matchedCategory,
        // 0~2：认出日期 +1，认出时间 +1。页面上按这个顺序排，越靠前越可信
        confidence: (block.date ? 1 : 0) + (time ? 1 : 0)
      });
    }

    out.sort(function (a, c) { return c.confidence - a.confidence; });
    return out;
  }

  // matchCategory 给 grid.js 复用：课表里的课程名也要按关键词归类
  var api = { extractEvents: extractEvents, normalize: normalize, ymd: ymd, matchCategory: matchCategory };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.WBParse = api;
})(typeof window !== 'undefined' ? window : this);
