# SOURCES.md · 来源与复用说明

本项目是「个人工作台」课堂作品。以下是真实的来源记录，包括实际取到的版本、
参考了什么、没有复制什么，以及许可证情况。

---

## 一、参考来源 1：Salty — Personal Browser Dashboard（工作台组织方式）

| 项目 | 内容 |
| --- | --- |
| 仓库 | https://github.com/badbox29/personal_dashboard |
| 演示 | https://badbox29.github.io/personal_dashboard/ |
| 许可证 | MIT License，Copyright (c) 2026 badbox29（原文保存在 `licenses/MIT-personal_dashboard.txt`） |
| 我取到的版本 | 默认分支 `main`，提交 `8ce29ec5bed3c52aeb2ace21bb787cf2614360a2`（2026-09-13） |
| 获取方式 | `git clone --depth 1`，在项目外的临时目录查阅，未把仓库放进本项目 |

**README 中核实到的事实**

- 它是「单文件 + localStorage」的自托管起始页：整个应用就是 `index.html` 一个文件，
  浏览器数据存在单一 key `salty_v2` 里，`salty_clientId` 单独存放、不参与同步。
- 仓库里还有 `cloudflare_worker/`、`nodejs_proxy/`、`xampp_php_proxy/` 三个目录：
  分别用于跨域代理（花粉、RSS、Bible API 等）和基于 KV 的跨浏览器同步。
- 它支持 JSON 配置导出/导入，用来到多个浏览器之间搬数据。

**参考了什么（仅此而已）**

- 「一张工作台、分成若干卡片、每张卡片只做一件事」的组织方式；
- 「本地数据集中在少数几个 key、按对象存」的思路；
- 卡片式栅格在窄屏收成一列的响应式做法。

**有意不采用的部分**

- 不部署 Cloudflare Worker，不做代理、不做 KV 同步，不申请任何 API；
- 不做编辑模式、不做配置导入导出、不做天气/资讯/RSS 等卡片；
- 不做单文件，改成 `index.html` + `assets/` 分离，方便课堂上讲「哪里改什么」。

**是否复制了源码：没有。** 本项目的 HTML/CSS/JS 全部按本项目需求重写，
没有从该仓库复制任何文件或代码片段；因此不存在需要保留的源码级版权声明，
`licenses/MIT-personal_dashboard.txt` 仅作为「参考来源与授权情况」的记录保留。

---

## 二、参考来源 2、3：50projects50days 的 todo-list / notes-app（基础模块）

| 项目 | 内容 |
| --- | --- |
| 仓库 | https://github.com/bradtraversy/50projects50days |
| 子目录 | `todo-list/`、`notes-app/` |
| 许可证 | MIT License，Copyright (c) 2022 Brad Traversy（原文保存在 `licenses/MIT-50projects50days.txt`） |
| 我取到的版本 | 分支 `master`，提交 `c92b0bc3a87fc95d44b89552b7b6a2eeb36ca481`（2024-08-29） |
| 每个子目录实际文件 | `index.html`、`script.js`、`style.css`（各 3 个文件，与预期一致） |

**读到的实现方式（两个子项目都是零依赖的原生 JS）**

- `todo-list`：`submit` 事件 → 生成 `li` → 点击整行切 `completed` 类 → `contextmenu`
  右键删除 → `updateLS()` 把 DOM 里的 `li` 读回数组写进 localStorage。
- `notes-app`：每条笔记是一个 `div`，编辑/删除按钮，`main.innerHTML = marked(text)`
  渲染 Markdown，输入时同步写回 localStorage。

**参考了什么**

- 数据流骨架：`localStorage ⇄ 一个数组 ⇄ 渲染列表`，以及「每次改动后立刻落盘」的直觉；
- 待办「点一下表示完成」、笔记「边写边存」的交互模型。

**按本项目要求重写的地方（这也是没有直接复用代码的原因）**

| 原实现 | 本项目 | 原因 |
| --- | --- | --- |
| 点整行切换完成 | `<input type="checkbox">` + `<label>` | 键盘可操作、读屏软件能识别状态 |
| 右键删除 | 明确的「删除」按钮 | 手机上没有右键 |
| `innerText` 直接写 | `textContent` 写纯文本 | 用户输入不能当 HTML 执行 |
| `marked()` + `innerHTML` 渲染笔记 | 纯文本 textarea，不解析 Markdown | 避免 XSS，也不依赖 CDN |
| 只存一个数组、无版本号 | 一个带 `version` 的对象，读取时逐项校验 | 数据坏了要能识别、不能静默覆盖 |
| 无长度限制、无空状态 | 待办 100 字、笔记 3000 字、链接 12 个；空状态有文案 | 课堂验收项 |
| 无错误处理 | 存储失败/数据损坏有界面提示 | 不能只写控制台 |

**是否复制了源码：没有。** 两个子项目在项目外临时目录读取，未把 `script.js`、
`style.css` 等文件复制进本项目。上面的对照表说明了差异。MIT 许可证文件按规则保留。

---

## 三、第三方依赖：tesseract.js（本地离线 OCR）

「截图识别」需要文字识别能力。按项目「不联网、不上传图片、不要 API key」的要求，
选择在浏览器里跑的 Tesseract，并把文件全部下到本地 `assets/vendor/tesseract/`。

| 包 | 版本 | 许可证 | 取用文件 | 大小 |
| --- | --- | --- | --- | --- |
| `tesseract.js` | 5.1.1 | Apache-2.0 | `dist/tesseract.min.js`、`dist/worker.min.js` | 67 KB / 124 KB |
| `tesseract.js-core` | 5.1.1 | Apache-2.0 | `tesseract-core-simd-lstm.wasm.js`、`tesseract-core-lstm.wasm.js` | 各约 3.9 MB |
| `@tesseract.js-data/chi_sim` | 1.0.0（4.0.0_best_int） | Apache-2.0 | `chi_sim.traineddata.gz` | 1.7 MB |
| `@tesseract.js-data/eng` | 1.0.0（4.0.0_best_int） | Apache-2.0 | `eng.traineddata.gz` | 2.9 MB |

- 实际下载地址均来自 `https://unpkg.com/...`（jsDelivr 在当前网络下不可用）；
- 许可证原文：`licenses/Apache-tesseract.js.txt`、`licenses/Apache-tesseract.js-core.txt`；
  语言模型随 `tesseract-ocr/tessdata_best` 发布，同为 Apache-2.0；
- **没有修改库的源码**，只通过 `workerPath / corePath / langPath / gzip` 指向本地目录；
- 非 LSTM 版本的核心文件（`tesseract-core*.wasm.js`）下载后确认用不到，已删除，节省约 9.4 MB。

**为什么不用 CDN 或云端识别**：CDN 会让核心功能依赖外网；云端识别要把图片上传，
与「图片不出电脑」的要求冲突，也需要账号或密钥。代价是体积变大、识别率不如大模型——已在 README 写明。

---

## 四、自己写、没有复用的部分

- `assets/parse.js`（文字 → 事件）完全自写：中文字符间去空格、日期推算
  （今天/明天/后天/周X/下周一/M月D日/M-D）、时间抽取（15:00、下午3点、第1-2节）、
  关键词最长匹配归类。这些规则是为中文通知/聊天场景现写的，没有参考第三方实现。
- `assets/grid.js`（课表截图 → 事件）完全自写，也没有可参考的现成实现：
  星期列定位、节次行最小二乘拟合、色块连通域、块内「白度」二值化，
  都是按这张真实课表反复调试出来的。第三方 OCR 只提供「词 + 坐标」，
  从坐标到课程事件的推理全部是本项目代码。
- 「事件 + 日期视图 + 分类管理 + 识别预览」这套交互也是本项目自写，
  参考仓库里没有对应模块（Salty 是 API 卡片式工作台，50projects50days 的两个 demo 没有日期和分类）。

---

## 五、需要说明的边界

- 本项目**不是** Salty 的完整复刻，也不包含它的 Worker、代理、KV 同步、
  API 卡片、配置导入导出等任何功能。准确说法是：
  **「参考工作台布局，并按课堂要求重写三个基础模块的精简作品」**。
- 「个人信息」（姓名 / 年龄 / 职业 / 日常活动）是后续按用户要求**自行新增**的第四个模块，
  不来自上述任何参考仓库，也没有参考它们的资料卡实现；样式沿用本项目自己的 CSS 变量与卡片规范。
  因此它的实现、文案与校验规则都是本项目原创。
- 本项目不部署到任何云服务器，不使用 Vercel / Netlify / GitHub Pages，
  不推送到 GitHub；仅在本机运行，并通过 UUMit 分享给受邀同学。
- GitHub 仅用于查找和下载参考来源。
