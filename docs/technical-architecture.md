# 《激情麻将 / 雀梦麻将》本地单机版技术与架构说明

> 本文描述当前仓库中的**实际实现**，用于代码、架构和产品边界审查。它不是未来规划，也不把尚未完成的能力描述为已完成。
>
> 文档基线：当前工作区（含尚未提交的本地修复）。最后核对日期：2026-09-10。

## 1. 项目定位

本项目是《激情麻将 / 雀梦麻将》关服前 Unity WebGL 客户端的离线修复版。原 Unity 客户端及美术资源继续负责画面、输入和演出；新增的本地后端替代已关闭的远端服务，负责大厅协议、本地档案、匹配、权威牌局、AI 和结算。

后端有两种宿主（见 [ADR 0007](adr/0007-browser-and-node-hosts.md) 与第 6.3 节）：静态托管（GitHub Pages 等）时在页面内运行、存档在 `localStorage`；`start-game.bat` / `npm start` 时由 Node.js 回环服务运行、存档在 `userdata/profile.json`。两者共用 `mock/` 与 `mockjs/` 的同一套逻辑。下文涉及 HTTP、WebSocket、启动器的章节只描述 Node 宿主。

项目目标是：

- 在 Windows 上通过 `start-game.bat` 一键启动；
- 支持四麻、三麻的东风战和半庄；
- 运行时只访问 `127.0.0.1`，不依赖生产服务或互联网；
- 复用原 Unity UI，不重新实现游戏画面；
- 让牌局状态、合法动作和分数结算由本地服务端决定；
- 将昵称、设置、段位、金币和累计战绩持久化到本地文件；
- 保留可维护、可测试的麻将引擎源码，而不是直接修改压缩 bundle。

当前不是一个通用联机麻将服务器，也不提供账号、多用户、远程房间、观战、云存档或跨进程牌局恢复。

## 2. 技术栈与运行要求

| 类别 | 技术 / 版本 | 用途 |
| --- | --- | --- |
| 运行时 | Node.js 22+ | 启动器、本地 HTTP/WS 服务、测试和构建 |
| 模块系统 | 原生 ESM | `local/*.mjs`、`mockjs/*.mjs`、测试 |
| 客户端 | Unity WebGL | 原游戏 UI、交互、动画和音频 |
| HTTP | `node:http` | 本地静态资源服务 |
| WebSocket | `ws` 8.21.3 | Unity 客户端与本地服务之间的二进制协议 |
| Protobuf | `protobufjs` 8.8.0 | 有描述文件的立直麻将内层协议 |
| 线格式兼容 | 自研 schema-less Protobuf | 外层 packet、大厅未知/部分还原消息 |
| 麻将辅助 | `riichi` 1.2.0 | 和牌解析、役种、符数与基础计分 |
| 哈希 | `@noble/hashes` 2.5.0 | 牌山代码的同步 SHA-256（浏览器与 Node 通用） |
| 打包 | esbuild 0.28.2 | 将 `mockjs/` 打包为浏览器兼容 IIFE |
| 测试 | `node:test`、`node:assert/strict` | 单元、集成、回归和固定 seed 自战 |

`package.json` 设置了 `"type": "module"`。旧客户端兼容文件 `mock/*.js` 和 `offline-patch.js` 保持 IIFE 形式，通过 `globalThis.__mj` 共享模块。

## 3. 总体架构

```mermaid
flowchart LR
  BAT[start-game.bat] --> Launcher[local/launcher.mjs]
  Launcher -->|fork + IPC| Local[local/server.mjs]
  Launcher -->|打开 loopback URL| Browser[Edge / Chrome]

  Local --> HTTP[HTTP 静态资源]
  HTTP --> Index[index.html]
  Index --> Game[game.html]
  Game --> Patch[offline-patch.js]
  Game --> Unity[Unity WebGL]

  Unity -->|原游戏 WebSocket URL| Patch
  Patch -->|改写为 /ws| Local

  Local --> Compat[mock/server.js]
  Compat --> Lobby[mock/userdata.js + mock/data.js]
  Compat --> Session[mockjs/browser_entry.mjs]
  Session --> Engine[mockjs/engine.mjs]
  Engine --> AI[mockjs/ai.mjs]
  Engine --> Rules[tiles / shanten / yaku_map]
  Session --> PB[mockjs/pb.mjs + riichi_desc.mjs]

  Local --> Profile[local/profile.mjs]
  Profile --> Save[userdata/profile.json]
```

架构分为六层：

1. **启动层**：检查环境、启动子进程、打开浏览器；
2. **本地传输层**：提供静态文件和 `/ws`，限制为回环地址与单活动页面；
3. **客户端兼容层**：拦截外网、模拟原大厅服务、维护 packet wrapper；
4. **协议适配层**：在原外层包与立直麻将内层 Protobuf 之间转换；
5. **领域层**：权威牌局状态机、动作校验、AI、规则与计分；
6. **持久化层**：本地 JSON 档案和原客户端大厅数据快照。

### 3.1 权威边界

- Unity 客户端只提交动作意图，不是牌局真相来源。
- `GameEngine` 持有牌山、手牌、副露、牌河、分数、庄家、场风、本场棒、供托和动作窗口。
- 动作必须与当前下发的 `canPlayActions` / 抢牌窗口匹配，并验证实体牌确实属于相应区域。
- AI 通过引擎提供的自身手牌和公开信息决策，不应读取对手暗牌或未来牌山。
- 档案由 Node 服务持有并落盘；浏览器缓存不是权威存档。

## 4. 启动与关闭链路

### 4.1 Windows 一键启动

`start-game.bat`：

1. 切换到游戏根目录并启用 UTF-8 控制台；
2. 检查 `node` 是否存在；
3. 检查 Node 主版本是否至少为 22；
4. 若 `node_modules/ws/package.json` 不存在，则执行 `npm install`；
5. 把所有命令行参数转发给 `local/launcher.mjs`。

正式模式参数：

```bat
start-game.bat --players=4 --length=east
start-game.bat --players=4 --length=hanchan
start-game.bat --players=3 --length=east
start-game.bat --players=3 --length=hanchan
```

### 4.2 启动器

`local/launcher.mjs` 使用带 IPC 的 `fork()` 启动 `local/server.mjs`。默认给子进程传 `MJ_PORT=0`，由操作系统分配空闲端口。

服务监听成功后通过 IPC 发送 `{ type: 'ready', url }`。启动器把模式参数转换为 URL 查询参数，再按以下优先级打开浏览器：

1. Microsoft Edge；
2. Google Chrome；
3. Windows 默认 URL handler。

启动超过 15 秒、子进程异常、端口问题或浏览器启动失败时会输出中文诊断；浏览器打不开时保留可手动访问的 URL。

### 4.3 关闭行为

关闭启动器或发送 `SIGINT` / `SIGTERM` 时：

- 启动器向服务子进程转发信号；
- 服务等待已有存档写入链完成；
- 再序列化最新大厅数据并做最后一次原子保存；
- 关闭 HTTP 和 WebSocket server。

直接关闭游戏页面但不停止服务时，正在进行的比赛由 AI 接管真人席，并把速度设为 0 快速打完；比赛结果仍会进入本地档案。

### 4.4 运行日志

`local/launcher.mjs` 启动服务子进程时把日志路径经 `MJ_LOG_FILE` 传下去，`local/server.mjs` 自己把控制台输出（`console.log/warn/error`）追加写入 `logs/game-<启动时间>.log`（`logs/` 已在 `.gitignore` 内），同时仍打印到控制台。日志由产生日志的进程直接落盘，而不是靠启动器转发子进程 stdout：Windows 控制台一旦被点选（QuickEdit）就会暂停输出，转发链路会静默卡死，整局日志就空了（2026-10-23 实测：文件停在“游戏页面已连接”，进程仍在服务）。`mock/server.js` 创建 `RiichiSession` 时传入 `log` 回调；时间戳统一由宿主写入，避免每行嵌套两个时间。

默认只记录关键链路，不为正常路径重复输出计算过程或协议通知。引擎（`mockjs/engine.mjs`）由 `note(tag, text, detail)` 输出，手数前缀定位当前小局；没有传入 `log` 时全部静默。历史对局重演默认只记完成/分叉摘要，不重写每张牌的历史：

| 标签 | 内容 |
| --- | --- |
| `[hand]` | 开局（庄家、四人分数、立直棒、宝牌指示牌、牌山）与收尾（分数、连庄、下一局） |
| `[draw]` | 默认保留荒牌/途中流局；摸牌、杠后补牌仅调试模式 |
| `[discard]` | 谁打了什么、是否摸切/立直、剩余牌山、这一张可被谁鸣哪种牌 |
| `[claim]` | 窗口开启、候选、无人鸣牌收尾及下发通知仅调试模式；真人鸣牌请求与结果默认保留 |
| `[meld]` / `[kan]` | 吃碰明杠与暗杠/加杠，含用掉的手牌 |
| `[riichi]` | 立直、双立直 |
| `[win]` | 自摸/荣和（含抢杠）、和牌者与番符 |
| `[human]` / `[clock]` / `[timeout]` | 默认保留真人决策、用时/备用结算、断线暂停/恢复及超时；窗口 open/arm/wait/consume-buffer 仅调试模式 |
| `[ai]` | 仅调试模式：非真人席每一巡的取舍：立直/默听、立直摸切、弃牌（向听变化、进张数、EV、是否转守）、鸣牌或放过。高级档另外带搜索采样数、计算量与预算是否用尽，其余档没有搜索字段 |

会话层（`mockjs/browser_entry.mjs`）默认保留 `[client] <-` / `[claim] <-`（客户端请求与返回码）、`[reload]`（重连快照）、`[riichi]`（新对局、重演摘要、异常栈）。重复的 `[claim] ->` 和 `[game] ->` 协议通知仅调试输出；`[clock-request]` 仅失败或调试时输出完整计时上下文。外层 `[request]` 保留普通、未支持、异常请求结果，不写完整载荷；成功的 `20019` 心跳默认不记。Node 后端以 `MJ_DEBUG=1` 启用细节；静态后端及前端页面以 `?mjDebug=1` 启用。断线重连还有一组恢复计时：`[mock] reconnect: session taken over` 记录接管与暂停下推，`[resync]` 记录收到 `20162` 距 WS 恢复的耗时、重放起止帧数、重放耗时及等待同步 10 秒后的断线重试（保持冻结，不解除同步门禁），用来判断客户端等在哪一步。排查“按钮点了没反应”这类问题时，按 `[discard]` 里的可鸣列表、`[claim] open call window`、`[claim] <- ReqQiangCard ... -> 返回码`、`[claim] -> NtfQiangCardEnd` 的顺序对照，就能判断是客户端没发包、服务端拒包，还是服务端没收尾窗口；排查“AI 打得怪”时看 `[ai]` 那一巡的 EV 与风险项。

重连期间客户端会自己锁住界面等重放，所以页面上没有可点的东西。`offline-patch.js` 为此加了一个覆盖层横幅（`#mj-reconnect`，`pointer-events: none`，不拦截点击）：socket 断开时显示“Connection lost, reconnecting…”并计时，重连后改显示“Reconnected, restoring match…”，正在同步时必须等服务端 complete 才收起。连续 ≥3 帧后静默 900ms 或没有重放帧时 4 秒的兜底只作用于没有活跃恢复门禁的横幅，不能启动真人时钟。断线超过 20 秒时仍显示重试提示，不假装已经恢复。调试时可用 `__mjmock.reconnect.show()/hide()` 手动触发。横幅提供“Export diagnostics”按钮，正常运行时也可在开发者控制台执行 `__mjmock.exportLogs()`。Node 的 `/api/diagnostics` 导出服务端最近 5000 行，并接收同源、有限大小的前端日志批次；静态宿主保留有界页内历史（sessionStorage 最近 1000 行）。两宿主捕获前端 error/unhandledrejection；默认只持久化项目关键标签及未知警告/错误，Unity/SDK 普通进度与已知 FS.syncfs 并发性能提示留在 DevTools，不写诊断文件，页面 `?mjDebug=1` 可恢复这些细节。外网拦截明细也仅调试输出，拦截本身不变。Node 导出不重复附加已在服务端落盘的页面行，尚未上传的异常仍会附加。日志只留本地，不序列化任意对象、完整存档或网络载荷。

## 5. HTTP 静态资源服务

`local/server.mjs` 同时是静态文件服务器。它只监听：

```text
127.0.0.1:<MJ_PORT，默认 8765；启动器和服务使用同一固定默认端口>
```

主要行为：

- `/` 映射到 `/index.html`；
- 静态文件仅接受 `GET` 和 `HEAD`；
- HTTP 与 WS 升级共用回环 Host、实际端口与来源校验；允许无 Origin 的本机客户端。路径解码后限制到项目内的启动页面、公开脚本、两份 README、占位 JSON 及三个客户端资源目录，核对实际文件路径；流错误仅中断本次响应；
- 为 HTML、JS、CSS、JSON、WASM、图片、音频、bundle 和 `.unityweb` 设置 MIME；
- 原 Unity 的 `*.unityweb` 不加 `Content-Encoding`，由 Unity loader 自行解压；唯一例外是哈希固定的派生计时客户端 `mj-h5.clock-*.wasm.unityweb`，以 `br` + `application/wasm` 交给浏览器原生解压（ADR 0009）；
- 派生结算资源（ADR 0010、0011）：`offline-patch.js` 把 `StreamingAssets/Bundles/versions.json` 改指向 `versions.mj.json`，其清单引用哈希命名的派生 `mjab_jp_ui_ingame` 包与 `npc06/npc09_aud_{jp,cn}` 包；原件不动，两种宿主相同；
- `/host-mode.js` 返回 `window.__mjHostMode = 'node'`，让页面改用 `/ws` 和 `/api/profile`；
- `POST /api/profile` 只接受同源 `application/json` 请求（其他方法 405，跨源或非 JSON 403），转给共享档案宿主处理存档修改器操作；
- 支持普通、前缀和后缀 byte Range；非法或越界 Range 返回 416；
- `HEAD` 返回与 GET 一致的头但不发送 body；
- HTML/JS 使用 `no-cache`，其余资源使用一小时缓存；
- 设置 `X-Content-Type-Options: nosniff`。

启动前必须找到：

- `index.html`
- `game.html`
- `Build_intl/mj-h5.loader.js`
- `Build_intl/mj-h5.data.unityweb`
- `Build_intl/mj-h5.framework.js.unityweb`
- `Build_intl/mj-h5.wasm.unityweb`（原件，派生计时客户端由它生成，见 ADR 0009）

缺失时服务会停止并提示重新解压完整游戏目录。

## 6. Unity WebGL 客户端与离线补丁

### 6.1 页面结构

- `index.html` 是外层页面，以 iframe 加载 `game.html`，转发查询串并处理横竖屏；
- `game.html` 创建 Unity canvas，依次加载 `host-mode.js`、`offline-patch.js`、`web-host.js`、`modifier.js`，等 `__mjHost.ready` 后再准备 PlayerPrefs 并加载 Unity loader；
- `game.html` 始终加载 `Build_intl/`，复用 `StreamingAssets/` 与本地立直后端；只保留 `start-game.bat` / `npm start`；旧 `mjLang` 参数不再选择构建或重置语言；
- `QuickSDK`、`H5SDK`、`QuickService` 被本地 stub，避免原渠道 SDK 缺失导致初始化崩溃。

当前中文构建产品版本为 `1.1.107241726.0`，国际版为 `1.1.107211826.0`。2026-10-22 静态提取的 45 份协议描述逐份完全相同，涵盖立直动作、结算、重连、匹配与用户数据；另外 2 个反射初始化器未恢复。立直类型未发现缺失，国际版语言配置包含简体中文。此结果支持后端/协议兼容，不表示两个不同版本的所有 UI 与运行行为完全一致；当前已统一国际版入口，原中文构建已归档到 `archive/zh-client/Build/`。四川/斗地主等非立直模式仍按离线不可用处理。

统一入口在 Unity 启动前初始化同源 IndexedDB `/idbfs` v21 的 `FILE_DATA`：按 Unity 的 URL 目录 MD5 定位 `PlayerPrefs`，仅在缺少 `LanguageID` 时设英文（4），并写入 `user_terms=1` 作为本地默认同意。UnityPrf v1 头 offset 12 是字节容量，不是条目数：新文件设为 1 MiB，旧补丁误写的小容量会被修复，否则 Unity 抛 `PlayerPrefsException` 并停在资源初始化。仅修改当前路径，保留已有语言、音量和无关偏好，事务完成后才启动 Unity；为国际版补齐缺省 `uid/sign`，裸 URL 也能启动。默认固定端口 8765 使正常重启沿用同源偏好，切换端口会形成另一份浏览器偏好；不改 Unity 文件。

大厅 `normalizeOfflineLobby()` 另移除 DT27 中活动/公告类型（3/4）的红点，补齐 DT33 中内置活动、系统公告与服务器公告的已读 ID。其他红点、公告内容、未知字段、余额和对局数据保留；登录/资料查询前应用，借模块版本失效旧缓存。针对性测试见 `test/intl-preferences.test.mjs` 与 `test/offline-content.test.mjs`；仅针对启动和签到回归运行隔离无头 Edge：资源加载、连接与大厅通过，不把它当作完整客户端等价验收。

### 6.2 `offline-patch.js`

补丁必须在 Unity 初始化前加载。它负责：

- 将包含 `riichiproxy`、`mahjongproxy` 或 `riichi_proxy` 的游戏 WS 地址改写到同源 `/ws`；
- 拒绝其他跨源 WebSocket；
- 对外部 `fetch` 返回空 JSON 响应；
- 把外部 XHR 改写到 `/mock/empty.json`；
- 将远端 `StreamingAssets` URL 改写成本地同路径；
- 阻止动态外部 `<script>`；
- 修复原 WebGL helper 在 URL 不含 `?` 时的参数解析崩溃；
- 在 `window.__mjmock` 中保留最多 200 条 WS 收发长度诊断，不记录完整牌局 payload。

这层是运行时离线边界。项目不应重新接入生产域名、远端日志或远端 WSS。

`StreamingAssets/` 与 `mock/empty.json` 按 `game.html` 所在目录解析，因此站点可部署在 `/mahjong-dream/` 这类子路径。游戏请求资源包时带 `Range: bytes=0-`，`offline-patch.js` 去掉这个整文件 Range，让浏览器 HTTP 缓存能复用资源包；Cloudflare Pages 上 `_headers` 为 `Build_intl/*.unityweb` 声明 `Content-Encoding: br`（浏览器原生解压、wasm 流式编译），并给带内容哈希的 `*.bundle` 设 `immutable` 长缓存。浏览器宿主下游戏 WebSocket 直接换成 `__mj.server.FakeWebSocket`，在页面内派发协议。

### 6.3 宿主与存档修改器

| 文件 | 职责 |
| --- | --- |
| `host-mode.js` | 静态文件内容为 `browser`；Node 服务动态返回 `node` |
| `web-host.js` | 浏览器宿主：按序加载 `mock/proto.js`、`data.js`、`userdata.js`、`riichi.js`、`server.js`，用 `localStorage['mahjong-dream/profile']（改名前的旧键 `mahjong-dream-snapshot/profile` 首次读取时自动迁移）` 存档（批量 300 ms 写入，`pagehide` 时立即写，读不出的存档另存为 `.corrupt-<时间>` 键），牌谱另存 IndexedDB（库 `mahjong-dream`、仓 `paipu`，见 12.6）；Node 宿主：把请求 POST 到 `/api/profile`。两者都暴露 `window.__mjHost = { mode, ready, request }` |
| `mockjs/profile_host.mjs` | `createProfileHost(mock, profile, { persist, log, paipu })`：装载档案与一次性经济补给、给新会话挂回调（含 `sess.paipu`）、结算记账，以及修改器的 state/export/edit/resetStats/import/reset；导出带牌谱，导入有 `paipu` 字段才替换，新账号清空。修改先整体校验再应用；会话有牌桌、匹配计时或进行中的对局时拒绝写操作 |
| `modifier.js` | 右侧 ⚙ 浮窗：昵称、段位/PT、钱包道具（60001/60002/60007–60012）、重置战绩、导出/导入、新账号；写操作成功后重载页面让客户端重新拉取大厅数据 |

Unity 在 window 上监听键盘并吞掉输入字符，`modifier.js` 在 Unity 启动前注册 window 捕获阶段监听，对 `#mj-mod` 内的按键 `stopImmediatePropagation`。普通页面输入框在 Unity 页面里打不进字，新增 DOM 输入控件需放进该面板或同样处理。

`mock/riichi.js` 里 npm `assert`/`util` 的 polyfill 会读 `process`；`build_browser.mjs` 注入 `mockjs/process_shim.mjs` 补上，`test/build-smoke.test.mjs` 在无 `process` 的 vm 中加载 bundle 防回归。

## 7. WebSocket、会话与连接模型

### 7.1 连接入口

HTTP upgrade 只接受 `/ws`。`ws` 的 `maxPayload` 为 2 MiB。

服务只允许一个活动 WebSocket。第二个页面连接时收到 HTTP 409，防止两个 Unity 页面同时驱动同一个本地档案和牌局会话。

### 7.2 唯一 Session

`local/server.mjs` 启动时创建唯一 `mock.server.Session`，并在断线重连时复用。Session 主要状态包括：

- 登录标志、uid、session UUID、请求序号和下行计数器；
- `tableId`、座位和牌桌成员快照；
- 匹配计时器、引擎启动计时器和防旧任务误触发的 token；
- 当前 `RiichiSession`；
- 本局已下发的牌局通知帧，用于断线后重放。

连接断开时：

- 尚在匹配且引擎未创建：取消全部计时器并清空牌桌；
- 对局进行中：保留引擎，切换真人为 AI 托管；
- 断线后冻结真人当前决策（计时暂停，AI 只打到轮到真人为止），起 5 分钟计时（`AWAY_LIMIT_MS`）；超时由中性 AI 以 `speed=0` 快速打完并结算；
- 重连后：先暂停实时下推，等待客户端发 20162。立直对局优先由 `mockjs/riichi_reload.mjs` 把本手已下发帧折叠为 `Offline2OnlineGameScene`，放进 20163 的 `f100`，之后只补发切点之后的新帧；快照不可安全构造（准备阶段、本手结束、余牌为 0 等）时，退回重放本手事件。

未完成比赛以“牌桌快照（含种子）+ 真人决策记录”存进档案的 `activeMatch`。服务重启或网页版刷新后，`restoreMatch` 以速度 0 重演到原局面并冻结，客户端 20162 时等重演追上再回 20163；离开超过 5 分钟则代打结算并留下英文提示（ADR 0008）。

## 8. 协议架构

协议分为外层 packet 和内层立直麻将消息。

```mermaid
flowchart LR
  Unity[Unity byte frame] --> Outer[mock/proto.js\n解析 packet wrapper]
  Outer --> Dispatch[mock/server.js\ndispatch / HANDLERS]
  Dispatch -->|大厅消息| Lobby[UserData / replay]
  Dispatch -->|msgId 20018| KR[KRiichiMsg wrapper]
  KR --> Inner[mockjs/browser_entry.mjs]
  Inner --> PB[mockjs/pb.mjs]
  PB --> Engine[GameEngine action]
  Engine --> Event[Riichi Ntf/Rsp]
  Event --> KR2[编码为 20018 payload]
  KR2 --> Packet[封装 packet wrapper]
  Packet --> Unity
```

### 8.1 外层 packet

`mock/proto.js` 是无 schema 的 Protobuf wire-format 工具。解析结果表示为：

```text
[[fieldNumber, wireType, value], ...]
```

它处理 varint、fixed64、bytes 和 fixed32，并对 int64/fixed64 使用 BigInt 或安全数字转换，避免 32 位位运算截断。

`mock/server.js` 中使用的外层主要字段：

| 字段 | 含义 |
| --- | --- |
| f1 | packet type：1 响应，2 请求 / KeepAlive |
| f2 | msg_id |
| f3 | 业务 payload |
| f6 | KeepAlive 回包辅助字段 |
| f7 | 服务端 uid |
| f8 | 固定值 1 |
| f11 | RPC 请求 seq；仅响应回显，主动通知不写 |
| f12 | 客户端固定值 4001 |
| f24 | UserData 增量变更 |
| f27 | 服务端下行计数器；异步通知实际发送时才分配，避免被即时响应超车后倒序 |
| f29 | 客户端版本号 |

通常响应 `msg_id = 请求 msg_id + 1`；KeepAlive 20019 原 id 返回。未知请求不伪装成功，而是返回失败结果并写入最大 200 条的 `LOG.unhandled`。

### 8.2 大厅协议兼容层

`mock/server.js` 注册 `HANDLERS`，主要覆盖：

- 20001：登录；
- 20019：KeepAlive；
- 100141：查询用户数据；
- 100903：任务客户端事件；
- 100003、100007、100011、100151、100204：设置、昵称和装备等大厅写操作；
- 100620：显式签到请求；登录与查询前通过 `normalizeOfflineLobby()` 归一化大厅推广状态：与国际版一致的 UTC+9 当日签到时间、新手领取日期、礼物弹出标记与活动强弹字段；模块版本下限为 `day * 1024`，旧客户端缓存也会更新。北京时间 23 点已进入国际版次日，必须刷新标记；北京时间零点不应重复刷新。不增加奖励、余额或月卡权益，不禁用正常结算、一局战奖励或有效商店回包。
- 20007、20009、20012：牌桌列表、入桌和入座；
- 20403、20405：段位匹配和取消匹配；
- 20162：离线转在线恢复；
- 20018：立直麻将逻辑数据；
- 20025、20102：离桌和对局收尾。

恢复不把“同一桌、同一页已经发过有效 Prepare”与“首个真人动作 HUD 可用”混为一谈。前者用已投递的 20408、当前桌与连接、页面标识和成功 Prepare 证明，决定同页还是冷入桌；后者仍用原生 ready 与恢复消费确认决定能否起表。已结算时的 20102 和真实 20025 仍按原协议完成。虚拟连接记录 1006 只说明应用内异常路径，不等于浏览器访问互联网失败。新的关闭发起与恢复门日志不含完整帧、原始请求内容或地址栈。

其中部分静态响应来自 `mock/data.js` 的真实快照回放；可变大厅模块由 `mock/userdata.js` 解析、修改并通过外层 f24 增量推送，符合原客户端“等待服务端 DataChange 才提交 UI”的行为。

### 8.3 立直麻将内层协议

`mockjs/riichi_desc.mjs` 保存由原协议还原的描述对象，`mockjs/pb.mjs` 用 `protobufjs/light.js` 构建类型并编码/解码。

`mockjs/browser_entry.mjs` 的 `RiichiSession` 是协议与领域引擎之间的适配器：

- 收到 Prepare、出牌、自摸/杠/拔北、抢牌、设置等请求；
- 解码 payload 后调用 `GameEngine.submit*`；
- 把动作结果编码为 `Rsp*`；
- 把引擎事件编码为 `Ntf*`；
- 保证一场比赛结束后不在同一个 `RiichiSession` 偷偷重建引擎。

主要内层消息：

- 请求/响应：Prepare、PlayCard、QiangCard、SetInternalState、CloseOfflineTip、ClickUI；
- 通知：ToPrepare、Prepare、GameStart、SendCard、PlayCard、QiangCard、QiangCardEnd、GameStop、OfflineTip。

协议枚举集中在 `mockjs/proto_enum.mjs`。协议字段名、消息名和枚举值属于兼容契约，不应随意重命名。

## 9. 匹配和开局流程

典型流程：

```mermaid
sequenceDiagram
  participant U as Unity
  participant S as mock/server.js
  participant R as RiichiSession
  participant E as GameEngine

  U->>S: 20403 RankingMatchRequest
  S-->>U: 20404 成功
  S-->>U: 异步牌桌/机器人/入座通知
  S->>R: 创建 RiichiSession
  R->>E: 惰性创建 GameEngine
  E-->>U: 20018 / NtfToPrepare
  U->>S: 20018 / ReqPrepare
  S->>R: handleClient
  R->>E: submitPrepare
  E-->>U: NtfGameStart
  loop 每次动作
    U->>E: PlayCard 或 QiangCard 意图
    E-->>U: Rsp + 权威状态通知
  end
  E-->>U: NtfGameStop
  E->>S: onFinalResult
  S->>S: 更新档案、段位与战绩
```

若 URL 显式提供人数或长度，它优先于原模式页面发来的 gameType。否则 `20403` 会根据客户端模式请求决定三/四麻及东风/半庄。

匹配采用两级异步任务：匹配完成和引擎启动。两级 timer 都保存在 Session 中并受 `matchToken` 保护；取消、离桌、收尾或断线都会清除它们，避免取消后“幽灵开局”。

## 10. 权威麻将引擎

`mockjs/engine.mjs` 的 `GameEngine` 是核心状态机。构造配置包括：

- `players`：3 或 4；
- `akaCount`：赤宝数量配置；
- `startScore`：默认四麻 25000、三麻 35000；
- `matchLength`：`east` 或 `hanchan`；
- `maxHands`：防异常无限比赛的上限；
- `seed`：显式可复现随机种子；
- `speed`：演出/AI 延迟倍率，0 为立即执行；
- `baseTime`、`extraTime`：真人动作时间；
- `internalState`：客户端自动和牌等设置；
- `uids`：座位到客户端 uid 的映射；
- `autoHuman`：测试或断线托管模式。

`RiichiSession.opts.internalState` 保留历史设置供存档兼容；运行中的自动操作只接受当前客户端实际提交的 `clientInternalState`。开局协议没有自动操作设置字段，不能把存档中的“不鸣”等开关直接激活，否则界面显示可鸣牌，后端却立即自动过。新会话和更换连接时清除旧自动操作授权，不修改历史档案；客户端明确提交的开关仍正常生效。

[客户端实测与恢复状态图](audits/gameplay-reliability-2026-12.md)：第三开关「鸣/C」绿色表示不鸣（2=1），白色保留手动选择（2=0）。允许当前连接只更新部分开关；出现非 0–5 的键或非二元值则整次拒绝。有效内层消息可缺省为空，错误线型或重复的动作路由不按空包处理。终止会话后，旧通知与等待的异步续体不能开新窗口或做默认动作；收到合法鸣牌到裁决之间，不对重复包发空收尾。

每小局（含连庄）庄家首手有基础 8 秒，其他真人出牌或鸣牌决策基础为 5 秒；超出该窗口基础段才扣本小局共用的 20 秒备用时间；只有下一小局补满。切换自动操作或重连不补时。取消不鸣时，尚未执行的自动过牌微任务必须重新检查当前设置，并继续等待原截止时间。
每小局开牌前安装本局 `ReqPrepare` 等待，再下发 `NtfToPrepare` 与 AI 准备通知；只接受当前等待期间的一次准备，不缓存重复或提前请求，也没有 15 秒强制开牌兜底。未准备时不打开真人时钟，结算停留多久都不扣下一局的起手时间（庄家 8＋20 秒，非庄家 5＋20 秒）；托管和会话停止仍可释放等待。存档重演保持准备通知与准备记录的原有顺序。

`GameEngine._humanClock` 是当前真人窗口的权威时钟，`humanTime()` 为公告、超时、备用扣费及快照提供同一毫秒余量投影。生产会话开启延迟起表：窗口先冻结，前台须收到派生客户端原生 `InitCountDown` 的可操作信号、渲染空闲并经过两次绘制机会，再以 `{mjClockReady: id}` 启动；不把发牌动画耗时算入思考时间。后端核验当前窗口 ID、连接、恢复和在线状态，重复或旧信号无效。后台连接正常的新窗口直接就绪，不依赖暂停的 rAF；真正断线仍冻结。每小局（含连庄）庄家首手基础 8 秒，后续及非庄家基础 5 秒，共享备用 20 秒。首手仅传入 `baseTime + 3`，不修改全局 5 秒，也不跨窗口补时。服务端另等 3 秒网络宽限，不显示、不扣备用；协议两个冗余字段仍为 0。

失焦和页面隐藏不暂停牌局，回前台不主动重连；后台新决策窗口不等待 Unity 绘制。真实断线及同步期间冻结，冻结时拒绝操作。20162 恢复通过每页面唯一身份区分：同页可用局面快照，新页面先重走牌桌通知（20408/20014），等 `ReqPrepare` 后整手重放，避免大厅直接吃牌局通知或冷启动卡在 Reload。20163 及重放投递完仍不解冻：Unity 须消费末帧、渲染空闲，快照还须同一 Reload 状态机回到 Gameplay，经过绘制机会才回 ACK。服务端验证当前连接、批次 UUID 和末帧 `f27`，有新增帧先追帧；无确认只重连、不放开门禁。日志区分历史索引与本批帧数。`mjClockReady`、`mjSync`、`mjSyncAck` 均是宿主截获的 JSON 侧带，不送入 protobuf。5 分钟离开托管只由真实断线触发。浏览器/操作系统完全挂起静态宿主 JavaScript 的限制仍存在。

`leftTimer` 只承载备用余量，不能再加基础时间；首手实际 8 秒由权威投影提供。`game.html` 经 `clock-bridge.js` 加载哈希固定的 v3 派生 WASM，原生倒计时每次从宿主读取同一份基础/总余量。基础与备用分别向上取整后交给原生（总截止=基础秒+备用秒），基础阶段“+N”恒定不闪。备用耗尽时保留真实 5 秒基础投影，原生不显示“5＋0”；派生显示函数在“基础阶段且无备用”时补选白色基础样式（原生原本按“+N”可见与否选色，会显示黄色），备用阶段仍为黄色；不会为改颜色而在服务端挪用备用。静态宿主直接读引擎，Node 经游戏 WebSocket 的 `{mjClock: …}` 侧带传递。新页面、抢杠/抢北等切点走整手重放，历史公告不改写；桥接仍显示权威余量。哈希、构建和升级约束见 [ADR 0009](adr/0009-derived-unity-clock-client.md)。

### 10.0 听牌提示（右侧感叹号面板）

客户端右侧的听牌提示（听哪几张、剩几枚）由 `UserInfo.tingInfos` 驱动，而且**每收到一份 userInfos 就整块替换**：`NtfSendCard`（自己摸牌）、`NtfPlayCard`（任何人打牌）、`NtfQiangCard` / `NtfQiangCardEnd` 都要带上本人那一份。14 张手牌时给「打哪张 → 听哪些张」，13 张手牌（刚打完、或等其他人行动）给出已经成立的听牌、`play` 写刚打出的那张；非本人座位一律空。`tingInfos.play` / `ting` 用牌种编码（copy 位固定 0，如 3s=380、1p=210），其他字段仍用带副露位的实体 ID。少给一份就会被客户端当成「没有听牌」而收起面板，表现为听牌/立直后提示时有时无。

### 10.0.1 杠宝下发时机（左上宝牌指示牌）

规则时机与协议时机不同：明杠/加杠的杠宝按规则在弃牌（或下一杠前）才生效（`doraIndicators` / `_deferredKanDora`），但新指示牌必须放在**杠者岭上摸牌的 `NtfSendCard.baoPreCard`** 里下发；暗杠的杠宝同样随岭上摸牌下发并立即显示。依据是反编译原客户端：`MGSendCardState.ProcessMsg` 收到非零 `baoPreCard` 先存入数据层；摸牌者上一手是加杠（action 5）或刚大明杠时暂不显示，等该玩家下一条 `NtfPlayCard` 由 `PlayCardEndProcess` 补显“最后一张已存指示牌”。`UILefttopPanelCom.OnTryUpdateUIBaoCardInfo` 往固定 5 格追加、无越界检查。若改在下家摸牌时下发，杠者打牌时会重复显示上一张指示牌，每次明/加杠多占一格；累计超过 5 格即 WASM 崩溃（`RuntimeError: null function`，栈顶 `Image.set_sprite` ← `UIMahjongItemCom.set_CardId`）。实现见 `engine.mjs` 的 `takeDoraAnnouncement()`，回归见 `test/kan-dora-wire.test.mjs`。

重连快照（`riichi_reload.mjs`）：`openBaoPreCards` 列出全部已下发的指示牌（含已随岭上摸牌下发、尚未计入规则的杠宝），客户端重连后已全部显示；因此 `pre*` 不能指向“同一玩家打牌前还要补显”的明/加杠。连杠或杠后拔北时，折叠跳过前一杠，`pre*` 保持杠前那一手，否则重连后打牌会把同一张杠宝再显示一次。

### 10.0.2 牌山代码与 SHA-256（回放“牌山”面板）

每局开局时 `buildWallRecord()` 按物理顺序（牌山前端→后端）排出整副牌：配牌（庄家起 4-4-4-1）→ 活牌山按摸牌顺序（尾部就是每次杠/拔北移入王牌的那张，与 `drawReplacement` 的 `wall.pop()` 对应）→ 王牌逐墩、最后是岭上墩。牌山代码沿用一番街公开格式（每张 2 字符：`1m`–`9m`/`p`/`s`，`0` 为赤五，`1z`–`7z` 为东南西北白发中）；盐为 32 位字母数字，由 `SHA256("wall-salt:" + seed + ":" + 局序号)` 派生，不消耗牌局 RNG：固定 seed 时断线恢复按 seed 重放会重新承诺同一组哈希，与开局时左上角显示的一致（seed 已决定牌山，派生盐不额外泄露信息）；无 seed 时用 `Math.random` 作熵。不用 `crypto.getRandomValues`，否则同 seed 重放不再逐帧一致，且 `vm` 沙箱里加载打包产物的测试没有 `crypto`。

- `NtfGameStart`：`duiCardsStrEncode = SHA256(代码+盐)`，`duiCardsStrSaltEncode = SHA256(盐)`，小写十六进制；对局中点左上角宝牌面板显示（`UILefttopPanelCom.InitDesc`，文案「本局『牌山编码+盐』/『盐字符串』SHA256码」）。重连快照字段 23/24 原样带上。
- `NtfGameStop`：公开 `duiCards`（实体牌 ID，同一顺序）、`duiCardsStr`、`duiCardsStrSalt`。回放面板读当前局最后一步的这三个字段（`MGWatchGameManager.GetDuiInfo/GetDuiStr/GetDuiPassword`）；前 `总数 −（杠数 + 14）` 张放活牌山区，其余放王牌区，宝牌/里宝按牌 ID 上色。
- SHA-256 用 `@noble/hashes`（同步；WebCrypto 是异步的，会打乱用假计时器的测试时序）。
- 已知偏差：三麻王牌为 18 张，客户端按 14 张分区，多出的 4 张（第 3、4 杠宝及里宝）显示在活牌山区末尾。
- 本次修改之前保存的牌谱没有这些字段，回放面板仍为空。

回归见 `test/wall-code.test.mjs`。

### 10.1 状态

比赛级状态：

- 人数与三麻标志；
- 当前场风、局号、庄家；
- 本场棒、立直棒；
- 各家分数；
- 比赛长度、终局条件和安全手数上限；
- 累计比赛统计；
- 固定 seed RNG。

单局状态：

- 活牌山、王牌、岭上牌；
- 宝牌与里宝牌指示牌；
- 各家实体手牌、副露、牌河；
- 立直、双立直、一发、门清、振听、包牌等标记；
- 当前摸牌者、最后舍牌、巡目和剩余牌；
- 唯一的摸牌动作窗口或抢牌动作窗口；
- 待翻杠宝、杠次数及本局是否结束。

恢复的额外条件：冷入桌要等当前 20408 送出才可用 ReqPrepare 放行重放；同页快照核对本人实体多重集。快照同步 30 秒未确认不续钟，下一连接直接走本手历史。成功确认或离换桌才清除该标记；未放宽末帧/原生/绘制确认。Node 连接更替清旧时钟投影，静态版仍由本地引擎提供。

### 10.2 实体牌模型

`mockjs/tiles.mjs` 使用实体 tile ID，而不是只用“牌种字符串”。ID 可以区分同种牌的四个副本和赤五，因此能正确验证：

- 提交的牌是否真的在手牌中；
- 杠是否提交了实际四张牌；
- 鸣牌后哪张牌进入副露；
- 赤宝和普通五的差异；
- 牌山中牌的唯一归属。

`buildWall()` 生成牌山和赤牌集合。三麻移除二万至八万，保留北风；四麻王牌 14 张，三麻为支持拔北岭上扩展为 18 张。

### 10.3 动作状态机

引擎只接受当前期待窗口中的动作：

- 摸牌方窗口：普通弃牌、立直、暗杠、加杠、自摸、九种九牌、拔北；
- 舍牌后窗口：过、吃、碰、明杠、荣和；
- 抢杠/抢北窗口：按规则限定可和者。

`validateTurnPayload()` 和 `validateClaimPayload()` 先验证动作类型、实体牌、禁止舍牌、立直约束和附带牌，再提交状态变更。非法动作返回 `Result` 错误码，不应改变牌河、手牌、副露或等待状态。

抢杠/抢北在宣告与询问阶段保留原手牌；`winRons()` 确认所有赢家合法后才移除宣告的实体牌，多响只移除一次，不升级副露或增加杠数。普通荣和不再移除放铳者暗手；立直宣告回滚也必须在和牌校验后提交。

真人超时会自动摸切或跳过鸣牌；超时后迟到的等价请求（Pass、同一张摸切）由 `ackTimedOut` 幂等回成功、不生效，让客户端收起按钮；断线后引擎把真人席视为 AI。同步重复包由 `_processing` 和 expected-window 状态防止重放。

每个鸣牌窗口都必须以 `NtfQiangCardEnd` 收尾（包括跨家四杠后无人荣和，先关窗再发流局结算）：有人鸣牌时携带副露，无人鸣牌时 `seats=[]`、`action=Guo`。真人过牌（含超时）还要先下发本人 seat 的 `NtfQiangCard{action:Guo}`：客户端只在收到本人 seat 的 Guo/Hu 时收起鸣牌按钮（事件 30012）。窗口静默结束会让鸣牌阶段的数据与按钮留在界面里，后续碰/吃/杠点击在客户端就被吞掉，服务端收不到请求。同理，真人只要提交过鸣牌、最后没被执行（被荣和或近家/更高优先级动作抢走、或本人这份 payload 未通过二次校验），也要补发本人 Guo 通知；鸣牌没落地时窗口按空窗口收尾轮到下一家，不能留下无回合的牌桌。真正不存在待裁决动作的活动牌桌收到旧鸣牌请求时回错误码，同时补发本人 Guo 与 `seats=[]` 的 `NtfQiangCardEnd`，把客户端的过期鸣牌状态复位。荣和同样是一次鸣牌裁决：先补发每个和牌者的 `NtfQiangCard{action:Hu}`，再发 `seats=和牌者`、`action=Hu` 的 `NtfQiangCardEnd`，然后才是 `NtfGameStop`；只发 `NtfGameStop` 会让客户端停在鸣牌阶段，没有和牌动画。

### 10.4 已覆盖的规则重点

当前实现和测试包含：

- 三麻牌池、拔北和岭上牌；
- 吃、碰、明杠、暗杠、加杠及食替限制；
- 立直、双立直、一发、立直后暗杠等待不变约束；
- 同巡振听和立直后永久振听；
- 抢加杠、国士抢暗杠、抢北；
- 多家和牌与供托归属；
- 流局、听牌/未听罚符、流局满贯；
- 九种九牌、四风连打、四杠、四家立直等途中流局；
- 包牌责任；
- 东风战南入、半庄推进、延长赛、和了止和必要点；
- 终局顺位与点棒结算。

规则争议以 `docs/adr/0002-use-mahjong-soul-ranked-rules.md` 指定的雀魂段位战规则为唯一基线。

## 11. 向听、AI 与计分

### 11.1 向听模块

`mockjs/shanten.mjs` 把实体牌转换为 34 种计数，计算：

- 普通四面子一雀头向听；
- 七对子向听；
- 国士无双向听；
- 等待牌；
- 各候选弃牌后的向听和受入。

三麻牌种限制由调用方保持一致，避免把不存在的二万至八万计入受入。

### 11.2 AI

`mockjs/ai.mjs` 负责牌型转换、和牌检测、弃牌候选和二级评分。当前 AI 会考虑：

- 向听数和有效牌数量；
- 宝牌、赤宝、牌形价值；
- 食替禁止牌；
- 现物、筋、壁和公开信息推导的危险度；
- 无役副露拒绝和役牌碰；
- 部分 All Last 顺位、领先防守和立直/默听选择。

开门路线评估只使用 `realMelds()` 和扣除拟鸣牌用牌后的暗手：拔北不参与面子/幺九判断，拟碰的对子不能同时算作暗手对子和副露。该检查仍是启发式，不保证未来一定成役。

固定 seed 下，牌山、机器人外观、牌桌标识和 AI 决策链可复现。现有测试要求单次 AI 决策远低于 2 秒。

立直 AI 分级见 [ADR 0006](adr/0006-riichi-ai-levels.md)：`mockjs/riichi_ai_policy.mjs` 实现中级（统一期望值评估：和牌概率 × 预计打点 − 放铳风险，含押引和 All Last 顺位缩放）与高级（中级 + 一向听以内的固定预算摸牌期望搜索，按 `calcWin` 真实役种/点数估值；另用 `mockjs/riichi_ai_read.mjs` 只读公开信息的读牌模型估计各家听牌概率、待牌放铳率与打点，并加入顺位效用、弃和路线估值、二阶牌效、振听与荣和质量感知）。引擎在 `discardLog` 记录公开牌河顺序、摸切与立直宣言供读牌使用。三档共用候选评估框架：低级跳过待牌质量与顺位细化，中级保留但无高级搜索，高级保留完整读牌与搜索。服务端段位战启航/逐梦（roomID=1/2）用低级，乘风（3）用中级，御龙（4）用高级；一局战、默认或未知难度用中级。旧 basic 决策路径已删除；基准需要旧版时从独立基线引擎加载。吃/碰/大明杠与跳过也用同一期望值比较，暗杠/加杠受押引约束；三档均不为拔北退向听。三档整次决策共享计分/牌效工作量预算，基础合法扫描另记；缓存只在决策内复用牌形，搜索扣除假想摸入并区分赤宝身份，永久振听不计荣和。三麻高级打点复用引擎按真实符数补拔北及公开北宝牌番数。当前基准未证明整体强度提升，证据与性能边界见 ADR 0006。

### 11.3 计分

`mockjs/ai.mjs` 将手牌、副露、场风、座风、立直、一发、岭上、海底/河底、抢杠、天地和等上下文转换为 `riichi` 包所需格式。`mockjs/yaku_map.mjs` 再把库返回的役种映射成原客户端 `YiType` / `ManType`。

`riichi` 1.2.0 不识别拔北副露：`calcWin()` 对单次计算实例的 `calcYaku()` 做局部适配，在无役过滤、宝牌/符/点数计算前补一次拔北岭上，不污染其他实例或役满。暗杠的两张代表牌必须保留红牌。升级依赖时必须复跑 `test/scoring-regression.test.mjs`。

引擎负责库外的比赛结算逻辑，包括：

- 自摸/荣和支付；
- 本场棒和立直供托；
- 多响；
- 包牌；
- 流局罚符和流局满贯；
- 终局排序、顺位点与档案回写。

本场与轮庄独立更新：荒牌即使轮庄也增加本场，和牌轮庄才清零；个人最大连庄由独立 `renchanCount` 累计。途中流局不触发听牌止，延长场多响含庄优先连庄。包牌本场全部由责任者承担；复合役满的非包部分仍正常支付。具体依据和未覆盖边界见 [`backend-audit.md`](backend-audit.md)。

## 12. 本地档案

### 12.1 所有权和位置

Node 宿主依据 `docs/adr/0001-filesystem-owned-local-save.md`，档案默认位于（浏览器宿主见第 6.3 节与 ADR 0007）：

```text
userdata/profile.json
```

可通过 `MJ_USERDATA_DIR` 指向其他目录，测试和调试应使用临时目录，避免污染正式存档。

选择游戏目录而不是浏览器存储或 `%LOCALAPPDATA%`，是为了让离线包可见、可移动，且不因清除浏览器站点数据而丢失。

### 12.2 Schema

当前 `PROFILE_VERSION = 1`，顶层结构：

```json
{
  "version": 1,
  "nickname": "player",
  "coins": 999999,
  "ranks": {
    "yonma": { "level": 17, "point": 2300 },
    "sanma": { "level": 17, "point": 2300 }
  },
  "stats": {
    "yonma": { "players": 4, "games": 0, "byLength": {} },
    "sanma": { "players": 3, "games": 0, "byLength": {} }
  },
  "settings": {
    "internalState": { "0": true, "1": false, "2": false, "3": false, "4": false, "5": false }
  },
  "lobbyData": null
}
```

真实 `stats` 还包含：小局数、顺位次数、和牌、放铳、立直、副露、自摸、荣和、和牌点数、和牌巡目、击飞、最大连庄，并分别按东风/半庄累计。

`lobbyData` 是 `mock/userdata.js` 当前大厅模块的 base64 序列化结果，用于保留原 UI 的装备、内容选择和其他兼容数据。

`mockjs/economy.mjs`（由 `profile_host.load()` 调用）在首次启动时对新/旧档案执行一次补给，新增 `offlineEconomyVersion: 1`。雀币60001以当时背包余额×100；60002/60008/60009/60010/60011/60012各置999999，三四麻均为七段2300 PT。补给、段位和大厅快照一起落盘后才监听端口；以后不再覆盖消费或升降段结果。见 ADR 0003。

### 12.3 读写保证

`local/profile.mjs`：

- 读取时把缺失字段与当前默认结构合并；
- 强制规范化为当前版本，兼容旧档案缺字段；
- 不存在时创建默认内存档案；
- JSON 损坏时把原文件改名为 `profile.corrupt-<timestamp>.json`，再回退默认档案；
- 保存时先写唯一临时文件，再 rename 为 `profile.json`；
- 原子替换遇到 `EPERM/EACCES/EBUSY` 时等待10/20ms，最多三次尝试；绝不先删除旧档案；
- 写入失败会清理临时文件并向上抛错；
- 服务层以 Promise chain 串行保存，避免旧写入覆盖新状态。正常关服先冻结会话、等待已受理的编辑，保存快照，等待牌谱清理回调和独立牌谱队列。备份损坏档案失败时停止启动，不拿默认值覆盖原件。

只有完成的整场比赛写入累计战绩；未结束比赛不会偷偷进入档案。完成比赛的牌谱单独存储，不在 `profile.json` 里（12.6）。

### 12.4 段位和奖励

三麻、四麻段位独立。`recordMatch()` 按真人 0 号位的最终名次更新：

- 分模式、分东风/半庄统计；
- 对应段位 PT 和升降段；
- 每场固定增加 100 本地金币；
- 原客户端 ProfileInfo 显示字段：对局数、局数、和了、放铳、鸣牌、和了点、被飞、最大连庄、和了巡目、荣和、自摸、立直，以及 24–27 的 1～4 名次数。客户端的名次率和平均顺位由这些次数自己推算（平均顺位 = Σ名次×次数 / 对局数，第一名次数按对局数减其余名次得到），所以每个分模式块都必须与 `byLength` 的 `placements` 同步；只写对局数和局数时，残留的旧次数会算出负数名次率和离谱的平均顺位。

段位门槛及分房间 PT 直接使用 `mockjs/economy_catalog.mjs` 中的原 `Rank2*` 配置。初始 PT 不是降段下限；七段升段需4600 PT，负 PT 时按原表回退。匹配请求的房间ID经 Session 传入 `recordMatch()`，未指定时使用该段默认房间。用户确认保留原房间上限，因此七段开放乘风/御龙，不开放低级的启航/逐梦。

### 12.5 四类离线商店

- `mockjs/shop.mjs` 处理商品、价格、余额、限购、发货和刷新；`mock/server.js` 负责100500/100501购买、100502/100503刷新及wrapper f24增量。
- 服务端 `ShopType`：招募1、杂货2、雀币5、荣耀7。不要使用界面标签枚举（招募3、杂货4、雀币2、荣耀5）。请求 f2为商品ID、f3为数量、f4固定1；当前空档位配置只接受f7=0。
- 原配置由 `python tools/extract_economy_config.py` 只读提取，开发机需UnityPy/Brotli；运行游戏只读取生成的ESM目录，无Python或网络依赖，不改Unity产物。
- 雀币每日按原8槽位/稀有度/单价生成；每天一次免费刷新，然后按原价格梯级扣费。杂货限购按日、荣耀按月（UTC+8）重置。
- `UserData.changeInventory()` 先整体校验，再提交扣款和堆叠物品增量；唯一角色/装扮已拥有则不重复扣款，旧档案缺失时使用相同物品的离线模板补齐。
- 同连接最近64条购物RPC重试可复用响应，避免重复扣费；更换连接清除缓存，跨连接不承诺订单幂等。
- 库存/限购数据随 `lobbyData` 原子保存；普通请求沿用50ms合并保存，不能把响应成功视为断电前已同步写盘。真实WS回归验证四商店消费落盘并重启后不补满。
- 不接入充值、抽卡或模组商店。`profile.coins`仍是单独的本地结算累计，不作为商店付款余额。

### 12.6 牌谱（Log）

大厅选房页的 **Log** 按钮打开原生牌谱界面。原协议（game_logic.proto，从 global-metadata 的 FileDescriptor 还原）：

| 请求 → 应答 | 用途 | 处理 |
| --- | --- | --- |
| 20801 → 20802 | 列表：`lastSummaryID` 翻页（每页 20）、`timeStart/timeEnd`（秒）、`condition`（-1 全部、-2 收藏、其他为 roomType） | `PaiPuSummaryData`：名次按分数＋起庄座次，`showTime`、收藏名、`paiPuID`、roomType |
| 20901 → 20902 | 回放：`paiPuID`，Share 复制的 `<ID>@<座位>` 也接受 | `record`＝`GameRecord`，`@座位` 回填 `shareUserSeat`（回放从该座位视角开始），找不到回 `result=1` |
| 20803 / 20805 | 收藏（带名字）/ 取消收藏，按 summaryID | 结果码 0/1 |

`GameRecord.ones` 每小局一个 `OneGameRecord`，每步 `OneGameRecordStep` 把 riichi `Ntf*` 放在字段号 `msgType - 1000`，另带 101 `stepType`（= msgType）和 102 时间（毫秒）。客户端 `MGWatchGameManager` 按 stepType 分派。

- **全员明牌**：引擎对 `NtfGameStart`、`NtfSendCard` 的 `emit` 传第三个参数（所有手牌/摸牌明示），`RiichiSession.send` 用它编码进 `paipuHands`；客户端仍只收到遮盖版。回放界面的 Show Hands 等开关由原客户端自己处理。
- **保存**：`mock/server.js` 的 `savePaipu` 在整场结束（`onFinish`）时组装 `GameRecord`，交给 `mockjs/paipu.mjs` 的同步内存 store；出错不改变结算。任一步主通知或全明专用版编码失败，都不发布该场残谱，绝不以遮盖版冒充全明版。系统时钟回拨时记录时间不倒退。
- **数量**：未收藏的保留最近 100 场，收藏的不裁剪；取消收藏后按同一上限裁剪。四麻东风约 30 KB，四麻半庄约 77 KB，三麻半庄约 41 KB。
- **持久化**：store 通过 `save/remove` 回调落盘。浏览器宿主每条一行 IndexedDB；IndexedDB 不可用时只留在本页内存。Node 宿主为 `userdata/paipu/<id>.json`（record 为 base64，原子写入，同一记录的写/删排队），读不出的文件跳过。
- **导出/导入**：存档修改器导出的 JSON 带 `paipu` 数组（record 为 base64），所以 `MAX_API_BODY` 提到 64 MB；导入时文件没有 `paipu` 字段就保留现有牌谱。Reset Match Records 不动牌谱，New Account 清空。显式替换先校验，档案保存成功后再等待牌谱保存和淘汰确认；两部分不是同一事务，失败时会说明部分保存，不能视为整套回滚。历史本地行按可编码摘要隔离，分享 ID 冲突时最新记录保留原链接，旧记录及无法解析的链接用摘要 ID 派生不冲突的新链接；加载不写盘，导出或再次保存时带出新链接。收藏如同时提交两个编号必须匹配，分享视角须是该场存在的座位。
- **牌山面板**：回放的 Wall 按钮显示该局牌山、牌山代码和盐，数据来自每局 `NtfGameStop`（见 10.0.2）。
- 回归：`test/paipu.test.mjs`。

## 13. 随机性与复现

`mjSeed` 或 `mock.config.seed` 被规范化为无符号 32 位整数。随机算法为 Mulberry32。

同一个 seed 用于：

- 匹配生成的牌桌 / game 标识；
- AI 对手外观；
- 权威牌山洗牌；
- 引擎中依赖 RNG 的后续行为。

未指定 seed 时优先使用 Web Crypto 生成随机 seed，并把 seed 记录到牌桌和日志。调试链接示例：

```text
http://127.0.0.1:<port>/?mjPlayers=3&mjLength=hanchan&mjSeed=123456&mjSpeed=0
```

参数说明：

| 参数 | 值 | 作用 |
| --- | --- | --- |
| `mjPlayers` | `3` / `4` | 人数 |
| `mjLength` | `east` / `hanchan` | 东风 / 半庄 |
| `mjSeed` | 整数 | 固定随机种子 |
| `mjSpeed` | 数字 | AI/演出延迟倍率；0 最快 |
| `mjAka` | 整数 | 赤牌配置（兼容层支持） |
| `mjAutoHuman` | `0` / 非 0 | 测试用真人自动托管 |
| `mjMatchDelay` | 毫秒 | 测试/调试匹配延迟 |

正常用户入口只公开人数和比赛长度；其余属于调试能力。

## 14. 构建与生成物

可维护源码在 `mockjs/`。执行：

```bash
npm run build
```

实际运行 `node mockjs/build_browser.mjs`，由 esbuild：

- 入口：`mockjs/browser_entry.mjs`；
- 输出：`mock/riichi.js`；
- 平台：browser；
- 格式：IIFE；
- target：ES2020。

`mock/riichi.js` 是自动生成文件，不应手改。修改任意 `mockjs/*.mjs` 后必须重新构建，并把源码与生成物一起审查。

`mock/data.js` 也是自动生成的真实大厅快照/回放数据；其注释标明原生成工具，但当前仓库中没有完整工具链，因此不应为普通修复直接手工重写。

Unity 的 `Build_intl/`、`StreamingAssets/` 与归档的 `archive/zh-client/Build/` 是不可维护的原始构建资源，不属于 JS 构建流程。

## 15. 测试与质量门禁

标准命令：

```bash
npm run build
npm run check
npm test
```

- `build`：重建浏览器麻将 bundle；
- `check`：对兼容层、服务和引擎源码执行 `node --check`；
- `test`：运行 Node 内置测试。

当前测试文件职责：

| 文件 | 主要覆盖 |
| --- | --- |
| `test/action-validation.test.mjs` | 非法动作不变性、实体杠牌、食替、振听、抢杠/抢北、超时和断线托管 |
| `test/ai-strategy.test.mjs` | 防守风险、无役副露、All Last 默听、确定性与预算、隐藏字段读取隔离 |
| `test/match-recovery.test.mjs` | 决策记录任意切点重演一致、断线冻结、恢复后 20162 与计时、超时代打结算与提示 |
| `test/npc-style.test.mjs` | NPC 名单与皮肤合法、按种子抽人、风格对局合法守恒可复现、风格方向差异 |
| `test/build-smoke.test.mjs` | 内层 Protobuf 往返、浏览器 bundle 全局导出契约 |
| `test/engine-smoke.test.mjs` | 固定 seed、四模式终局守恒、三麻牌池、计分上下文 |
| `test/local-service.test.mjs` | 档案原子写入/损坏恢复、段位、HTTP/Range/HEAD、WS 和单页面限制 |
| `test/intl-preferences.test.mjs` | 国际版首次/已有 PlayerPrefs 的条款默认同意、语言、目录路径、无关偏好保持与 IDB 错误退出 |
| `test/match-progression.test.mjs` | 南入、半庄推进、和了止、延长赛和必要点 |
| `test/match-routing.test.mjs` | 模式路由、未知请求失败、seed、取消匹配竞态 |
| `test/proto-wire.test.mjs` | int64/fixed64 和标量字段替换 |
| `test/scoring.test.mjs` | 多响、供托、本场、流局满贯、包牌、顺位和客户端结算字段 |
| `test/userdata-profile.test.mjs` | 分模式战绩写回原客户端 ProfileInfo |
| `test/ai-action-legality.test.mjs` | AI 明杠/立直拔北实体牌、筋食替、合法弃牌向听与受入 |
| `test/autoplay-race.test.mjs` | 动画等待中托管/重连、早到输入、过和与重复赢家竞态 |
| `test/draw-progression-regression.test.mjs` | 流局本场、途中流局终局边界、延长场多响、个人连庄 |
| `test/scoring-regression.test.mjs` | 拔北岭上、暗杠红宝、包牌本场及混合役满支付 |
| `test/engine-invariants.test.mjs` | 四模式 × 5 种子自战，通知边界实体牌、余牌、点棒及窗口不变量 |
| `test/claim-boundaries.test.mjs` | 吃后无合法弃牌、吃碰替代荣和的振听、自持四张形式听牌 |
| `test/transport-order.test.mjs` | 异步通知与即时心跳交错时的下行序号、RPC 序号和旧连接隔离 |
| `test/claim-timing.test.mjs` | 鸣牌基础 5 秒、共享延长时间、到期前碰牌与计时器清理 |
| `test/claim-session-regression.test.mjs` | 历史自动操作隔离、真实吃/碰/明杠协议链路、共享备用时间、三麻禁吃、取消不鸣与重连授权 |
| `test/ai-open-yaku-regression.test.mjs` | 拔北不参与面子/幺九判断、拟碰对子去重、拒绝无役开门 |
| `test/robbed-tile-regression.test.mjs` | 抢杠/抢北结算实体牌移除、多响、普通荣和隔离及失败不变性 |

固定 seed 自战用于验证四种模式都能终局且点棒加未领取供托守恒。自动测试不能替代 Unity 浏览器端的演出、按钮、音频和资源完整性手测。

当前没有 ESLint/Biome 或格式化器；代码审查需按既有风格控制无关 diff。

## 16. 目录与关键文件索引

### 16.1 根目录

| 路径 | 类型 | 职责 / 审查重点 |
| --- | --- | --- |
| `README.md` | 手写 | 用户启动和最小开发说明 |
| `codemap.md`（根目录及 `local/`、`mock/`、`mockjs/`、`tools/`） | 手写 | 代码地图与开发规范，不是运行时文件；`.slim/codemap.json` 记录文件哈希，用于判断地图是否过期 |
| `GLOSSARY.md` | 手写 | 产品目标、验收边界和已确认决策 |
| `start-game.bat` | 手写 | Windows 环境检查和一键入口 |
| `index.html` | 原页面+小补丁 | iframe、方向和顶层页面边界 |
| `game.html` | 原页面+本地补丁 | Unity 加载、渠道 SDK stub、错误提示 |
| `offline-patch.js` | 手写兼容层 | 网络隔离、WS 改写、资源 URL 和诊断 |
| `host-mode.js` / `web-host.js` | 手写 | 宿主判定；浏览器内后端与存档，或 Node API 转发 |
| `modifier.js` | 手写 | 存档修改器浮窗 |
| `spark-md5.js` | 第三方/原资源 | Unity 资源校验相关辅助脚本 |
| `.nojekyll` | 静态托管 | GitHub Pages 原样发布文件；本地服务不依赖它 |
| `_headers` | 静态托管 | Cloudflare Pages 响应头：Unity 构建文件的 Brotli 编码、资源包长缓存；其他宿主忽略 |
| `.gitignore` | 手写 | 忽略依赖、存档和 `.tmp-*` 调试产物 |

### 16.2 Unity 与资源

| 路径 | 大小约 | 说明 |
| --- | ---: | --- |
| `archive/zh-client/Build/` | 20 MiB | 原中文 Unity WebGL 历史快照（已归档），当前入口不加载 |
| `Build_intl/` | 20 MiB | 唯一启动入口加载的国际版 Unity WebGL 构建，支持内置语言切换 |
| `StreamingAssets/` | 253 MiB / 496 文件 | 运行时 bundle、版本表和美术/音频资源 |
| `TemplateData/` | 212 KiB | Unity 页面样式、图标和加载条图片 |

这些文件大多是二进制或压缩构建产物。除非有明确资源替换方案，不应直接修改。

### 16.3 Node 本地服务

| 路径 | 职责 |
| --- | --- |
| `local/launcher.mjs` | 子进程、IPC、模式参数、浏览器定位与启动诊断 |
| `local/server.mjs` | 静态 HTTP、Range/HEAD、loopback WS、唯一连接、Session/档案接线、退出保存 |
| `local/profile.mjs` | `profile.json` 读取、损坏恢复和原子写入；规则转出自 `mockjs/profile.mjs` |

### 16.4 客户端兼容层

| 路径 | 来源/职责 |
| --- | --- |
| `mock/proto.js` | 无 schema 外层 Protobuf wire 工具 |
| `mock/data.js` | 自动生成的大厅初始数据与录制响应 |
| `mock/userdata.js` | 大厅模块模型、增量修改、序列化和 ProfileInfo 适配 |
| `mock/server.js` | 大厅协议 handler、Session、匹配、牌桌、重连和对局桥接 |
| `mock/riichi.js` | 从 `mockjs/` 自动生成的浏览器 bundle |
| `mock/empty.json` | 被拦截外部 XHR 的本地空响应 |

### 16.5 可维护麻将源码

| 路径 | 职责 |
| --- | --- |
| `mockjs/engine.mjs` | 权威状态机、规则、动作验证、计分和比赛推进 |
| `mockjs/ai.mjs` | 手牌格式、和牌辅助、牌效、弃牌与防守评分 |
| `mockjs/tiles.mjs` | 实体牌 ID、牌山、赤牌、三麻牌池、宝牌循环 |
| `mockjs/shanten.mjs` | 普通形/七对子/国士向听、等待和受入 |
| `mockjs/yaku_map.mjs` | `riichi` 结果到客户端役种/满贯类型映射 |
| `mockjs/proto_enum.mjs` | 结果码、消息、动作、役种和流局枚举 |
| `mockjs/riichi_desc.mjs` | 内层 Protobuf 描述 |
| `mockjs/pb.mjs` | 描述驱动的内层编码/解码 |
| `mockjs/browser_entry.mjs` | `RiichiSession` 适配器和浏览器全局导出（含 `__mj.host`） |
| `mockjs/profile.mjs` | profile 默认值、规范化、段位、统计（两种宿主共用） |
| `mockjs/economy.mjs` | 一次性经济补给 |
| `mockjs/profile_host.mjs` | 共享档案宿主与修改器操作 |
| `mockjs/process_shim.mjs` | bundle 用的最小 `process` 替身 |
| `mockjs/build_browser.mjs` | esbuild 构建脚本 |

### 16.6 文档与测试

| 路径 | 职责 |
| --- | --- |
| `docs/adr/0001-filesystem-owned-local-save.md` | 档案所有权决策 |
| `docs/adr/0002-use-mahjong-soul-ranked-rules.md` | 唯一规则基线决策 |
| `docs/adr/0007-browser-and-node-hosts.md` | 浏览器/Node 两种宿主与存档位置 |
| `docs/adr/0008-npc-roster-and-match-recovery.md` | 19 位 NPC 风格与对局记录重演恢复 |
| `docs/repair-backlog.md` | 已完成、未完成与验收清单 |
| `docs/technical-architecture.md` | 本文，当前技术全景 |
| `test/*.test.mjs` | 自动回归测试 |

### 16.7 不应纳入源码审查/提交的本地产物

- `node_modules/`：npm 安装结果；
- `userdata/`：个人运行时档案；
- `.tmp-*`：截图、解压资源和调试脚本；
- 临时测试目录或本地浏览器数据。

## 17. 环境变量和调试接口

| 名称 | 默认 | 用途 |
| --- | --- | --- |
| `MJ_PORT` | 服务直接运行时 8765；启动器传 0 | 指定监听端口 |
| `MJ_USERDATA_DIR` | `<root>/userdata` | 隔离档案目录 |
| `MJ_DEBUG` | 非 1 | 设为 1 开启兼容层详细日志 |

Git Bash 示例：

```bash
MJ_DEBUG=1 MJ_PORT=8765 MJ_USERDATA_DIR=.tmp-profile npm start
```

浏览器控制台诊断：

- `window.__mjmock.stats`：WS 收发计数；
- `window.__mjmock.dump(n)`：最近 n 条帧长度与方向；
- Node/兼容环境中的 `__mj.server.unhandled()`：按 msgId 汇总被拒绝的未知请求；
- `__mj.server.config`：当前模式和调试配置。

诊断接口不应暴露对手暗牌或未来牌山。

## 18. 安全、可靠性与兼容性边界

### 已有保证

- HTTP/WS 只绑定 `127.0.0.1`；
- 拒绝路径穿越和非 GET/HEAD 静态请求；
- WS 限制 2 MiB，并拒绝第二活动页面；
- 浏览器补丁拦截外网通信；
- 未知协议请求明确失败，不以空成功掩盖缺失功能；
- 存档原子替换、写入串行、损坏文件备份；
- 引擎在状态变更前验证动作；
- 固定 seed 可复现并有终局/点棒守恒测试。

### 明确限制

- 没有身份认证：安全模型依赖服务仅监听本机；
- 静态白名单不代替系统权限或身份认证，资源目录应只放公开内容，仍然不是面向不可信网络的通用文件服务器；
- 单进程、单档案、单活动页面；
- 跨进程恢复依赖引擎确定性；升级引擎/AI 后旧半局可能在重演中分叉（记录日志后从当前局面继续）；
- 立直重连快照由重演或实时产生的本手帧构造（牌谱只在整场结束后生成，不用于恢复）；
- 原 Unity 二进制不可维护，UI 逻辑只能通过兼容层和协议适配；
- 原协议并未全部还原，当前实现以实际本地流程所需消息为范围；
- AI 尚未达到完整策略搜索水平；
- 国际版资源不是当前完成标准。

因此不要把服务绑定到 `0.0.0.0` 或直接暴露到局域网/公网，也不要把浏览器传来的非权威数据直接写进引擎状态。

## 19. 修改原则与依赖方向

推荐依赖方向：

```text
local/server.mjs
  -> local/profile.mjs
  -> mock/*.js compatibility
  -> mockjs/browser_entry.mjs
       -> engine.mjs
          -> tiles.mjs / shanten.mjs / ai.mjs / yaku_map.mjs
       -> pb.mjs / proto enums
```

修改规则：

1. 规则和引擎改动优先落在 `mockjs/`；
2. 修改 `mockjs/` 后运行 `npm run build`，不要手改 `mock/riichi.js`；
3. 外层消息或大厅行为改动同时检查 `mock/proto.js`、`mock/userdata.js`、`mock/server.js`；
4. 内层协议改动同时检查描述、编解码、调用方和测试；
5. 动作先验证、后修改状态，并补非法输入不变性测试；
6. 存档 schema 变更必须提高版本并提供兼容规范化/迁移；
7. 不为修复 JS 逻辑而重写 Unity 页面或二进制资源；
8. 不新增联网依赖或生产地址；
9. 不让 AI 读取不可见信息；
10. 提交前执行 build、check 和 test。

## 20. 当前技术债与后续审查重点

以下事项在当前架构中仍需重点审查或增强：

1. **逐动作全局不变量**：现有测试覆盖多个非法动作和终局守恒，但尚未在每个动作后系统检查所有实体牌唯一归属、唯一动作窗口和全部分数/供托不变量；
2. **重连快照**：立直已用 `Offline2OnlineGameScene` 快照，抢杠/抢北窗口和若干期限字段语义仍待实机核验；
3. **AI 深度**：已有中级期望值模型与高级有限搜索（ADR 0006）；搜索不覆盖对手行为，参数只经自战基准粗调；
4. **协议覆盖率**：未知消息会正确失败，但原客户端非核心页面仍可能触发未实现接口；
5. **Unity 外围入口**：部分原线上入口可能仍可点击，理想状态应明确提示“离线不可用”；
6. **档案迁移策略**：版本 1 只有规范化，没有多版本迁移链；未来 schema 变化必须先设计迁移；
7. **浏览器 E2E**：Node 测试覆盖逻辑，但 Edge/Chrome 中完整资源、动画、音频、断线和长时间运行仍需人工验收；
8. **生成数据来源**：`mock/data.js` 标注了生成工具，但仓库未包含完整可复现生成链，后续若需更新快照应先补工具或 ADR；
9. **静态文件暴露面**：loopback 假设下可接受，但若未来改变监听范围，必须先增加允许列表、鉴权和更严格响应头；
10. **工作区治理**：离线恢复与首轮审查已通过 `64dcc3e` 入库；后续修复应继续按规则、服务及对应测试拆分可解释提交。

完整功能状态和验收项以 `docs/repair-backlog.md` 为准；本文用于解释系统如何工作，不替代 backlog。

## 21. 建议的审查顺序

为了减少跨层跳转，建议按以下顺序审查：

1. `GLOSSARY.md`、两个 ADR：确认产品与规则边界；
2. `start-game.bat`、`local/launcher.mjs`：确认进程和启动模型；
3. `local/server.mjs`、`local/profile.mjs`：确认网络、会话和存档所有权；
4. `offline-patch.js`、`index.html`、`game.html`：确认离线边界和 Unity 接线；
5. `mock/proto.js`、`mock/userdata.js`、`mock/server.js`：确认原协议兼容层；
6. `mockjs/browser_entry.mjs`、`pb.mjs`、协议描述和枚举：确认内层适配；
7. `tiles.mjs`、`shanten.mjs`、`ai.mjs`、`yaku_map.mjs`：确认领域辅助；
8. `engine.mjs`：按牌局生命周期、动作窗口、计分、终局四段审查；
9. `test/*.test.mjs`：反向确认每项关键行为有回归保护；
10. `docs/repair-backlog.md`：确认尚未完成的能力没有被误判为完成。

审查引擎时尤其关注三个问题：客户端能否伪造实体牌、非法动作是否会部分修改状态、任何异步 timer/重复包是否能越过当前动作窗口。这三类问题是当前架构中风险最高的正确性边界。

## 22. 非立直玩法

项目只做单机立直麻将。`mock/server.js` 的 20403 只接受 `RIICHI_GAME_TYPES`（4001 四麻、4002 三麻）；四川（5021/5022/5023）、斗地主（4101）、掼蛋（4111）等其他 gameType 返回 20404 `f1=10`（CommandServiceNotAvailable），并推 20106 让客户端弹“This feature is unavailable in offline mode”，不组桌。大厅按钮属于 Unity 客户端，不修改。

四川后端曾完整实现（血战/血流/红中血流、换三张、定缺、协议投影与雀币结算），2026-10-18 按维护者决定删除；最后完整版本见提交 `a469df1`，规则依据见已废弃的 ADR 0004/0005。

## 23. 立直一局战（1-Round，roomType=6）

国际版大厅的 1-Round（中文“一局战”）走立直匹配 `20403`，请求带 `roomType=6`、`roomID`（1 梦石场 / 2 雀币场）和 `roomLevel`（1..5 报名档）。`mock/server.js` 按 `roomID × 10000 + roomLevel` 查 `mockjs/one_round.mjs`（数据来自原配置 `DailyCompetitionOneMatchRewardTb`，由 `tools/extract_economy_config.py` 提取到 `economy_catalog.mjs` 的 `catalog.oneRound`），与客户端 `OneRoundGameCfgMgr.GetOneMatchRewardCfg` 的键一致。

- 准入：档位不存在或背包（DT 6）报名费不足时，`20404` 返回 f1=1，不组桌。
- 牌桌：`TableInfo` 按 `common_define` 编码——5 subType（东风 0 / 半庄 1 / 一局 3）、6 roomType（回显请求）、8 roomID。此前把常量 7 写进 subType，导致普通段位战牌桌也被标成 “1-Round”，已一并修正。
- 局序：引擎 `maxHands=1`，首手即视为 All Last，打完一手直接终局；其余规则与段位战相同。
- 结算：终局时一次扣报名费并按真人和牌档位发奖（1..4 番、满贯、跳满、倍满、三倍满、役满、双倍役满 → `EnumItemRewardLevel` 1..10；未和牌只扣费）。奖励写入真人席 `GameStopUserInfo.itemRewardLevel(111)/itemRewards(112)`，客户端 `GameEndResultView.TryShowOneRoundGameReward` 据此弹奖励窗；背包增量随 `20103` 或“再来一局”的 `20404` 的 f24 下发。
- 不写段位 PT 和累计战绩。

回归测试：`test/one-round.test.mjs`。已在国际版客户端实测三麻梦石 5 档：报名 350 梦石，跳满领取 1050 梦石，奖励弹窗、结果页和返回大厅正常。

## 2026-12 审查补充

[逐项报告](audits/full-review-2026-12.md)记录了同页快照、跨手追帧、Node 租约交接及独立牌谱存储的失败测试与边界。同步期间旧批次若已过时，会收到只在宿主管道中传递的 tail 提示；最多确认已经消费的前缀，绝不确认尚未递送的下一窗口。每批只读同一手的帧数组；换手则从新数组的开头重新追帧。协议路由字段先做形状与安全整数校验，再更新会话和分发。

### 后端边界复核（2026-12）

兼容脚本的帧读取不分发消息；共享字节转换不依赖档案宿主。停桌会话晚到的上行不能重新建引擎或持久化。两宿主加载形式、计时与协议、档案牌谱格式不变。后续连接租约与窗口代次的迁移先做等价核对，详见[架构评估](audits/backend-architecture-2026-12.md)。

### 真人决策和兼容层边界（2026-12）

见 [ADR 0012](adr/0012-session-effects-boundaries.md)。规则只判定，DecisionWindow 写期待/单调钟/等待，裁判写牌局，RiichiSession 顺序产 live 帧和全明牌存档事件。Table、Recovery 与 Session 分别拥有桌、正在恢复的新旧进度、实际连接。保留原脚本加载、渲染确认、定时与持久副作用顺序。没有引入一个同时读写两端的通用 effect 队列。
