/* =========================================================================
 * 个人工作台 · 主逻辑
 * -------------------------------------------------------------------------
 * 整体只有一条数据流：
 *   localStorage → state（内存里的一个对象）→ 渲染页面
 *   用户操作 → 改 state → save() 写回浏览器 → 重新渲染
 *
 * 页面里所有用户输入都用 textContent 写，不拼 HTML 字符串，
 * 所以输入 <img onerror=...> 这类内容只会原样显示成文字。
 *
 * 版本：3
 *   v1 links / todos / note
 *   v2 + profile（姓名、年龄、职业、日常活动）
 *   v3 todos → events（带日期、时间、分类），+ categories，profile 去掉职业
 * ========================================================================= */

'use strict';

(function () {
  /* ===================== 1. 读取配置 ===================== */

  const CFG = window.WORKBENCH_CONFIG || {};

  const META = {
    title: CFG.title || '我的工作台',
    titleTemplate: CFG.titleTemplate || '',
    nickname: CFG.nickname || '',
    reminder: CFG.reminder || '',
    accent: CFG.accent || '#2662e8'
  };

  const LIMITS = {
    maxLinks: Number(CFG.limits && CFG.limits.maxLinks) || 12,
    maxEventLen: Number(CFG.limits && CFG.limits.maxEventLen) || 100,
    maxNoteLen: Number(CFG.limits && CFG.limits.maxNoteLen) || 3000,
    maxNameLen: Number(CFG.limits && CFG.limits.maxNameLen) || 20,
    maxActsLen: Number(CFG.limits && CFG.limits.maxActsLen) || 200,
    maxCatNameLen: Number(CFG.limits && CFG.limits.maxCatNameLen) || 10,
    maxCatWords: Number(CFG.limits && CFG.limits.maxCatWords) || 20,
    ageMin: Number(CFG.limits && CFG.limits.ageMin) || 1,
    ageMax: Number(CFG.limits && CFG.limits.ageMax) || 120
  };

  const SEED = {
    links: Array.isArray(CFG.seedLinks) ? CFG.seedLinks : [],
    events: Array.isArray(CFG.seedEvents) ? CFG.seedEvents : [],
    note: typeof CFG.seedNote === 'string' ? CFG.seedNote : '',
    profile: CFG.seedProfile && typeof CFG.seedProfile === 'object' ? CFG.seedProfile : {},
    categories: Array.isArray(CFG.seedCategories) ? CFG.seedCategories : []
  };

  /* ===================== 2. 存储层 =====================
   * 只用一个 key 存一个带版本号的对象。
   * key 名字保持 workbench.v1 不变（改名会让已保存的数据读不到），
   * 结构版本看对象里的 version 字段。
   */
  const STORE_KEY = 'workbench.v1';
  const STORE_VERSION = 3;

  let state = null;
  // null = 正常；'corrupt' = 读不出来，停止写入以免覆盖；'write' = 写不进去
  let storeFault = null;
  let brokenRaw = null;

  /* ---- 日期小工具 ---- */

  function pad2(n) { return n < 10 ? '0' + n : String(n); }

  function ymd(d) {
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function parseYmd(str) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(str || ''));
    if (!m) return null;
    const d = new Date(+m[1], +m[2] - 1, +m[3]);
    if (isNaN(d.getTime())) return null;
    if (d.getFullYear() !== +m[1] || d.getMonth() !== +m[2] - 1 || d.getDate() !== +m[3]) return null;
    return d;
  }

  function todayYmd() { return ymd(new Date()); }

  function shiftYmd(str, days) {
    const d = parseYmd(str) || new Date();
    return ymd(new Date(d.getFullYear(), d.getMonth(), d.getDate() + days));
  }

  const WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

  function weekdayOf(str) {
    const d = parseYmd(str);
    return d ? WEEKDAYS[d.getDay()] : '';
  }

  function mdOf(str) {
    const d = parseYmd(str);
    return d ? (d.getMonth() + 1) + '月' + d.getDate() + '日' : '';
  }

  /* ---- 数据构造 ---- */

  function makeId() {
    return 'i' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  function emptyProfile() {
    return { name: '', age: '', activities: '' };
  }

  function emptyState() {
    return {
      version: STORE_VERSION,
      seeded: true,
      profile: emptyProfile(),
      categories: normalizeCategories(SEED.categories),
      events: [],
      links: [],
      note: ''
    };
  }

  /* 首次打开：把 config.js 里的示例变成真实数据（只做一次） */
  function createSeedState() {
    const categories = normalizeCategories(SEED.categories);
    const fallbackCat = categories.length ? categories[0].id : '';

    const events = [];
    SEED.events.forEach(function (item) {
      if (!item || typeof item.text !== 'string') return;
      const text = item.text.trim();
      if (!text) return;
      events.push({
        id: makeId(),
        text: text.slice(0, LIMITS.maxEventLen),
        date: shiftYmd(todayYmd(), Number(item.dayOffset) || 0),
        time: /^\d{2}:\d{2}$/.test(item.time || '') ? item.time : '',
        category: categories.some(function (c) { return c.id === item.category; }) ? item.category : fallbackCat,
        done: false,
        source: 'seed'
      });
    });

    const links = [];
    SEED.links.forEach(function (item) {
      if (!item || typeof item.name !== 'string' || typeof item.url !== 'string') return;
      const checked = normalizeUrl(item.url);
      const name = item.name.trim();
      if (!checked.ok || !name || links.length >= LIMITS.maxLinks) return;
      links.push({ id: makeId(), name: name.slice(0, 40), url: checked.url });
    });

    return {
      version: STORE_VERSION,
      seeded: true,
      profile: normalizeProfile(SEED.profile),
      categories: categories,
      events: events,
      links: links,
      note: SEED.note.slice(0, LIMITS.maxNoteLen)
    };
  }

  /* 个人信息：宽容读取。缺字段、类型不对、年龄超范围，都收敛成空字符串。 */
  function normalizeProfile(raw) {
    const src = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};

    const text = function (value, max) {
      return typeof value === 'string' ? value.trim().slice(0, max) : '';
    };

    let age = '';
    if (typeof src.age === 'number' && isFinite(src.age)) {
      age = String(Math.round(src.age));
    } else if (typeof src.age === 'string') {
      age = src.age.trim();
    }
    if (age) {
      if (!/^\d{1,3}$/.test(age)) age = '';
      else if (Number(age) < LIMITS.ageMin || Number(age) > LIMITS.ageMax) age = '';
    }

    return {
      name: text(src.name, LIMITS.maxNameLen),
      age: age,
      activities: text(src.activities, LIMITS.maxActsLen)
    };
  }

  const DEFAULT_COLORS = ['#2662e8', '#c2410c', '#b43225', '#0f766e', '#8b5cf6', '#8b8175'];

  /* 分类：至少要有一条；id 去重；颜色非法就用默认色 */
  function normalizeCategories(raw) {
    const list = [];
    const used = {};

    (Array.isArray(raw) ? raw : []).forEach(function (item) {
      if (!item || typeof item.name !== 'string') return;
      const name = item.name.trim().slice(0, LIMITS.maxCatNameLen);
      if (!name) return;

      let id = typeof item.id === 'string' && item.id ? item.id : 'c' + makeId();
      if (used[id]) id = id + '-' + list.length;
      used[id] = 1;

      const color = /^#[0-9a-fA-F]{6}$/.test(item.color || '')
        ? item.color
        : DEFAULT_COLORS[list.length % DEFAULT_COLORS.length];

      const keywords = (Array.isArray(item.keywords) ? item.keywords : [])
        .map(function (w) { return String(w || '').trim().slice(0, 20); })
        .filter(Boolean)
        .slice(0, LIMITS.maxCatWords);

      list.push({ id: id, name: name, color: color, keywords: keywords });
    });

    if (!list.length) {
      // 用户把分类删光了，就补一条「其他」，不然事件无处安放
      list.push({ id: 'other', name: '其他', color: '#8b8175', keywords: [] });
    }
    return list;
  }

  /* 事件：日期、时间格式不对就收敛；分类不存在就记为未分类 */
  function normalizeEvents(raw, categories) {
    const catIds = {};
    categories.forEach(function (c) { catIds[c.id] = 1; });

    return (Array.isArray(raw) ? raw : [])
      .filter(function (e) { return e && typeof e.text === 'string' && e.text.trim() !== ''; })
      .map(function (e) {
        const date = parseYmd(e.date) ? e.date : todayYmd();
        return {
          id: typeof e.id === 'string' && e.id ? e.id : makeId(),
          text: e.text.trim().slice(0, LIMITS.maxEventLen),
          date: date,
          time: /^([01]\d|2[0-3]):[0-5]\d$/.test(e.time || '') ? e.time : '',
          // 结束时间只在晚于开始时间时保留（「10:00–11:30」），否则一律丢掉
          timeEnd: (/^([01]\d|2[0-3]):[0-5]\d$/.test(e.timeEnd || '') && e.timeEnd > (e.time || ''))
            ? e.timeEnd : '',
          category: catIds[e.category] ? e.category : '',
          done: e.done === true,
          source: typeof e.source === 'string' ? e.source : 'manual'
        };
      });
  }

  /* 校验 + 收敛外部数据：结构坏了抛错，交给上层按「损坏」处理 */
  function normalizeState(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('数据不是对象');
    // 接受 v1 / v2 / v3
    if (raw.version !== 1 && raw.version !== 2 && raw.version !== STORE_VERSION) {
      throw new Error('未知的数据版本');
    }
    if (!Array.isArray(raw.links) || typeof raw.note !== 'string') {
      throw new Error('数据结构不完整');
    }

    const categories = normalizeCategories(
      raw.version === STORE_VERSION ? raw.categories : SEED.categories
    );

    let eventsRaw = raw.events;
    if (raw.version !== STORE_VERSION) {
      // v1 / v2 的 todos 变成「今天」的事件，分类先统一放第一类
      const fallback = categories.length ? categories[0].id : '';
      eventsRaw = (Array.isArray(raw.todos) ? raw.todos : []).map(function (t) {
        return {
          text: t && t.text,
          date: todayYmd(),
          time: '',
          category: fallback,
          done: t && t.done === true,
          source: 'legacy'
        };
      });
    }

    const links = raw.links
      .filter(function (l) {
        return l && typeof l.name === 'string' && typeof l.url === 'string' && isSafeUrl(l.url);
      })
      .slice(0, LIMITS.maxLinks)
      .map(function (l) {
        return {
          id: typeof l.id === 'string' && l.id ? l.id : makeId(),
          name: l.name.slice(0, 40),
          url: l.url
        };
      });

    return {
      version: STORE_VERSION,          // 旧版本读进来后就地升级
      seeded: raw.seeded !== false,
      profile: normalizeProfile(raw.profile),
      categories: categories,
      events: normalizeEvents(eventsRaw, categories),
      links: links,
      note: raw.note.slice(0, LIMITS.maxNoteLen)
    };
  }

  function loadState() {
    let raw = null;
    try {
      raw = localStorage.getItem(STORE_KEY);
    } catch (err) {
      // 无痕模式或隐私设置可能导致完全无法访问存储
      storeFault = 'write';
      return createSeedState();
    }

    if (raw === null) {
      // 第一次打开：写入示例数据，并立刻落盘，保证「示例只初始化一次」
      const seeded = createSeedState();
      state = seeded;
      save();
      return seeded;
    }

    try {
      const data = JSON.parse(raw);
      const normalized = normalizeState(data);

      // 旧结构升级后立刻写回一次，下次打开就不用再迁移
      if (data.version !== STORE_VERSION) {
        state = normalized;
        save();
      }
      return normalized;
    } catch (err) {
      // 解析失败：保留原始字符串，不覆盖，等用户决定是否重置
      brokenRaw = raw;
      storeFault = 'corrupt';
      return emptyState();
    }
  }

  /* 返回 true 表示「确实写进浏览器了」 */
  function save() {
    if (storeFault === 'corrupt') return false;

    const payload = JSON.stringify(state);
    try {
      localStorage.setItem(STORE_KEY, payload);
      // 读回校验：写进去的和读出来的不一致，就不能对用户说「已保存」
      if (localStorage.getItem(STORE_KEY) !== payload) throw new Error('写入校验失败');
      if (storeFault === 'write') {
        storeFault = null;
        renderBanner();
      }
      return true;
    } catch (err) {
      storeFault = 'write';
      renderBanner();
      return false;
    }
  }

  /* ===================== 3. URL 校验 ===================== */

  function normalizeUrl(input) {
    let value = String(input || '').trim();
    if (!value) return { ok: false, message: '请填写网址，例如 https://example.com' };

    if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value)) value = 'https://' + value;

    let parsed;
    try {
      parsed = new URL(value);
    } catch (err) {
      return { ok: false, message: '网址格式不正确，检查一下域名是否写全' };
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, message: '只支持 http:// 或 https:// 开头的网址' };
    }
    if (!parsed.hostname) return { ok: false, message: '网址缺少域名' };
    if (parsed.hostname !== 'localhost' && parsed.hostname.indexOf('.') === -1) {
      return { ok: false, message: '域名看起来不完整，例如 https://example.com' };
    }

    return { ok: true, url: parsed.href };
  }

  function isSafeUrl(url) {
    return normalizeUrl(url).ok;
  }

  /* ===================== 4. 小工具 ===================== */

  const $ = function (id) { return document.getElementById(id); };

  function timeNow() {
    return new Date().toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' });
  }

  function prefersReducedMotion() {
    return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  let toastTimer = null;
  function toast(message, kind) {
    const el = $('toast');
    el.textContent = message;
    el.dataset.kind = kind || 'info';
    el.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      el.classList.remove('is-visible');
    }, 3400);
  }

  function focusIfExists(id) {
    const el = id ? $(id) : null;
    if (el) el.focus();
    return !!el;
  }

  function setFieldError(input, errorEl, message) {
    errorEl.textContent = message;
    errorEl.hidden = false;
    input.setAttribute('aria-invalid', 'true');
  }

  /* ===================== 5. 视图状态 ===================== */
  // 只放内存，不写 localStorage：工作台打开时永远从「今天」开始
  let viewDate = todayYmd();
  let activeCategory = '';     // '' = 全部
  let manageMode = false;
  let editingCatId = null;

  /* ===================== 6. 渲染 ===================== */

  // 昵称只有一个来源：个人信息里的姓名。
  // 只有老数据里没有 profile 时才退回配置里的示例昵称。
  function currentName() {
    const p = state && state.profile;
    if (!p) return META.nickname || '';
    return p.name ? String(p.name).trim() : '';
  }

  // 标题模板里的 {name} 换成当前姓名；没有姓名就退回配置里的固定标题
  function heroTitle(name) {
    const tpl = META.titleTemplate;
    if (name && tpl && tpl.indexOf('{name}') >= 0) return tpl.split('{name}').join(name);
    return META.title;
  }

  function renderHeader() {
    const name = currentName();
    const title = heroTitle(name);
    document.title = title;
    $('siteTitle').textContent = title;

    const hello = $('nickname');
    if (name) {
      hello.textContent = '你好，' + name;
      hello.hidden = false;
    } else {
      hello.hidden = true;
    }

    const reminderWrap = $('reminderWrap');
    if (META.reminder) {
      $('reminder').textContent = META.reminder;
      reminderWrap.hidden = false;
    } else {
      reminderWrap.hidden = true;
    }

    refreshHeroDate();
    $('footerMeta').textContent = '数据保存在本地 · 版本 v' + STORE_VERSION;
  }

  function refreshHeroDate() {
    const now = new Date();
    $('todayDate').textContent =
      now.getFullYear() + '年' + (now.getMonth() + 1) + '月' + now.getDate() + '日 · ' + WEEKDAYS[now.getDay()];
  }

  /* ---- 个人信息 ---- */
  function renderProfile() {
    const p = state.profile || emptyProfile();

    setProfileRow('rowName', 'valName', p.name, '');
    setProfileRow('rowAge', 'valAge', p.age, p.age ? ' 岁' : '');
    setProfileRow('rowActs', 'valActs', p.activities, '');

    const isEmpty = !p.name && !p.age && !p.activities;
    $('profileView').hidden = isEmpty;
    $('profileEmpty').hidden = !isEmpty;

    const missing = [];
    if (!p.name) missing.push('姓名');
    if (!p.age) missing.push('年龄');
    if (!p.activities) missing.push('日常活动');

    const hint = $('profileHint');
    if (!isEmpty && missing.length) {
      hint.textContent = '还没填写：' + missing.join('、') + '。点右上角「编辑」补上。';
      hint.hidden = false;
    } else {
      hint.hidden = true;
    }
  }

  function setProfileRow(rowId, valId, value, suffix) {
    const row = $(rowId);
    const val = $(valId);
    if (!value) {
      row.hidden = true;
      val.textContent = '';
      return;
    }
    val.textContent = value + suffix;
    row.hidden = false;
  }

  /* ---- 日期条 ---- */
  function renderDateBar() {
    const today = todayYmd();
    const isToday = viewDate === today;

    $('dateLabel').textContent = isToday ? '今天 · ' + mdOf(viewDate) : mdOf(viewDate);
    $('dateSub').textContent = weekdayOf(viewDate) + (isToday ? '' : ' · 不是今天');
    $('datePick').value = viewDate;
    $('todayBtn').disabled = isToday;
  }

  /* ---- 事件 ---- */
  function catById(id) {
    return state.categories.find(function (c) { return c.id === id; }) || null;
  }

  function eventsOfDay(date) {
    return state.events.filter(function (e) { return e.date === date; });
  }

  function sortedEvents(list) {
    return list.slice().sort(function (a, b) {
      const at = a.time || '99:99';
      const bt = b.time || '99:99';
      if (at !== bt) return at < bt ? -1 : 1;
      return a.text.localeCompare(b.text, 'zh-Hans-CN');
    });
  }

  function renderEvents() {
    const dayAll = eventsOfDay(viewDate);
    const list = $('eventList');
    list.replaceChildren();

    // activeCategory: '' = 全部；'__none' = 未分类；其他 = 分类 id
    const shown = sortedEvents(dayAll.filter(function (e) {
      if (!activeCategory) return true;
      if (activeCategory === '__none') return !e.category;
      return e.category === activeCategory;
    }));

    shown.forEach(function (event) {
      list.appendChild(eventNode(event));
    });

    const done = dayAll.filter(function (e) { return e.done; }).length;
    $('eventStat').textContent = '已完成 ' + done + '/' + dayAll.length;

    // 空状态分三种：这天真的没事件 / 被分类筛没了 / 未分类里没有
    const empty = $('eventEmpty');
    if (shown.length === 0) {
      if (activeCategory === '__none') {
        empty.textContent = '这一天没有未分类的事件。点「全部」看回来。';
      } else if (activeCategory) {
        const cat = catById(activeCategory);
        empty.textContent = (cat ? '「' + cat.name + '」' : '这个分类')
          + '在这一天没有事件。点「全部」可以看回来。';
      } else {
        empty.textContent = '这一天还没有事件。可以直接在上面添加，或上传截图自动识别。';
      }
      empty.hidden = false;
    } else {
      empty.hidden = true;
    }
  }

  function eventNode(event) {
    const li = document.createElement('li');
    li.className = 'event-item' + (event.done ? ' is-done' : '');
    li.dataset.id = event.id;

    const checkId = 'event-chk-' + event.id;

    const check = document.createElement('input');
    check.type = 'checkbox';
    check.className = 'event-item__check';
    check.id = checkId;
    check.checked = event.done;
    check.dataset.act = 'toggle';

    const time = document.createElement('span');
    time.className = 'event-item__time';
    // 「10:00–11:30」比只显示开始时间更有用，考试、活动尤其明显
    time.textContent = event.time
      ? (event.timeEnd ? event.time + '–' + event.timeEnd : event.time)
      : '—';

    const label = document.createElement('label');
    label.className = 'event-item__text';
    label.htmlFor = checkId;
    label.textContent = event.text;          // 纯文本，不解析 HTML

    const cat = catById(event.category);
    const tag = document.createElement('span');
    tag.className = 'event-item__cat';
    if (cat) {
      const dot = document.createElement('i');
      dot.className = 'cat-dot';
      dot.style.background = cat.color;
      tag.appendChild(dot);
      tag.appendChild(document.createTextNode(cat.name));
    } else {
      tag.classList.add('is-none');
      tag.textContent = '未分类';
    }

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'icon-btn is-danger event-item__del';
    del.dataset.act = 'delete';
    del.setAttribute('aria-label', '删除事件：' + event.text);
    del.textContent = '删除';

    li.appendChild(check);
    li.appendChild(time);
    li.appendChild(label);
    li.appendChild(tag);
    li.appendChild(del);
    return li;
  }

  /* ---- 分类 ---- */
  function renderCategories() {
    const list = $('catList');
    list.replaceChildren();
    list.classList.toggle('is-managing', manageMode);

    const dayEvents = eventsOfDay(viewDate);
    const counts = {};
    dayEvents.forEach(function (e) {
      counts[e.category || ''] = (counts[e.category || ''] || 0) + 1;
    });

    // 「全部」永远排第一
    list.appendChild(catNode({
      id: '', name: '全部', color: '', count: dayEvents.length, isAll: true
    }));

    state.categories.forEach(function (cat) {
      list.appendChild(catNode({
        id: cat.id, name: cat.name, color: cat.color, count: counts[cat.id] || 0
      }));
    });

    // 未分类（历史数据或分类被删后）单独给一个入口，避免事件“消失”
    if (counts['']) {
      list.appendChild(catNode({ id: '__none', name: '未分类', color: '#b6ada0', count: counts[''] }));
    }

    $('catEmpty').hidden = state.categories.length > 0;
    $('catAddWrap').hidden = !manageMode;
    $('catManage').textContent = manageMode ? '完成' : '管理';
    $('catsSub').textContent = manageMode
      ? '可以改名字、颜色和关键词，也可以删除分类'
      : '点分类只看这一类；识别时按关键词自动归类';

    renderEventCatOptions();
  }

  function catNode(item) {
    const li = document.createElement('li');
    li.className = 'cat-item';
    li.dataset.id = item.id;

    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'cat-chip';
    chip.dataset.act = 'filter';
    chip.dataset.id = item.id;

    const active = item.isAll ? activeCategory === '' : activeCategory === item.id;
    if (active) chip.classList.add('is-active');
    chip.setAttribute('aria-pressed', active ? 'true' : 'false');

    if (item.color) {
      const dot = document.createElement('i');
      dot.className = 'cat-dot';
      dot.style.background = item.color;
      chip.appendChild(dot);
    }

    const name = document.createElement('span');
    name.className = 'cat-chip__name';
    name.textContent = item.name;
    chip.appendChild(name);

    const count = document.createElement('span');
    count.className = 'cat-chip__count';
    count.textContent = String(item.count);
    chip.appendChild(count);

    li.appendChild(chip);

    // 管理态才显示编辑 / 删除
    if (manageMode && !item.isAll && item.id !== '__none') {
      const actions = document.createElement('div');
      actions.className = 'cat-item__actions';

      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'icon-btn';
      edit.dataset.act = 'edit-cat';
      edit.textContent = '编辑';
      edit.setAttribute('aria-label', '编辑分类：' + item.name);

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'icon-btn is-danger';
      del.dataset.act = 'del-cat';
      del.textContent = '删除';
      del.setAttribute('aria-label', '删除分类：' + item.name);

      actions.appendChild(edit);
      actions.appendChild(del);
      li.appendChild(actions);
    }

    return li;
  }

  /* 事件表单里的分类下拉 */
  function renderEventCatOptions() {
    const select = $('eventCat');
    const current = select.value;
    select.replaceChildren();

    const none = document.createElement('option');
    none.value = '';
    none.textContent = '未分类';
    select.appendChild(none);

    state.categories.forEach(function (cat) {
      const opt = document.createElement('option');
      opt.value = cat.id;
      opt.textContent = cat.name;
      select.appendChild(opt);
    });

    // 尽量保留用户已经选中的分类
    if (current && state.categories.some(function (c) { return c.id === current; })) {
      select.value = current;
    }
  }

  /* ---- 链接 ---- */
  function renderLinks() {
    const list = $('linkList');
    list.replaceChildren();

    state.links.forEach(function (link) {
      list.appendChild(linkNode(link));
    });

    $('linkCount').textContent = state.links.length + '/' + LIMITS.maxLinks;
    $('linkEmpty').hidden = state.links.length !== 0;
    syncLinkForm();
  }

  function linkNode(link) {
    const li = document.createElement('li');
    li.className = 'link-item';
    li.dataset.id = link.id;

    const open = document.createElement('a');
    open.className = 'link-item__open';
    open.href = link.url;
    open.target = '_blank';
    open.rel = 'noopener noreferrer';   // 新标签页拿不到本页的 window.opener
    open.setAttribute('aria-label', '打开 ' + link.name + '（新标签页）');

    const name = document.createElement('span');
    name.className = 'link-item__name';
    name.textContent = link.name;

    const url = document.createElement('span');
    url.className = 'link-item__url';
    url.textContent = prettyHost(link.url);

    open.appendChild(name);
    open.appendChild(url);

    const actions = document.createElement('div');
    actions.className = 'link-item__actions';

    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'icon-btn';
    edit.dataset.act = 'edit';
    edit.textContent = '编辑';
    edit.setAttribute('aria-label', '编辑链接：' + link.name);

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'icon-btn is-danger';
    del.dataset.act = 'delete';
    del.textContent = '删除';
    del.setAttribute('aria-label', '删除链接：' + link.name);

    actions.appendChild(edit);
    actions.appendChild(del);

    li.appendChild(open);
    li.appendChild(actions);
    return li;
  }

  function prettyHost(url) {
    try {
      const u = new URL(url);
      return u.host + (u.pathname === '/' ? '' : u.pathname);
    } catch (err) {
      return url;
    }
  }

  /* ---- 随手记 ---- */
  function renderNote() {
    const area = $('noteArea');
    area.value = state.note;
    updateNoteCounter();
    if (state.note) {
      setSaveState('saved', '已载入上次保存的内容');
    } else {
      setSaveState('idle', '还没写内容');
    }
  }

  function setSaveState(kind, text) {
    const el = $('noteState');
    el.dataset.state = kind;
    el.textContent = text;
  }

  function updateNoteCounter() {
    const len = $('noteArea').value.length;
    const counter = $('noteCounter');
    counter.textContent = len + '/' + LIMITS.maxNoteLen;
    counter.classList.toggle('is-warn', len > LIMITS.maxNoteLen * 0.9);
  }

  /* ---- 存储异常横幅 ---- */
  function renderBanner() {
    const banner = $('storageBanner');
    if (!storeFault) {
      banner.hidden = true;
      return;
    }
    banner.hidden = false;
    const action = $('bannerAction');

    if (storeFault === 'corrupt') {
      $('bannerTitle').textContent = '本地数据读取失败，本次不会写入';
      $('bannerText').textContent =
        '浏览器里的数据无法解析。为了不覆盖它，页面暂时显示空白工作台。你可以先把原数据备份到另一个 key，再重置。';
      action.hidden = false;
      action.textContent = '备份并重置';
    } else {
      $('bannerTitle').textContent = '保存失败：改动只在当前页面有效';
      $('bannerText').textContent =
        '浏览器存储不可用或空间已满（无痕模式也会这样）。刷新后这次的内容会丢失，请换普通窗口或清理本站数据后重试。';
      action.hidden = true;
    }
  }

  /* ===================== 7. 交互：日期 ===================== */

  function goToDate(date) {
    if (!parseYmd(date)) return;
    viewDate = date;
    renderDateBar();
    renderEvents();
    renderCategories();
  }

  function stepDay(delta) {
    goToDate(shiftYmd(viewDate, delta));
  }

  /* ===================== 8. 交互：事件 ===================== */

  function clearEventError() {
    $('eventError').hidden = true;
    $('eventText').removeAttribute('aria-invalid');
  }

  function handleAddEvent(event) {
    event.preventDefault();
    clearEventError();

    const text = $('eventText').value.trim();
    if (!text) {
      $('eventError').textContent = '写点内容再添加，空白不会保存。';
      $('eventError').hidden = false;
      $('eventText').setAttribute('aria-invalid', 'true');
      $('eventText').focus();
      return;
    }

    state.events.push({
      id: makeId(),
      text: text.slice(0, LIMITS.maxEventLen),
      date: viewDate,
      time: $('eventTime').value || '',
      category: $('eventCat').value || '',
      done: false,
      source: 'manual'
    });

    const saved = save();
    $('eventText').value = '';
    $('eventText').focus();
    renderEvents();
    renderCategories();

    if (saved) toast('已添加到 ' + mdOf(viewDate));
    else toast('添加了，但保存失败：刷新后会丢失', 'error');
  }

  function toggleEvent(id, done) {
    const item = state.events.find(function (e) { return e.id === id; });
    if (!item) return;

    item.done = done;

    const li = document.querySelector('.event-item[data-id="' + id + '"]');
    if (li) li.classList.toggle('is-done', done);

    const dayAll = eventsOfDay(viewDate);
    const doneCount = dayAll.filter(function (e) { return e.done; }).length;
    $('eventStat').textContent = '已完成 ' + doneCount + '/' + dayAll.length;

    if (!save()) toast('状态改了，但保存失败：刷新后会回到原来的样子', 'error');
  }

  function deleteEvent(id) {
    const index = state.events.findIndex(function (e) { return e.id === id; });
    if (index === -1) return;

    state.events.splice(index, 1);
    const saved = save();
    renderEvents();
    renderCategories();
    focusIfExists('eventText');

    if (saved) toast('已删除这条事件');
    else toast('删除了，但保存失败：刷新后会回来', 'error');
  }

  /* ===================== 9. 交互：分类 ===================== */

  function clearCatErrors() {
    $('catNameError').hidden = true;
    $('catName').removeAttribute('aria-invalid');
  }

  function openCatForm(catId) {
    editingCatId = catId || null;
    const cat = catId ? catById(catId) : null;

    $('catName').value = cat ? cat.name : '';
    $('catColor').value = cat ? cat.color : DEFAULT_COLORS[state.categories.length % DEFAULT_COLORS.length];
    $('catKeywords').value = cat ? cat.keywords.join(', ') : '';

    clearCatErrors();
    $('catFormTitle').textContent = cat ? '编辑分类' : '新增分类';
    $('catSubmit').textContent = cat ? '保存修改' : '保存分类';
    $('catForm').hidden = false;
    $('catAddWrap').hidden = true;
    $('catName').focus();
  }

  function closeCatForm() {
    editingCatId = null;
    clearCatErrors();
    $('catForm').hidden = true;
    $('catAddWrap').hidden = !manageMode;
  }

  function handleCatSubmit(event) {
    event.preventDefault();
    clearCatErrors();

    const name = $('catName').value.trim();
    if (!name) {
      setFieldError($('catName'), $('catNameError'), '给分类起个名字，例如「课程」。');
      $('catName').focus();
      return;
    }

    const keywords = $('catKeywords').value
      .split(/[,，、\s]+/)
      .map(function (w) { return w.trim().slice(0, 20); })
      .filter(Boolean)
      .slice(0, LIMITS.maxCatWords);

    const color = /^#[0-9a-fA-F]{6}$/.test($('catColor').value) ? $('catColor').value : DEFAULT_COLORS[0];
    const wasEditing = !!editingCatId;

    if (editingCatId) {
      const cat = catById(editingCatId);
      if (cat) {
        cat.name = name.slice(0, LIMITS.maxCatNameLen);
        cat.color = color;
        cat.keywords = keywords;
      }
    } else {
      state.categories.push({
        id: 'c' + makeId(),
        name: name.slice(0, LIMITS.maxCatNameLen),
        color: color,
        keywords: keywords
      });
    }

    const saved = save();
    closeCatForm();
    renderCategories();
    renderEvents();

    if (saved) toast(wasEditing ? '分类已保存' : '已新增分类「' + name.slice(0, 6) + '」');
    else toast('分类改了，但保存失败：刷新后会丢', 'error');
  }

  function deleteCategory(catId) {
    const cat = catById(catId);
    if (!cat) return;

    if (state.categories.length <= 1) {
      toast('至少要留一个分类，不然事件无处安放', 'error');
      return;
    }

    const used = state.events.filter(function (e) { return e.category === catId; }).length;
    if (used && !window.confirm('「' + cat.name + '」下还有 ' + used + ' 个事件，删除后这些事件会变成「未分类」。继续吗？')) {
      return;
    }

    state.categories = state.categories.filter(function (c) { return c.id !== catId; });
    state.events.forEach(function (e) {
      if (e.category === catId) e.category = '';
    });
    if (activeCategory === catId) activeCategory = '';
    if (editingCatId === catId) closeCatForm();

    const saved = save();
    renderCategories();
    renderEvents();

    if (saved) toast('已删除分类「' + cat.name.slice(0, 8) + '」');
    else toast('删除了，但保存失败：刷新后会回来', 'error');
  }

  /* ===================== 10. 交互：截图识别 =====================
   * 流程：选图/拖图 → 本机 OCR → 文本解析 → 可编辑的预览 → 确认后才写入
   * 识别库（tesseract.js）是本地文件，第一次用才加载，图片不会上传。
   */

  let tesseractLoading = null;
  let ocrWorker = null;
  let ocrCandidates = null;

  function loadTesseract() {
    if (window.Tesseract) return Promise.resolve();
    if (tesseractLoading) return tesseractLoading;

    tesseractLoading = new Promise(function (resolve, reject) {
      const script = document.createElement('script');
      script.src = 'assets/vendor/tesseract/tesseract.min.js';
      script.onload = function () { resolve(); };
      script.onerror = function () {
        tesseractLoading = null;
        reject(new Error('识别库加载失败'));
      };
      document.head.appendChild(script);
    });
    return tesseractLoading;
  }

  const OCR_STATUS = {
    'loading tesseract core': '加载识别核心（首次约几秒）…',
    'initializing tesseract': '初始化识别引擎…',
    'loading language traineddata': '加载中文模型…',
    'initializing api': '准备中…',
    'recognizing text': '正在识别文字…'
  };

  function setOcrProgress(ratio, message) {
    const fill = $('ocrFill');
    fill.style.width = Math.max(0, Math.min(1, ratio)) * 100 + '%';
    if (message) $('ocrMsg').textContent = message;
  }

  function showOcrStatus(show) {
    $('ocrStatus').hidden = !show;
  }

  async function getOcrWorker() {
    if (ocrWorker) return ocrWorker;
    await loadTesseract();

    ocrWorker = await window.Tesseract.createWorker(['chi_sim', 'eng'], 1, {
      workerPath: 'assets/vendor/tesseract/worker.min.js',
      corePath: 'assets/vendor/tesseract/',
      langPath: 'assets/vendor/tesseract/lang',
      gzip: true,
      logger: function (m) {
        const text = OCR_STATUS[m.status] || m.status;
        setOcrProgress(m.progress || 0, text);
      }
    });
    return ocrWorker;
  }

  /* ---- 识别前的图片预处理 ----
   * 手机截图里的正文只有 28~34px 高，直接识别错误率很高：
   * 实测「跑步机」会被认成「哆步机」、「10:00-11:30」会丢冒号。
   * 放大 + 灰度 + 拉对比度之后，这两处都对了，噪声行也明显变少。
   * 深色模式截图（深底浅字）再加一步反色，否则整块识别成空白。
   *
   * 倍数不是越大越好：把本来就清晰的 34px 字再放大 3 倍，
   * 二次插值反而会把笔画糊掉（「11月5日」的 5 会变成「?」）。
   * 所以一次识别跑两种倍数，谁认出来的条目多用谁。
   */
  const OCR_MAX_SIDE = 9000;
  const OCR_MAX_PIXELS = 36e6;
  const OCR_SCALES = [3, 1];

  /* mode：
   *   'gray'  —— 灰度 + 对比拉伸。适合聊天截图（白底深字），小字更清楚。
   *   'color' —— 保留原色，只放大。课表这类「彩色块 + 白字」的图必须用这个，
   *              灰度拉伸会把浅色底拉到接近纯白，白字直接消失（实测行数从 42 掉到 23）。
   */
  async function preprocessForOcr(file, hint, mode) {
    const wantColor = mode === 'color';
    try {
      const bitmap = await createImageBitmap(file);
      const w = bitmap.width;
      const h = bitmap.height;
      if (!w || !h) return { file: file, image: null };

      let scale = hint || 3;
      scale = Math.min(scale, OCR_MAX_SIDE / Math.max(w, h));
      scale = Math.min(scale, Math.sqrt(OCR_MAX_PIXELS / (w * h)));
      if (!isFinite(scale) || scale < 1) scale = 1;

      const cw = Math.round(w * scale);
      const ch = Math.round(h * scale);
      const canvas = document.createElement('canvas');
      canvas.width = cw;
      canvas.height = ch;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bitmap, 0, 0, cw, ch);
      if (bitmap.close) bitmap.close();

      const img = ctx.getImageData(0, 0, cw, ch);
      const px = img.data;
      let outImage = img;
      if (wantColor) {
        // 彩色原样：像素不动，只有放大。深色模式的彩色表格再加一步反色。
        let sum = 0, n = 0;
        for (let i = 0; i < px.length; i += 4 * 97) {
          sum += 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
          n++;
        }
        if (sum / n < 110) {
          for (let i = 0; i < px.length; i += 4) {
            px[i] = 255 - px[i];
            px[i + 1] = 255 - px[i + 1];
            px[i + 2] = 255 - px[i + 2];
          }
          ctx.putImageData(img, 0, 0);
        }
      } else {
        // 先估一下整体亮度，判断是不是深色模式
        let sum = 0;
        for (let i = 0; i < px.length; i += 4 * 97) {
          sum += 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
        }
        const dark = sum / Math.ceil(px.length / (4 * 97)) < 110;

        for (let i = 0; i < px.length; i += 4) {
          let g = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
          if (dark) g = 255 - g;
          g = Math.max(0, Math.min(255, (g - 110) * 1.35 + 128));
          px[i] = px[i + 1] = px[i + 2] = g;
        }
        ctx.putImageData(img, 0, 0);
        outImage = null;
      }

      const blob = await new Promise(function (resolve) { canvas.toBlob(resolve, 'image/png'); });
      if (!blob) return { file: file, image: outImage, canvas: canvas };
      return { file: new File([blob], 'ocr-prep.png', { type: 'image/png' }), image: outImage, canvas: canvas };
    } catch (err) {
      // 预处理失败就退回原图，不影响正常识别
      return { file: file, image: null };
    }
  }

  /* 彩色表格里的课名是「白字 + 彩色底」，直接识别会丢字
   * （实测「马克思主义基本原理」只剩「本原理」、「数据结构」只剩「构全」）。
   * 做法：先在彩色图上找出所有色块，再把每个色块内部按「白度」二值化 ——
   * 白字变黑、彩底变白，其余区域（顶部星期行、左侧节次列）保持原样。
   * 这样一次 OCR 既能读表头的深色字，也能读块里的白字。
   * 注意：色块位置必须从彩色图上取，二值化之后就没有颜色可用了。
   */
  async function makeBlockBinary(canvas, image) {
    try {
      const W = image.width, H = image.height;
      const data = image.data;
      const isFillAt = function (i) {
        const r = data[i], g = data[i + 1], b = data[i + 2];
        const mn = Math.min(r, g, b), mx = Math.max(r, g, b);
        return mn < 238 && mx - mn > 10;
      };

      // ① 缩小 12 倍找连通块，避免在全尺寸上跑 BFS
      const step = 12;
      const mw = Math.floor(W / step), mh = Math.floor(H / step);
      const mask = new Uint8Array(mw * mh);
      for (let y = 0; y < mh; y++) {
        for (let x = 0; x < mw; x++) {
          mask[y * mw + x] = isFillAt(((y * step) * W + x * step) * 4) ? 1 : 0;
        }
      }
      const seen = new Uint8Array(mw * mh);
      const rects = [];
      for (let y = 0; y < mh; y++) {
        for (let x = 0; x < mw; x++) {
          const k = y * mw + x;
          if (!mask[k] || seen[k]) continue;
          const queue = [k];
          seen[k] = 1;
          let head = 0, minx = x, maxx = x, miny = y, maxy = y, area = 0;
          while (head < queue.length) {
            const cur = queue[head++];
            const cy = Math.floor(cur / mw), cx = cur - cy * mw;
            area++;
            if (cx < minx) minx = cx;
            if (cx > maxx) maxx = cx;
            if (cy < miny) miny = cy;
            if (cy > maxy) maxy = cy;
            if (cx > 0 && mask[cur - 1] && !seen[cur - 1]) { seen[cur - 1] = 1; queue.push(cur - 1); }
            if (cx < mw - 1 && mask[cur + 1] && !seen[cur + 1]) { seen[cur + 1] = 1; queue.push(cur + 1); }
            if (cy > 0 && mask[cur - mw] && !seen[cur - mw]) { seen[cur - mw] = 1; queue.push(cur - mw); }
            if (cy < mh - 1 && mask[cur + mw] && !seen[cur + mw]) { seen[cur + mw] = 1; queue.push(cur + mw); }
          }
          if (area > 40 && maxx - minx > 8 && maxy - miny > 8) {
            rects.push({ x0: minx * step, y0: miny * step, x1: (maxx + 1) * step, y1: (maxy + 1) * step, area: area });
          }
        }
      }
      if (!rects.length) return null;
      rects.sort(function (a, b) { return b.area - a.area; });

      // ② 在副本上二值化，彩色图要保持不动（后面还要用它找色块）
      const out = document.createElement('canvas');
      out.width = W;
      out.height = H;
      const octx = out.getContext('2d', { willReadFrequently: true });
      octx.drawImage(canvas, 0, 0);
      const outImg = octx.getImageData(0, 0, W, H);
      const op = outImg.data;

      rects.slice(0, 80).forEach(function (r) {
        if (r.area > mw * mh * 0.4) return;        // 整页底色，不是课程块
        let lo = 255, hi = 0;
        const hist = new Array(8).fill(0);
        for (let y = r.y0; y < r.y1; y += 3) {
          for (let x = r.x0; x < r.x1; x += 3) {
            const i = (y * W + x) * 4;
            const w = Math.min(data[i], data[i + 1], data[i + 2]);
            if (w < lo) lo = w;
            if (w > hi) hi = w;
            hist[Math.min(7, w >> 5)]++;
          }
        }
        // 中位白色度：接近纯白说明是「白底深字」区域（表头、左侧节次列），
        // 这种区域本来就好认，再二值化会把它反转成黑底，反而全丢
        const total = hist.reduce(function (a, b) { return a + b; }, 0);
        let acc = 0, median = 255;
        for (let k = 0; k < 8; k++) {
          acc += hist[k];
          if (acc >= total / 2) { median = k * 32 + 16; break; }
        }
        if (median >= 236) return;                 // 白底深字，跳过
        if (hi - lo < 25) return;                  // 没有文字对比，跳过

        const thr = Math.min(254, lo + Math.max(18, (hi - lo) * 0.55));
        for (let y = r.y0; y < r.y1; y++) {
          for (let x = r.x0; x < r.x1; x++) {
            const i = (y * W + x) * 4;
            const w = Math.min(data[i], data[i + 1], data[i + 2]);
            const v = w >= thr ? 0 : 255;
            op[i] = op[i + 1] = op[i + 2] = v;
          }
        }
      });
      octx.putImageData(outImg, 0, 0);

      const blob = await new Promise(function (resolve) { out.toBlob(resolve, 'image/png'); });
      if (!blob) return null;
      return new File([blob], 'ocr-binary.png', { type: 'image/png' });
    } catch (err) {
      return null;
    }
  }

  /* 是不是「彩色表格」？
   * 判据：缩小后，存在若干列上有很长的连续彩色像素（色块）。
   * 聊天截图的气泡只有几行高，不会形成长竖条，所以不会被误判。
   */
  async function looksLikeTable(file) {
    try {
      const bitmap = await createImageBitmap(file);
      const scale = 180 / Math.max(1, bitmap.width);
      const cw = Math.max(1, Math.round(bitmap.width * scale));
      const ch = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = cw;
      canvas.height = ch;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(bitmap, 0, 0, cw, ch);
      if (bitmap.close) bitmap.close();
      const d = ctx.getImageData(0, 0, cw, ch).data;
      const need = Math.round(ch * 0.18);

      let longCols = 0;
      for (let x = 0; x < cw; x++) {
        let run = 0, best = 0;
        for (let y = 0; y < ch; y++) {
          const i = (y * cw + x) * 4;
          const r = d[i], g = d[i + 1], b = d[i + 2];
          const mn = Math.min(r, g, b), mx = Math.max(r, g, b);
          run = (mn < 238 && mx - mn > 10) ? run + 1 : 0;
          if (run > best) best = run;
        }
        if (best >= need) longCols++;
      }
      return longCols >= 3;
    } catch (err) {
      return false;
    }
  }

  async function handleImageFile(file) {
    if (!file) return;
    if (!/^image\//.test(file.type || '')) {
      toast('请选择图片文件（PNG / JPG）', 'error');
      return;
    }

    $('ocrResult').hidden = true;
    showOcrStatus(true);
    setOcrProgress(0, '读取图片…');

    try {
      const preview = $('ocrPreview');
      preview.src = URL.createObjectURL(file);
      preview.hidden = false;

      setOcrProgress(0.1, '放大并增强图片…');
      const worker = await getOcrWorker();

      const parseText = function (raw) {
        return window.WBParse.extractEvents(raw, {
          today: new Date(),
          categories: state.categories,
          scheduleCategory: (state.categories.find(function (c) { return c.name === '课程'; }) || {}).id || ''
        });
      };

      const isTable = await looksLikeTable(file);
      let candidates = null;
      let text = '';

      /* ---------- 路线 A：彩色表格（课表）----------
       * 用彩色原图识别，拿到逐词坐标，交给 grid.js 按行列还原。
       * 只有真的能定出「星期列 + 节次行」才算成功，否则退回路线 B。 */
      if (isTable) {
        setOcrProgress(0.2, '看起来是课程表，先认表头和左侧节次…');
        const prep = await preprocessForOcr(file, 3, 'color');
        // 第一遍：彩色原图 —— 用来定位星期列、节次行和时间（这一遍读数最准）
        const resA = await worker.recognize(prep.file);
        const wordsA = (resA && resA.data && resA.data.words) || [];

        // 第二遍：把色块内部的白字转成黑字白底再认 —— 专门用来读课程名
        let wordsB = [];
        let textB = '';
        if (prep.canvas && prep.image && wordsA.length) {
          setOcrProgress(0.45, '再认一遍课程名…');
          const binFile = await makeBlockBinary(prep.canvas, prep.image);
          if (binFile) {
            const resB = await worker.recognize(binFile);
            wordsB = (resB && resB.data && resB.data.words) || [];
            textB = (resB && resB.data && resB.data.text) || '';
          }
        }
        text = textB || (resA && resA.data && resA.data.text) || '';

        if (prep.image && wordsA.length && window.WBGrid) {
          const grid = window.WBGrid.extract({
            words: wordsA.map(function (w) {
              return { t: w.text, x0: w.bbox.x0, y0: w.bbox.y0, x1: w.bbox.x1, y1: w.bbox.y1, c: w.confidence };
            }),
            textWords: wordsB.map(function (w) {
              return { t: w.text, x0: w.bbox.x0, y0: w.bbox.y0, x1: w.bbox.x1, y1: w.bbox.y1, c: w.confidence };
            }),
            image: prep.image,
            today: new Date(),
            categories: state.categories,
            scheduleCategory: (state.categories.find(function (c) { return c.name === '课程'; }) || {}).id || ''
          });
          if (grid && grid.events && grid.events.length) {
            candidates = grid.events;
            $('ocrRawText').textContent =
              '【按课表网格还原】' + grid.events.length + ' 个课程块\n\n' + text.slice(0, 1800);
          }
        }
      }

      /* ---------- 路线 B：按行读文本（聊天截图、通知）---------- */
      if (!candidates) {
        let best = null;
        for (let pass = 0; pass < OCR_SCALES.length; pass++) {
          setOcrProgress(
            0.15 + pass * 0.3,
            pass === 0 ? '正在识别文字…' : '换一种清晰度再认一遍…'
          );
          const prep = await preprocessForOcr(file, OCR_SCALES[pass], 'gray');
          const result = await worker.recognize(prep.file);
          const raw = (result && result.data && result.data.text) || '';
          const cands = parseText(raw);
          const score = cands.filter(function (c) { return c.confidence > 0; }).length;
          if (!best || score > best.score) {
            best = { score: score, text: raw, cands: cands };
          }
          if (isTable && score >= 3) break;      // 表格图走文本也能出几条，别再耗一次
        }
        text = best.text;
        candidates = best.cands;
        $('ocrRawText').textContent = text.slice(0, 2000);   // 纯文本，供排查用
      }

      showOcrStatus(false);

      if (!candidates.length) {
        toast('没认出可用的条目，换张更清晰的截图，或直接手动添加', 'error');
        $('ocrMsg').textContent = '没有识别出事件。图片太模糊、字太小，或内容里没有「时间 + 事情」时会出现这种情况。';
        showOcrStatus(true);
        return;
      }

      renderOcrResult(candidates);
    } catch (err) {
      showOcrStatus(false);
      toast('识别失败：' + (err && err.message ? err.message : '未知错误'), 'error');
      setOcrProgress(0, '识别失败，可以再试一次或手动添加。');
      showOcrStatus(true);
    }
  }

  function renderOcrResult(candidates) {
    ocrCandidates = candidates;
    const list = $('ocrList');
    list.replaceChildren();

    $('ocrResultTitle').textContent = '识别出 ' + candidates.length + ' 条，确认一下再加进去';

    candidates.forEach(function (item, index) {
      list.appendChild(ocrRow(item, index));
    });

    $('ocrResult').hidden = false;
  }

  function ocrRow(item, index) {
    const li = document.createElement('li');
    li.className = 'ocr-item';
    li.dataset.index = String(index);

    const head = document.createElement('div');
    head.className = 'ocr-item__head';

    const checkId = 'ocr-chk-' + index;
    const check = document.createElement('input');
    check.type = 'checkbox';
    check.className = 'ocr-item__check';
    check.id = checkId;
    check.checked = true;

    const label = document.createElement('label');
    label.className = 'ocr-item__label';
    label.htmlFor = checkId;
    label.textContent = '第 ' + (index + 1) + ' 条';

    head.appendChild(check);
    head.appendChild(label);

    // 事项
    const textField = document.createElement('div');
    textField.className = 'field ocr-item__text';
    const textLabel = document.createElement('label');
    textLabel.className = 'field__label';
    textLabel.htmlFor = 'ocr-text-' + index;
    textLabel.textContent = '事项';
    const textInput = document.createElement('input');
    textInput.className = 'input';
    textInput.id = 'ocr-text-' + index;
    textInput.value = item.text;
    textInput.maxLength = LIMITS.maxEventLen;
    textField.appendChild(textLabel);
    textField.appendChild(textInput);

    // 日期
    const dateField = document.createElement('div');
    dateField.className = 'field ocr-item__date';
    const dateLabel = document.createElement('label');
    dateLabel.className = 'field__label';
    dateLabel.htmlFor = 'ocr-date-' + index;
    dateLabel.textContent = '日期';
    const dateInput = document.createElement('input');
    dateInput.className = 'input';
    dateInput.type = 'date';
    dateInput.id = 'ocr-date-' + index;
    dateInput.value = parseYmd(item.date) ? item.date : viewDate;
    dateField.appendChild(dateLabel);
    dateField.appendChild(dateInput);

    // 时间
    const timeField = document.createElement('div');
    timeField.className = 'field ocr-item__time';
    const timeLabel = document.createElement('label');
    timeLabel.className = 'field__label';
    timeLabel.htmlFor = 'ocr-time-' + index;
    timeLabel.textContent = '时间';
    const timeInput = document.createElement('input');
    timeInput.className = 'input';
    timeInput.type = 'time';
    timeInput.id = 'ocr-time-' + index;
    timeInput.value = item.time || '';
    // 识别出的结束时间（考试 10:00–11:30）挂在输入框上，
    // 手动改过开始时间就自动作废，避免出现「改了开始、结束还是旧的」
    if (item.timeEnd) {
      timeInput.dataset.timeEnd = item.timeEnd;
      const endTag = document.createElement('span');
      endTag.className = 'ocr-time-end';
      endTag.textContent = '至 ' + item.timeEnd;
      timeInput.addEventListener('input', function () {
        delete timeInput.dataset.timeEnd;
        endTag.remove();
      });
      timeField.appendChild(timeLabel);
      const box = document.createElement('div');
      box.className = 'ocr-time-wrap';
      box.appendChild(timeInput);
      box.appendChild(endTag);
      timeField.appendChild(box);
    } else {
      timeField.appendChild(timeLabel);
      timeField.appendChild(timeInput);
    }

    // 分类
    const catField = document.createElement('div');
    catField.className = 'field ocr-item__cat';
    const catLabel = document.createElement('label');
    catLabel.className = 'field__label';
    catLabel.htmlFor = 'ocr-cat-' + index;
    catLabel.textContent = '分类';
    const select = document.createElement('select');
    select.className = 'input';
    select.id = 'ocr-cat-' + index;

    const none = document.createElement('option');
    none.value = '';
    none.textContent = '未分类';
    select.appendChild(none);

    state.categories.forEach(function (cat) {
      const opt = document.createElement('option');
      opt.value = cat.id;
      opt.textContent = cat.name;
      select.appendChild(opt);
    });
    select.value = item.category || '';

    catField.appendChild(catLabel);
    catField.appendChild(select);

    li.appendChild(head);
    li.appendChild(textField);
    li.appendChild(dateField);
    li.appendChild(timeField);
    li.appendChild(catField);
    return li;
  }

  function confirmOcr() {
    const rows = Array.prototype.slice.call(document.querySelectorAll('#ocrList .ocr-item'));
    const added = [];

    rows.forEach(function (row) {
      const check = row.querySelector('.ocr-item__check');
      if (!check || !check.checked) return;

      const text = row.querySelector('.ocr-item__text .input').value.trim();
      if (!text) return;

      const date = row.querySelector('.ocr-item__date .input').value;
      const timeInput = row.querySelector('.ocr-item__time .input');
      const time = timeInput.value;
      const category = row.querySelector('.ocr-item__cat .input').value;

      added.push({
        id: makeId(),
        text: text.slice(0, LIMITS.maxEventLen),
        date: parseYmd(date) ? date : todayYmd(),
        time: /^([01]\d|2[0-3]):[0-5]\d$/.test(time) ? time : '',
        timeEnd: (timeInput.dataset.timeEnd && /^([01]\d|2[0-3]):[0-5]\d$/.test(timeInput.dataset.timeEnd))
          ? timeInput.dataset.timeEnd : '',
        category: category,
        done: false,
        source: 'image'
      });
    });

    if (!added.length) {
      toast('至少勾选一条，并填上要做什么', 'error');
      return;
    }

    state.events = state.events.concat(added);
    const saved = save();

    clearOcr();

    // 跳到最早的一条那天，让人马上看到结果
    const earliest = added.map(function (e) { return e.date; }).sort()[0];
    viewDate = earliest || viewDate;
    activeCategory = '';
    renderDateBar();
    renderEvents();
    renderCategories();

    if (saved) toast('已加入 ' + added.length + ' 条事件');
    else toast('加入了，但保存失败：刷新后会丢', 'error');
  }

  function clearOcr() {
    ocrCandidates = null;
    $('ocrResult').hidden = true;
    $('ocrList').replaceChildren();
    $('ocrFile').value = '';
    const preview = $('ocrPreview');
    if (preview.src && preview.src.indexOf('blob:') === 0) URL.revokeObjectURL(preview.src);
    preview.removeAttribute('src');
    preview.hidden = true;
    showOcrStatus(false);
    setOcrProgress(0, '');
  }

  /* ===================== 11. 交互：链接 ===================== */

  let editingLinkId = null;

  function syncLinkForm() {
    const full = state.links.length >= LIMITS.maxLinks;
    const locked = full && !editingLinkId;

    $('linkName').disabled = locked;
    $('linkUrl').disabled = locked;
    $('linkSubmit').disabled = locked;

    $('linkFormTitle').textContent = editingLinkId ? '编辑链接' : '新增链接';
    $('linkSubmit').textContent = editingLinkId ? '保存修改' : '添加链接';
    $('linkCancel').hidden = !editingLinkId;

    const hint = $('linkLimitHint');
    hint.hidden = !full;
    hint.textContent = full
      ? '已有 ' + LIMITS.maxLinks + ' 个链接（上限），先删除一个再添加。'
      : '';
  }

  function clearLinkErrors() {
    [['linkName', 'linkNameError'], ['linkUrl', 'linkUrlError']].forEach(function (pair) {
      $(pair[1]).hidden = true;
      $(pair[0]).removeAttribute('aria-invalid');
    });
  }

  function handleSubmitLink(event) {
    event.preventDefault();
    clearLinkErrors();

    const nameInput = $('linkName');
    const urlInput = $('linkUrl');
    const name = nameInput.value.trim();
    const urlChecked = normalizeUrl(urlInput.value);

    let ok = true;
    if (!name) {
      setFieldError(nameInput, $('linkNameError'), '请填写名称，例如「MDN」。');
      ok = false;
    }
    if (!urlChecked.ok) {
      setFieldError(urlInput, $('linkUrlError'), urlChecked.message);
      ok = false;
    }
    if (!ok) {
      (name ? urlInput : nameInput).focus();
      return;
    }

    let message;
    if (editingLinkId) {
      const link = state.links.find(function (l) { return l.id === editingLinkId; });
      if (link) {
        link.name = name.slice(0, 40);
        link.url = urlChecked.url;
        message = '已保存修改「' + link.name + '」';
      }
    } else {
      if (state.links.length >= LIMITS.maxLinks) {
        toast('最多只能放 ' + LIMITS.maxLinks + ' 个链接', 'error');
        return;
      }
      state.links.push({ id: makeId(), name: name.slice(0, 40), url: urlChecked.url });
      message = '已添加「' + name.slice(0, 20) + '」';
    }

    const saved = save();
    resetLinkForm();
    renderLinks();
    $('linkName').focus();

    if (saved) toast(message);
    else toast('操作完成，但保存失败：刷新后会丢失', 'error');
  }

  function startEditLink(id) {
    const link = state.links.find(function (l) { return l.id === id; });
    if (!link) return;

    editingLinkId = id;
    clearLinkErrors();
    $('linkName').value = link.name;
    $('linkUrl').value = link.url;
    syncLinkForm();
    $('linkName').focus();

    $('linkForm').scrollIntoView({
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      block: 'nearest'
    });
  }

  function resetLinkForm() {
    editingLinkId = null;
    $('linkName').value = '';
    $('linkUrl').value = '';
    clearLinkErrors();
    syncLinkForm();
  }

  function deleteLink(id) {
    const index = state.links.findIndex(function (l) { return l.id === id; });
    if (index === -1) return;

    const removed = state.links[index];
    state.links.splice(index, 1);
    if (editingLinkId === id) resetLinkForm();

    const saved = save();
    renderLinks();

    if (saved) toast('已删除「' + removed.name + '」');
    else toast('删除了，但保存失败：刷新后会回来', 'error');
  }

  /* ===================== 数据备份与恢复 =====================
   * 纯本地功能：导出一个 .json 文件，由用户自己保存到手机或网盘。
   * 导入时复用 normalizeState 做校验，坏文件、旧版本文件都能安全处理。
   */

  const BACKUP_TAG = 'workbench-backup';

  function backupFileName() {
    return '工作台备份-' + todayYmd() + '.json';
  }

  /* 把当前 state 打包成文件下载，不经过任何网络 */
  function exportBackup() {
    flushNote();

    const payload = {
      tag: BACKUP_TAG,
      version: STORE_VERSION,
      exportedAt: new Date().toISOString(),
      data: state
    };

    let url = '';
    try {
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = backupFileName();
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } catch (err) {
      toast('导出失败：这个浏览器不支持直接下载文件', 'error');
      return;
    }

    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    $('backupState').textContent = '上次导出：' + todayYmd() + ' ' + timeNow();
    toast('备份已导出，去下载目录里找一下');
  }

  function importBackup(file) {
    if (!file) return;

    const reader = new FileReader();

    reader.onload = function () {
      let parsed = null;
      try {
        parsed = JSON.parse(String(reader.result || ''));
      } catch (err) {
        toast('这个文件打不开：不是有效的备份文件', 'error');
        return;
      }

      // 兼容两种形态：带外层包装的备份文件，或直接的 state 对象
      const raw = (parsed && parsed.tag === BACKUP_TAG) ? parsed.data : parsed;
      if (!raw || typeof raw !== 'object' || !Array.isArray(raw.events)) {
        toast('这个文件不是工作台备份，已取消导入', 'error');
        return;
      }

      const incoming = normalizeState(raw);
      const count = incoming.events.length;

      if (!window.confirm('导入会用备份里的内容，替换这台设备上现在的全部数据（备份里有 ' + count + ' 条事件）。继续吗？')) {
        return;
      }

      state = incoming;
      storeFault = null;
      activeCategory = '';

      const saved = save();
      renderAll();

      if (saved) toast('已导入备份，共 ' + count + ' 条事件');
      else toast('导入完成，但没能写进浏览器：清空缓存后会丢', 'error');
    };

    reader.onerror = function () { toast('读取文件失败，请再试一次', 'error'); };
    reader.readAsText(file);
  }

  /* 导入后整体重画一遍，避免局部视图残留旧数据 */
  function renderAll() {
    renderBanner();
    renderHeader();
    renderProfile();
    renderDateBar();
    renderCategories();
    renderEvents();
    renderLinks();
    renderNote();
  }

  /* ===================== 12. 交互：随手记 ===================== */

  let noteTimer = null;
  let noteDirty = false;

  function handleNoteInput() {
    noteDirty = true;
    updateNoteCounter();
    setSaveState('pending', '正在保存…');
    clearTimeout(noteTimer);
    // 连续打字时不急着写，停手 600ms 再存，减少无谓写入
    noteTimer = setTimeout(commitNote, 600);
  }

  function commitNote() {
    clearTimeout(noteTimer);
    noteTimer = null;
    if (!noteDirty) return;

    state.note = $('noteArea').value.slice(0, LIMITS.maxNoteLen);
    noteDirty = false;

    if (save()) {
      setSaveState('saved', '已保存 ' + timeNow());
    } else {
      setSaveState('error', '保存失败，内容还在页面上');
    }
  }

  function flushNote() {
    if (noteDirty) commitNote();
  }

  /* ===================== 13. 交互：个人信息 ===================== */

  function updateProfileCounter() {
    const len = $('profileActs').value.length;
    const counter = $('profileActsCounter');
    counter.textContent = len + '/' + LIMITS.maxActsLen;
    counter.classList.toggle('is-warn', len > LIMITS.maxActsLen * 0.9);
  }

  function clearProfileErrors() {
    ['profileName', 'profileAge', 'profileActs'].forEach(function (id) {
      $(id + 'Error').hidden = true;
      $(id).removeAttribute('aria-invalid');
    });
  }

  function openProfileEdit() {
    const p = state.profile || emptyProfile();
    $('profileName').value = p.name;
    $('profileAge').value = p.age;
    $('profileActs').value = p.activities;

    clearProfileErrors();
    updateProfileCounter();

    $('profileView').hidden = true;
    $('profileEmpty').hidden = true;
    $('profileHint').hidden = true;
    $('profileForm').hidden = false;
    $('profileEdit').hidden = true;
    $('profileName').focus();
  }

  function closeProfileEdit(focusBack) {
    clearProfileErrors();
    $('profileForm').hidden = true;
    $('profileEdit').hidden = false;
    renderProfile();
    if (focusBack) $('profileEdit').focus();
  }

  function handleProfileSubmit(event) {
    event.preventDefault();
    clearProfileErrors();

    const nameInput = $('profileName');
    const ageInput = $('profileAge');
    const actsInput = $('profileActs');

    const name = nameInput.value.trim();
    const ageRaw = ageInput.value.trim();
    const activities = actsInput.value.trim();

    let age = '';
    if (ageRaw) {
      const n = Number(ageRaw);
      if (!/^\d{1,3}$/.test(ageRaw) || n < LIMITS.ageMin || n > LIMITS.ageMax) {
        setFieldError(ageInput, $('profileAgeError'),
          '年龄请填 ' + LIMITS.ageMin + '~' + LIMITS.ageMax + ' 之间的整数，例如 20。');
        ageInput.focus();
        return;
      }
      age = String(n);
    }

    state.profile = {
      name: name.slice(0, LIMITS.maxNameLen),
      age: age,
      activities: activities.slice(0, LIMITS.maxActsLen)
    };

    const saved = save();
    renderHeader();
    closeProfileEdit(true);

    if (saved) toast('个人信息已保存');
    else toast('已更新，但保存失败：刷新后会丢失', 'error');
  }

  /* ===================== 14. 存储异常处理 ===================== */

  function resetAfterCorrupt() {
    if (!window.confirm('将备份无法解析的原数据，并重置为空白工作台。继续吗？')) return;

    let backupKey = '';
    try {
      backupKey = STORE_KEY + '.broken.' + Date.now();
      localStorage.setItem(backupKey, brokenRaw || '');
    } catch (err) {
      backupKey = '';
    }

    storeFault = null;
    brokenRaw = null;
    state = emptyState();

    const ok = save();
    renderBanner();
    renderHeader();
    renderProfile();
    renderDateBar();
    renderEvents();
    renderCategories();
    renderLinks();
    renderNote();

    if (ok && backupKey) {
      toast('已重置，原数据备份在 ' + backupKey);
    } else {
      toast('已重置。存储仍不可用，刷新后会回到空白状态', 'error');
    }
  }

  /* ===================== 15. 事件绑定与启动 ===================== */

  function bindEvents() {
    // 日期
    $('prevDay').addEventListener('click', function () { stepDay(-1); });
    $('nextDay').addEventListener('click', function () { stepDay(1); });
    $('todayBtn').addEventListener('click', function () { goToDate(todayYmd()); });
    $('datePick').addEventListener('change', function () {
      if (parseYmd(this.value)) goToDate(this.value);
      else this.value = viewDate;
    });

    // 事件
    $('eventForm').addEventListener('submit', handleAddEvent);
    $('eventText').addEventListener('input', clearEventError);
    $('eventList').addEventListener('change', function (event) {
      const check = event.target.closest('[data-act="toggle"]');
      if (!check) return;
      const li = check.closest('.event-item');
      if (li) toggleEvent(li.dataset.id, check.checked);
    });
    $('eventList').addEventListener('click', function (event) {
      const btn = event.target.closest('[data-act="delete"]');
      if (!btn) return;
      const li = btn.closest('.event-item');
      if (li) deleteEvent(li.dataset.id);
    });

    // 分类
    $('catManage').addEventListener('click', function () {
      manageMode = !manageMode;
      if (!manageMode) closeCatForm();
      renderCategories();
    });
    $('catAdd').addEventListener('click', function () { openCatForm(null); });
    $('catCancel').addEventListener('click', function () { closeCatForm(); });
    $('catForm').addEventListener('submit', handleCatSubmit);
    $('catName').addEventListener('input', clearCatErrors);
    $('catForm').addEventListener('keydown', function (event) {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeCatForm();
      }
    });
    $('catList').addEventListener('click', function (event) {
      const btn = event.target.closest('button[data-act]');
      if (!btn) return;

      const act = btn.dataset.act;
      const li = btn.closest('.cat-item');
      const id = (li && li.dataset.id) || '';

      if (act === 'filter') {
        activeCategory = id;      // '' = 全部，'__none' = 未分类，其他 = 分类 id
        renderEvents();
        renderCategories();
      } else if (act === 'edit-cat') {
        openCatForm(id);
      } else if (act === 'del-cat') {
        deleteCategory(id);
      }
    });

    // 截图识别
    const dropzone = $('dropzone');
    const fileInput = $('ocrFile');

    dropzone.addEventListener('click', function () { fileInput.click(); });
    dropzone.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        fileInput.click();
      }
    });
    fileInput.addEventListener('change', function () {
      if (this.files && this.files[0]) handleImageFile(this.files[0]);
    });

    ['dragenter', 'dragover'].forEach(function (type) {
      dropzone.addEventListener(type, function (event) {
        event.preventDefault();
        dropzone.classList.add('is-over');
      });
    });
    ['dragleave', 'drop'].forEach(function (type) {
      dropzone.addEventListener(type, function (event) {
        event.preventDefault();
        dropzone.classList.remove('is-over');
      });
    });
    dropzone.addEventListener('drop', function (event) {
      const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
      if (file) handleImageFile(file);
    });

    $('ocrConfirm').addEventListener('click', confirmOcr);
    $('ocrDiscard').addEventListener('click', clearOcr);

    // 链接
    $('linkForm').addEventListener('submit', handleSubmitLink);
    $('linkCancel').addEventListener('click', function () {
      resetLinkForm();
      $('linkName').focus();
    });
    $('linkList').addEventListener('click', function (event) {
      const btn = event.target.closest('button[data-act]');
      if (!btn) return;
      const li = btn.closest('.link-item');
      if (!li) return;
      if (btn.dataset.act === 'edit') startEditLink(li.dataset.id);
      if (btn.dataset.act === 'delete') deleteLink(li.dataset.id);
    });
    ['linkName', 'linkUrl'].forEach(function (id) {
      $(id).addEventListener('input', function () {
        $(id + 'Error').hidden = true;
        $(id).removeAttribute('aria-invalid');
      });
    });
    $('linkForm').addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && editingLinkId) {
        event.preventDefault();
        resetLinkForm();
        $('linkName').focus();
      }
    });

    // 随手记
    $('noteArea').addEventListener('input', handleNoteInput);
    $('noteArea').addEventListener('blur', flushNote);

    // 个人信息
    $('profileEdit').addEventListener('click', openProfileEdit);
    $('profileCancel').addEventListener('click', function () { closeProfileEdit(true); });
    $('profileForm').addEventListener('submit', handleProfileSubmit);
    $('profileActs').addEventListener('input', updateProfileCounter);
    ['profileName', 'profileAge', 'profileActs'].forEach(function (id) {
      $(id).addEventListener('input', function () {
        $(id + 'Error').hidden = true;
        $(id).removeAttribute('aria-invalid');
      });
    });
    $('profileForm').addEventListener('keydown', function (event) {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeProfileEdit(true);
      }
    });

    // 数据备份
    $('backupExport').addEventListener('click', exportBackup);
    $('backupImport').addEventListener('click', function () { $('backupFile').click(); });
    $('backupFile').addEventListener('change', function (event) {
      const file = event.target.files && event.target.files[0];
      importBackup(file);
      // 清空选择，否则连续导入同一个文件不会触发 change
      event.target.value = '';
    });

    // 存储异常
    $('bannerAction').addEventListener('click', resetAfterCorrupt);

    // 离开页面 / 切到后台时，把没存完的笔记补上
    window.addEventListener('pagehide', flushNote);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') flushNote();
      else refreshHeroDate();
    });

    // 跨过零点后，头部日期自动更新（事件视图不会自己跳，避免看到一半被换掉）
    let lastDate = new Date().toDateString();
    setInterval(function () {
      const now = new Date();
      if (now.toDateString() !== lastDate) {
        lastDate = now.toDateString();
        refreshHeroDate();
        renderDateBar();
      }
    }, 30000);
  }

  function applyConfig() {
    document.documentElement.style.setProperty('--blue', META.accent);
    $('eventText').maxLength = LIMITS.maxEventLen;
    $('noteArea').maxLength = LIMITS.maxNoteLen;
    $('linkName').maxLength = 40;
    $('profileName').maxLength = LIMITS.maxNameLen;
    $('profileAge').maxLength = 3;
    $('profileActs').maxLength = LIMITS.maxActsLen;
    $('catName').maxLength = LIMITS.maxCatNameLen;
    $('noteCounter').textContent = '0/' + LIMITS.maxNoteLen;
    $('profileActsCounter').textContent = '0/' + LIMITS.maxActsLen;
  }

  function init() {
    applyConfig();
    state = loadState();
    viewDate = todayYmd();

    renderBanner();
    renderHeader();
    renderProfile();
    renderDateBar();
    renderCategories();
    renderEvents();
    renderLinks();
    renderNote();
    bindEvents();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
