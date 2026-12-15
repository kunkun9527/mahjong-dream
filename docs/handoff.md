# 项目交接说明（Handoff）

> 面向下一位开发者或 AI agent。本文只记录接手工作所需的当前状态、约束和行动顺序；系统原理详见 [`technical-architecture.md`](technical-architecture.md)，功能完成度详见 [`repair-backlog.md`](repair-backlog.md)。
>
> 2026-12-15（首个鸣牌窗及中途掉线）：[断点、实战日志与双宿主验收](audits/bugfix-2026-12-early-disconnect.md)。已入桌但首个 HUD 尚未就绪的同页直接走整手恢复，保留真实结算/主动退桌。实战补充日志只记录到恢复确认前，不据此断定原始关闭触发方或最终 UI。报故障时先保留关闭源、恢复批次与 ACK 日志，勿在截断前推断已离桌。
>
> 2026-12-15（后端边界拆分）：[ADR 0012](adr/0012-session-effects-boundaries.md) 与[架构报告本轮追加](audits/backend-architecture-2026-12.md#第二区段2026-12-15-边界拆分实施)。读牌局动作先看 DecisionWindow 与纯规则、读恢复和匹配先区分 Table/Recovery/Session，并从完整同种子对拍命令起手。
>
> 2026-12-15（后端架构）：[架构判断、种子对拍与属性盘点](audits/backend-architecture-2026-12.md)。保留单一权威和两宿主，先拆纯帧读取及存储字节编码，不重写回放、规则、时钟或档案事务。对已停 RiichiSession 的迟到请求不得重建。
>
> 2026-12-15（游玩可靠性）：[客户端实测与历史缺陷属性表](audits/gameplay-reliability-2026-12.md)。静态宿主实机看到 C/鸣 白色可碰、绿色自动跳过；旧截图没有丢牌时的手牌与开关序列，不认定唯一原因。20163 同页局面超时未确认后保留冻结，下一连接改走整手；不能把末帧已到当原生恢复完成。保留 30 秒确认窗及所有计时默认值。新增生成属性随 npm test，单独扩样见报告。
>
> 2026-12-15（AI、NPC 与牌谱）：[同座轮换盲测、分层结果与回放复测清单](audits/ai-npc-paipu-2026-12.md)。本机复核：Windows 上 `npm run build && npm run check && npm test` 650/650、构建产物与提交一致；Node 宿主无头浏览器进入大厅，资源加载与上轮一致。三档难度拉开、新高级整体变强、NPC 风格限损三项未达显著性，属下一轮工作；实机打牌和 Unity 回放界面未在本轮实测。本轮以 Linux 的真实牌谱解码核对为准，未复测 Unity 界面或 Windows。策略变化可能导致跨版本半局重演分叉，升级前请先打完旧局、导出备份。导入提示牌谱部分保存时不要刷新，先保留原导出并重试；真实宿主重点复查收藏回读、半庄跨手、抢北和杠宝显示。
>
> 上轮最后核对日期：2026-12-15。参阅[全量审查、日志时序与验收](audits/full-review-2026-12.md)（43 个提交，Linux 全量 598/598）。本机复核：Windows 上 `npm run build && npm run check && npm test` 598/598、构建产物与提交一致；Node 宿主无头浏览器进入大厅，静态白名单下页面资源全部正常（仅站点根 `/favicon.ico` 404，基线同样不存在）。实机打牌、三麻断线重连与静态宿主线上版本未在本轮实测。请用同一版本的页面、脚本和生成物，先打完旧半局、导出备份再升级。复测重点：三麻同页模拟断线且 AI 继续行动、后台回前台、跨手追帧、旧标签页停写、Node 正常关服后牌谱仍可读。以下 Edge 记录为历史验收，不代表本轮实测。
>
> 2026-10-23：基线 `27fa526` 上的用户试玩问题已修复：前台原生手牌可操作后起表，庄家每小局含连庄 8＋20；后台新窗口继续计时；耗尽备用只显示白色基础 5；原生倒计时改为每帧刷新，首个“5”不再因秒节拍错位多停 1～2 秒；基础与备用分别取整，备用不足 1 秒时“5+1”不再与黄色单数字来回闪；新页面重新进桌再重放，同页保留快照与消费确认。完整验证 **506/506**，受控 Edge 双宿主关闭重开通过。已获提交推送和线上更新授权；当前版本以 Git/Cloudflare Pages 为准。真实系统挂起、自然抢杠/抢北与移动端仍未完整验收。
>
> 2026-10-24：英文和牌结算的档位贴图原为直译 “Full Han / Jump Full Han / Double Full Han / Triple Full Han”，现由派生资源包改为 Mangan / Haneman / Baiman / Sanbaiman（ADR 0010，`tools/build_settlement_titles.py`）。原包、原清单和 `versions.json` 不动，`offline-patch.js` 改读 `versions.mj.json`。隔离无头 Edge 实测：静态宿主派生包一次加载成功，结算显示 Mangan/Haneman/Baiman/Sanbaiman；Node 宿主加载派生资源并进入牌桌菜单正常。全量 **510/510**。
>
> 2026-10-24：Kana/Toyone（NPC09）与 Toki/Sumire（NPC06）和牌时役种一次全部弹出，原因是它们的结算序列 `NPCxx_000` 丢了游戏自带静音片段 `Empty` 的引用；同一构建脚本派生了 4 个语音序列包补上。另外查明役名语音要和牌者好感度达到 Lv5（`MjWTbWarriorAudio`），而 NPC 原先发的是好感度 0，所以 NPC 和牌只播静音片段；现在 `mockjs/npc_roster.mjs` 让 NPC 也按满好感 6 发送，NPC 和牌会念役名（ADR 0011）。有界面 Edge 实测强制 Kana 自摸：原状 5 条役种同帧出现；只修序列时每条播一次 `Empty`、逐条亮出；NPC 好感 6 时每条播对应役名语音。未单独实测 NPC06。
>
> 2026-12-06：线上一局在明/加杠后报 `RuntimeError: null function`（栈：`SendCardEndProcess → UILefttopPanelCom.OnTryUpdateUIBaoCardInfo → UIMahjongItemCom.set_CardId`）。反编译确认原客户端在杠者打牌时会重显最后一张已存指示牌，而引擎在下家摸牌时才下发杠宝，于是每次明/加杠多占一格，第 6 格越界。现改为杠宝随杠者岭上摸牌的 `NtfSendCard.baoPreCard` 下发（规则上仍在弃牌后计入），重连快照 `openBaoPreCards` 含已下发的杠宝，连杠/杠后拔北时快照的 `pre*` 跳过前一杠，避免重连后重复显示（架构 10.0.1）。新增 `test/kan-dora-wire.test.mjs`（下发时机 6 例旧引擎全失败；连杠重连 4 例旧折叠全失败；新代码 10/10 通过），全量 **538/538**。**未在真实客户端复现或复测**。
>
> 2026-12-06：用户反馈打完一局牌谱为空。原因是牌谱从未实现：20801/20901/20803/20805 都落到 unsupported。现按反编译还原的 game_logic.proto 实现列表、回放、收藏和按 ID 查找（Share 的 `<ID>@<座位>`），引擎为牌谱另编全员明牌版通知；网页存 IndexedDB、Node 存 `userdata/paipu/*.json`，未收藏保留 100 场，随存档导出/导入（架构 12.6）。新增 `test/paipu.test.mjs`，全量 **546/546**。无头 Chrome 实测：静态宿主自动打完一局 → 刷新后 Log 列表仍在 → 收藏/命名、Rank Match 分类、回放（Show Hands 显示四家手牌）、按 `ID@2` 从 2 号位视角打开；Node 宿主列表和回放同样正常。未实测：Node 宿主收藏、修改器导出导入、超过 100 场裁剪（均有单测）。

> 2026-12-06：用户反馈回放「牌山」面板的牌山代码、盐字符串为空。引擎原本把 `duiCards*` 全填空。现每局开局按物理顺序（配牌 4-4-4-1 → 活牌山摸牌顺序 → 王牌，岭上墩在最后）生成牌山代码（一番街格式）和 32 位盐，`NtfGameStart` 下发 `SHA256(代码+盐)`/`SHA256(盐)`，`NtfGameStop` 公开 `duiCards`/代码/盐；SHA-256 用新依赖 `@noble/hashes`（同步），盐由 seed+局序号经 SHA-256 派生（不动 seed RNG，断线恢复重放后哈希不变；最初用 `crypto.getRandomValues`，破坏了同 seed 复现，全量测试 4 项失败后改掉）（架构 10.0.2）。新增 `test/wall-code.test.mjs`（四麻/三麻，用 `node:crypto` 独立复算哈希、核对配牌/摸牌/宝牌位置），全量 **548/548**。无头 Chrome 实测（静态宿主）：对局中左上角两个哈希与牌谱里的盐/代码重算一致；回放 Wall 面板显示整副牌（自己的配牌高亮）、王牌区 14 张且宝牌/里宝高亮正确、牌山代码与盐文本正常；三麻王牌按客户端 14 张分区，多出的 4 张落在活牌山区末尾（已知偏差）。用户同时反馈回放工具栏靠右：原预制体 `replayview/RightPanel` 锚点为右下 `(1,0)`、pivot `(1,0.5)`，属原版布局，未改动。
>
> `b598cc0` 保留刷新前当前决策已用时间，修复同连接再开局及恢复完成时切后台的起表问题，让子路径也加载派生结算/语音清单（ADR 0009、0011），并防止旧标签页覆盖其他页面已更新的存档。已推送 `main`，Cloudflare Pages 自动部署成功；复查结论见第 5 节。
>
> **产品范围（2026-10-18 起）：只做单机立直麻将（四麻/三麻）。** 四川麻将后端已删除（最后完整版本见提交 `a469df1`），四川、斗地主、掼蛋及好友/抽卡/邮件等外围入口一律返回原生“This feature is unavailable in offline mode”提示。

## 1. 先看结论

项目已经从不可维护的浏览器快照恢复为可以构建、测试和本地运行的 Windows 离线麻将游戏：

- Unity WebGL 原客户端继续负责界面；
- Node.js 回环服务负责静态资源、WebSocket、会话和本地档案；
- `mockjs/` 内的可维护源码负责权威牌局、规则、AI、计分和协议；
- 支持四麻/三麻的东风战与半庄；
- 正常运行不应访问外部服务；
- 2026-10-23 历史专项全量 **505/505**，含前台可操作起表、后台新窗口、冷启动进桌、消费确认与日志去重；受控 Edge 验证双宿主关闭重开；备用耗尽时的颜色已于后续改为白色基础样式（见第 5 节）。历史专项不代表全部语言或设备已验收。
- 仅保留 `start-game.bat` / `npm start`，始终加载国际版，默认端口 8765；首次英文并保留已选语言，默认同意条款。修复旧 PlayerPrefs 配额误写造成的资源初始化中断，以及 UTC+8/UTC+9 日界错位造成的签到/空奖励窗。45 份协议静态一致支持后端兼容，不代表完整 UI 等价；不恢复非立直玩法。机制见架构第 6.1 节；
- 立直：逐动作不变量与规则/计分边界回归、四杠散了与振听细则、同进程 `Offline2OnlineGameScene` 重连快照、低/中/高级共用框架（启航/逐梦低级、乘风中级、御龙高级；一局战默认中级，见 ADR 0006）、结算界面好感度回显均已完成；
- 2026-10-22：高级 AI 的剩余枚数、合法立直、振听、赤宝缓存、国士风险、共享预算与三麻拔北估值/保牌已补回归；牌形缓存减少重复计算。新旧对照四组 30 种子均未证明强度提升，旧数字撤回；方法与结果见 [ADR 0006](adr/0006-riichi-ai-levels.md)。此前中文/英文浏览器验收及结算同步、改名修复保留；大厅保持原版资源；本轮另在隔离档案中文浏览器复现并消除登录后的空奖励窗/签到页，直接进入主界面；
- 先前额外执行过四种模式共 **100 场多 seed 自战**；本轮另将四模式 × 5 种子共 20 场的通知边界不变量检查固化为测试；
- 本轮修复 AI 非法明杠/拔北、食替、流局本场和终局判定、托管竞态、拔北岭上、暗杠红宝及包牌本场，详见 [`backend-audit.md`](backend-audit.md)。
- 后续修复历史“不鸣”设置与当前界面不同步造成的立即过牌；新页面不自动激活历史自动操作，明确提交的开关仍生效。新增会话级吃/碰/杠与 5+20 秒回归，浏览器显示仍需人工复测。
- 新旧档案一次性初始化三四麻七段（17级/2300PT），雀币现有余额×100，其余指定商店货币999999；消费/升降段以后不再补满。用户确认保留原房间上下限，因此七段开放乘风/御龙，不开放低级启航/逐梦。
- 雀币、招募、杂货、荣耀四商店已接入真实扣款/发货/限购/刷新与存档，26项新增回归含真实WS停服重启；修复Windows文件占用导致的原子替换失败。浏览器仍需人工点选验收。
- 维护入口：`mockjs/economy.mjs`、`mockjs/shop.mjs`、`mockjs/economy_catalog.mjs`及`tools/extract_economy_config.py`。生成器需UnityPy/Brotli，游戏运行不需要Python；不直接编辑生成目录或Unity文件。架构及边界见第12章和ADR 0003。

- 2026-10-22（续）：新增网页版（ADR 0007）。静态托管时后端在页面内运行、存档在 `localStorage`，可部署到 GitHub Pages 子路径；Node 版保留，两边共用 `mockjs/profile_host.mjs`（档案、补给、记账、修改器）。右侧 ⚙ 存档修改器可改昵称/段位/钱包、重置战绩、导入导出、新账号，对局中拒绝修改。中文 `Build/` 归档到 `archive/zh-client/`，`tools/extract_economy_config.py` 改读 `Build_intl/`（目录数据不变）。Playwright 真键盘实测：静态子路径与 Node 版的修改器输入、Apply & Reload、持久化均通过。GitHub Pages 尚未启用，线上未验证。
- 2026-10-22（再续）：19 位个性 NPC 与对局恢复（ADR 0008）。`mockjs/npc_roster.mjs` 定义名单（固定角色/皮肤，风格五轴 + 情景特性，比赛种子抽人）；原配置只有 19 套皮肤，README 的 23 套已更正。引擎记录真人决策，`activeMatch` 随档案保存；刷新或服务重启后重演到原局面并冻结真人计时，离开超过 5 分钟由中性 AI 代打结算并给英文提示。`npm test` 433/433；Playwright 实测：网页版中途刷新续局、超时代打提示与关闭、Node 版中途刷新与服务重启续局均通过。
- 2026-10-22（部署，已被下一条取代）：GitHub Pages 曾启用（`main` 分支根目录）。推送 `main` 即自动重新发布。线上实测：入口、`game.html`、脚本与 `Build_intl/` 全部 200，Unity 进入大厅，存档写入 `localStorage`。Pages 不发送 `Content-Encoding: br`，`.unityweb` 由 Unity 加载器在浏览器端解压；`Cache-Control: max-age=600`。
- 2026-10-22（迁移到 Cloudflare）：仓库改名为 `kunkun9527/mahjong-dream`；网页版改由 Cloudflare Pages 发布，地址 <https://mahjong-dream.pages.dev>（关联 GitHub，推送 `main` 自动部署；无构建命令、输出目录为根目录、环境变量 `SKIP_DEPENDENCY_INSTALL=true`），GitHub Pages 已关闭。`_headers` 让 `Build_intl/*.unityweb` 带 `Content-Encoding: br`（浏览器原生解压，实测解压后 wasm 正确）并给 `*.bundle` 设 immutable 长缓存；`offline-patch.js` 去掉游戏资源请求里的 `Range: bytes=0-`，修复资源包每次打开都整包重下（实测第二次打开 20 个构建/资源请求只传 2 KB）。首次打开仍需下载约 80 MB 资源（游戏逐个串行下载，网络约 86 s、Unity 处理另占约 140 s，从挪威节点实测）。网页版存档键改为 `mahjong-dream/profile`，旧键首次读取时自动迁移。本地文件夹仍名为 mahjong-dream-snapshot，待用户自行改名。

剩余工作见第 5 节；下一步方向由维护者另行确定。

## 2. 接手后的前 10 分钟

按顺序执行，不要先修改代码。

### 2.1 确认环境

要求 Windows 11、Node.js 22 或更高版本。在项目根目录执行：

```bash
node --version
npm install
npm run check
npm test
```

预期结果：

- Node 主版本不低于 22；
- JavaScript 语法检查通过；
- 全部测试通过；最新数量和命令见第 5 节（本轮 496 项；实机验收范围与未覆盖场景见第 5 节）。

如果测试数发生变化，以当前测试输出为准，但任何失败都必须先解释，不能通过删除或跳过测试来获得绿色结果。

### 2.2 查看工作区，不要清理

```bash
git status --short
git diff --stat
git diff --check
```

AI/大厅/注释改动已提交推送至 `4ac49cd`；条款/红点在本地提交 `33842af`。当前统一入口和回归修复已获维护者授权提交并推送；状态以 `git log` 和远端 `main` 为准。接手时仍应检查工作区；未提交改动不是可随意清理的临时文件。

**禁止执行：**

```bash
git reset --hard
git clean -fd
git checkout -- .
```

也不要擅自 stash、提交或拆分现有改动。正式整理提交前，应先由维护者确认提交边界。

### 2.3 建立阅读上下文

依次阅读：

1. [`../GLOSSARY.md`](../GLOSSARY.md)：产品术语与明确边界；
2. [`adr/0001-filesystem-owned-local-save.md`](adr/0001-filesystem-owned-local-save.md)：本地存档决策；
3. [`adr/0002-use-mahjong-soul-ranked-rules.md`](adr/0002-use-mahjong-soul-ranked-rules.md)：唯一规则基线；
4. [`technical-architecture.md`](technical-architecture.md)：完整技术架构和文件索引；
5. [`repair-backlog.md`](repair-backlog.md)：完成状态与剩余验收项；
6. [`../codemap.md`](../codemap.md)：代码地图、开发命令和修改规则（各目录另有 `codemap.md`）。

四川、斗地主、掼蛋不在范围内。若将来要恢复，从 git 历史（`a469df1` 及之前）取回四川代码、ADR 0004/0005 和多玩法计划，不要在当前代码上从零重写。

完成标准：能够回答“谁拥有权威状态”“浏览器能否直接改牌局”“档案保存什么”“重连能否跨进程”这四个问题。

## 3. 当前架构边界

### 3.1 单一事实来源

| 领域 | 权威来源 |
| --- | --- |
| 产品定义与术语 | `GLOSSARY.md` |
| 规则争议 | `docs/adr/0002-use-mahjong-soul-ranked-rules.md` |
| 存档设计 | `docs/adr/0001-filesystem-owned-local-save.md` |
| 功能完成状态 | `docs/repair-backlog.md` |
| 运行时牌局状态 | `mockjs/engine.mjs` 的 `GameEngine` |
| 持久化状态 | `userdata/profile.json`，由 `local/profile.mjs` 管理 |
| 浏览器 bundle 源码 | `mockjs/`，不是 `mock/riichi.js` |

### 3.2 依赖方向

```text
start-game.bat
  -> local/launcher.mjs
      -> local/server.mjs
          -> local/profile.mjs
          -> mock/*.js
          -> mockjs/browser_entry.mjs
              -> mockjs/engine.mjs
                  -> tiles.mjs / shanten.mjs / ai.mjs / yaku_map.mjs
```

Unity 客户端和浏览器消息都不是牌局真相。所有动作必须由引擎根据当前动作窗口和实体牌进行合法性校验，再提交状态变化。

### 3.3 运行边界

- 服务只监听 `127.0.0.1`；不要改成局域网或公网服务。
- 单进程、单本地档案、单活动页面。
- 页面关闭后由公平 AI 接管并完成比赛。
- 立直重连下发 `Offline2OnlineGameScene` 快照（不安全切点退回整手重放）；未完成比赛以“种子 + 真人决策记录”存进档案，刷新或服务重启后重演恢复，离开超过 5 分钟由 AI 代打结算（ADR 0008）。
- 牌谱（Log）只保存完成的整场：未收藏的最近 100 场加全部收藏，全员明牌；网页存 IndexedDB，Node 存 `userdata/paipu/`，随存档导出/导入（架构 12.6）。
- `Build_intl/` 是唯一启动构建；静态协议核验及隔离无头启动/大厅回归不等于全量 UI 验收，移动端不在验收范围。
- 保留原 Unity 构建原件；正式入口加载哈希固定的派生计时 WASM，清单来源哈希或派生文件对不上即中止启动（构建与测试校验原件），Unity 升级需按 ADR 0009 重新派生。

## 4. 已完成工作的关键内容

当前工作区中的主要修复包括：

### 工程与服务

- Node.js loopback HTTP/WebSocket 服务和 Windows 一键启动；
- 静态资源 MIME、Brotli、Range、HEAD 与路径穿越防护；
- 单活动 WebSocket 租约和 2 MiB 消息限制；
- 端口占用、资源缺失、浏览器启动失败和损坏存档的中文诊断；
- 外部 WebSocket、fetch、XHR 和 script 请求的离线拦截。

### 会话与协议

- 大厅、匹配、组桌、取消和对局桥接；
- 修复“组桌完成后取消仍幽灵开局”的两级 timer 竞态；
- 未实现请求返回明确非零失败，不再伪装为空成功；
- schema-less Protobuf 的 BigInt、fixed64 和重复字段修复；
- 页面关闭后冻结等待 5 分钟、超时公平 AI 代打，以及跨刷新/服务重启的对局恢复（ADR 0008）。

### 麻将规则与比赛

- 四麻/三麻东风战与半庄；
- 权威动作校验、原子动作提交与 5+20 秒操作时限；
- 振听、立直后暗杠、抢杠、抢拔北、多人荣和、包牌、流局满贯；
- 杠宝时机、四杠散了、四家立直、四风连打；
- 三麻牌池、禁吃、拔北、自摸损与宝牌循环；
- 东风南入、半庄西入、飞人、必要点、和了止/听牌止；
- 三四麻独立段位、终局成绩、金币与累计战绩。
- 立直一局战（1-Round）：按原配置收报名费、只打一手、按番数发奖并弹原奖励窗，不改段位与战绩（见技术架构第 23 节）。

### 稳定性与复现

- 显式比赛 seed 驱动牌山、AI、机器人外观和牌桌标识；
- 存档串行写入、唯一临时文件、原子替换和损坏备份；
- 固定 seed 四模式终局测试；
- 额外 100 场多 seed 自战通过。

精确实现位置和调用链不要在本文重复维护，请查阅 [`technical-architecture.md`](technical-architecture.md)。

## 5. 当前状态与未完成事项

### 系统校时与网页版存档降级（本地修复，未发布）

- 真人决策耗时改用单调时钟，系统时间前后跳变不再影响倒计时、重连快照和备用时间扣费。静态宿主遇到拒绝存储或配额不足，保留原存档、允许本页临时游玩并持续提示不保存；参见 ADR 0007、0009。中英文 README 已把固定的 30 MB 改成冷缓存实测约 106 MiB 的单次样本说明。
- 9 项新增回归均先复现失败。本地 `npm run build && npm run check && npm test && git diff --check` 通过，528/528。隔离 Chrome 禁用 `localStorage` 后仍能进入四麻东风战、显示警告并手动弃牌；局内模拟系统时间拨回/前拨 60 秒，同一基础段从 4.944 秒降至 4.811、4.689 秒，没有回涨或跳到零。配额耗尽以自动化故障注入覆盖。
- 自动 Spec 审查的两处发现已修：`game.html` 的 IndexedDB 预设被拒绝时不阻塞启动；`web-host.js` 在新存档槽为空时保留旧档迁移。`node --test test/host-diagnostics.test.mjs test/intl-preferences.test.mjs` 23/23。隔离 Chrome 同时拒绝 `localStorage` 与 IndexedDB 后，确认客户端仍能进入四麻东风、显示警告并手动弃牌；引擎在约 280 毫秒接受首个出牌请求，来源是 `client`，不是超时。

### 上一轮：公网部署后复查 `b598cc0`

- `npm run check && npm test` 519/519 通过。隔离 Chrome 在 `mahjong-dream.pages.dev` 实际进入四麻东风战；刷新前约 17.99 秒备用，恢复后冻结至消费确认，起表时剩 17.91 秒。实际加载 `versions.mj.json` 及派生 Arts 清单均返回 200；NPC06/NPC09 的四个中日派生语音包 HEAD 均为 200。未逐角色听测，未新验收移动端、系统挂起及自然抢杠/抢北。

完成度以 [`repair-backlog.md`](repair-backlog.md) 为准，这里只列交接要点。

### 玩家拿牌后起表与冷启动重连修复（2026-10-23）

- 前台从原生 InitCountDown 可操作信号、渲染空闲和绘制机会后才启动权威窗口，不计发牌动画；每小局含连庄庄家首手 8＋20，其余 5＋剩余备用。窗口与连接隔离，旧/重复信号无效。后台新窗口直接就绪，不等待暂停的 rAF；保留后台继续与真实断线冻结。
- 新页面身份走既有进桌流程（20408/20014），收到 ReqPrepare 后整手重放；同页面重连才尝试快照。此前新页面直接快照会卡 MGReLoadState，直接重放也可能停在大厅；不能把“收到了 ACK”当作已恢复手牌。现在确认条件也要求当前原生手牌窗口已建立；未确认仍冻结并重试，没有固定延时兜底。
- v3 派生客户端保留真实基础/备用投影，备用为 0 时曾将 UpdateTimeText 引向黄色单数字分支（后经用户确认应为白色，已在下一项修正）；不是仅测 5==5。重复粒子 missing-mesh 警告按 mesh 保留首条，其余未知警告和错误仍保留。重放日志改为本批实际帧数，不再把历史下标当成发送量。
- 真实隔离 Edge：Node 四麻关闭浏览器后重新打开同档案恢复实际手牌，桥接 applied=8，且没有 30 秒确认循环；同页暖恢复亦成功。静态三麻关闭重开后正常恢复，截图确认普通基础色 3+20 与备用耗尽的黄色单数字 5。开局实测确认先冻结、原生 ready 后起表；连庄参数有三/四麻自动回归，未自然打完整局逐屏人工验收。未触碰真实存档。
- 失败回归先验证提前扣时、未进桌伪确认、颜色分支与后台 rAF 漏洞；修复后 `PYTHONPATH=<临时依赖目录> npm run build:clock` 重复构建哈希一致，`npm run build && npm run check && npm test && git diff --check` **505/505**，0 失败/取消（约 70.6 秒）。原始 Unity SHA-256 仍为 `730effb3…cab9`；随后为修正首个“5”停顿，派生客户端改为每帧刷新倒计时显示（计时规则不变），派生 SHA-256 曾为 `312469f0c2df9dfce860e551992c41652631b8060e98a3ab053494da2e00a04c`；全量 **505/505** 通过，隔离执行原生 `OnTimer` 四种节拍相位下“5→4”均为 1 秒，后端 25 秒照常用完。
- 用户试玩反馈两处显示问题并已修正：① 备用剩余不足整秒时（如 0.8 秒），桥接把总余量整体取整，使“+N”在 1 与 0 间每秒切换，原生随之在白色“5+1”与黄色单数字间闪烁；现基础、备用各自向上取整，基础阶段“+N”恒定。② 备用耗尽时原生按“+N”是否可见选颜色，显示为黄色；现在仅“基础阶段且无备用”这一情形补选白色基础样式，其他颜色路径不变。服务端计时、起表与超时均未改动。验证：新回归在旧代码下 6 项失败、修复后 `test/clock-bridge.test.mjs` 15/15；隔离执行派生 WASM 的真实 `OnTimer`/`UpdateTimeText`/`mj.apply` 并接入真实 `clock-bridge.js`，逐帧记录：备用 0.8 秒为“5+1…1+1 白 → 1 黄 → 0”，备用 0 为“5…1 白 → 0”，5+20 为“5+20…1+20 白 → 20…0 黄”，均触发原生到点；同一探针对旧版复现“5+1 白/5 黄”闪烁与黄色 5。全量 **506/506**。派生 SHA-256 `0d6b04dfe140c028cf42811cd9c1af96e35768a75cc73fe317d1224bca07083e`。未做真实牌桌人工复测。
- 独立 Spec 审查指出后台新窗口依赖双 rAF 会停表，已补双宿主失败回归并修正。用户已授权本批提交、推送与更新线上；发布状态以 Git 和 Cloudflare Pages 为准。全量语言、移动端、自然抢杠/抢北及系统级挂起未验收。

### 上一轮：庄家首手 8 秒与备用耗尽显示（2026-10-23）

- 用户最终确认：每小局（含连庄）庄家首手 8＋20 秒；其他决策基础 5 秒＋剩余备用。原有全局 5 秒和每局 20 秒备用不变，只给 `runHand()` 的庄家首手窗口传入 `baseTime + 3`；首手 10 秒实际仅扣 2 秒备用。后续、断线恢复和重演不能重复补时。
- 不改全局基础公告或派生 WASM。现有单窗口投影负责客户端首手的真实 8 秒、备用扣费、截止与恢复余量。
- 单数字不是新增 UI：提取并执行原 Unity `UpdateTimeText` 函数（仅桩化 Unity UI/时间接口），4 组断言验证 8＋20、5＋20、备用倒数 5、备用耗尽后的基础 5。最后两者均隐藏后缀并使用同一单数字色彩/阴影分支。初期桩的签名和函数表槽位假设有误，按原 WAT 核准后通过；不是完整牌桌或物理像素验收。
- `node --test --test-timeout=10000 test/human-clock-regression.test.mjs test/clock-bridge.test.mjs`：**25/25** 通过，含三/四麻实际 `mock/riichi.js` 在 VM 中的准备、连庄首手与非庄家回归。庄家错误基础 5 秒的旧实现先复现 5 条失败。
- `npm run build && npm run check && npm test && git diff --check`：**496/496**，0 失败/取消/跳过，约 51.1 秒。独立 Spec 审查发现 1 项低风险交接文档仍写庄家 5＋20 的问题，已同步第 6 节验收步骤为庄家 8＋20、非庄家 5＋20；未发现可确认的实现缺失、越界或代码错误。审查为只读静态检查。用户已授权本批修复提交、推送并更新线上；真实 Unity 牌桌人工验收未完成。

### 起手只剩 13 秒：准备串局修复（2026-10-23）

- 用户要求修复起手未获得完整 5＋20 秒的问题。真实日志显示 `NtfGameStart` 早于本局 `ReqPrepare`；旧 `_prepared` 缓存会让重复准备跨局生效，15 秒兜底也会在客户端未准备时开牌。
- `mockjs/engine.mjs` 删除缓存、准备计时器及暂停/恢复该计时器的逻辑，只释放当前准备等待。等待在准备通知前安装，合法同步回复不丢失；真人等待不再超时强制开牌，托管/停止仍可退出。历史通知先入重演轨迹，随后才判定追平；停止期间不能新建准备等待。没有修改显示样式或用额外秒数掩盖问题。
- 新增三/四麻重复与提前准备、延迟 12/25/85 秒、等待超过 15 秒、断线恢复、同步回复、托管/停止与重演期间停止回归。旧实现先复现 4 条失败断言；相关计时、鸣牌和记录恢复 **45/45** 通过，补充停止边界后计时/恢复 **21/21** 通过。
- 最终 `npm run build && npm run check && npm test && git diff --check`：**492/492**，0 失败/取消/跳过，约 49.0 秒。独立 Spec 审查发现 1 项生成 bundle 未同步（审查时读取旧产物）：已重新构建 `mock/riichi.js`，另用 `node --test --test-timeout=5000 M:/Temp/mahjong-prepare-bundle.test.mjs` 在 VM 中执行实际浏览器产物验证停止边界和重复准备，**2/2** 通过；脚本收尾清理。没有其他 Spec 发现，审查员未独立跑测试。该准备修复与庄家首手修复一并获授权提交推送；真实 Unity 客户端在结算停留后进入下一局的起手时间尚未人工验收。

### 默认日志降噪（2026-10-23）

- 基线 `2c8a2f5`，用户授权验证后提交推送。真实旧日志 5,922 行中空鸣牌 2,274 行、AI 886 行、前端 769 行、成功心跳 31 行；历史重演完成前已有 1,614 行。旧文件不删除、不改写。
- 默认去掉内部 clock open/arm/wait、空鸣牌候选/收尾、摸牌/AI 计算、成功心跳及重演细节；实际决策结果、计时结算/暂停/恢复/超时、断线同步和未知警告/错误继续记录。异常请求及普通请求结果仍保留，无完整载荷。
- 页面普通 Unity/SDK 输出和已知 FS.syncfs 性能提示留在 DevTools、不再持久化；外网拦截仅省略默认明细、不改变拦截行为。Node 导出不重复附加已上传页面行，未上传异常仍导出。时间戳统一由宿主写入，去掉嵌套时间。
- Node 后端 `MJ_DEBUG=1`、页面/静态后端 `?mjDebug=1` 可恢复细节。无需新依赖，不改牌局、计时或消费确认门禁。
- `npm run build && npm run check && npm test && git diff --check`：**486/486**，0 失败/取消，约 48.6 秒；定点 69/69 通过。相同种子三麻单手默认 52 行、调试 253 行（减少 79.4%），分数均为 `[22000,27500,25500]`；数字仅代表受控样例。独立 Spec 静态审查无发现，未独立执行测试或实机验证。本轮未做真实 Unity 新日志人工验收。

### 倒计时、诊断与派生计时客户端（2026-10-23）

审查基线为 `ae38dd5..24d13ad` 最近 6 次提交及相关调用链；用户随后批准修复，并批准正式接入派生计时客户端（保留原件、独立派生文件、哈希约束；当时不提交、不推送、不部署；收尾时已另行批准提交和推送至 `origin/main`，触发自动部署）。未修改 Unity 原件、原 protobuf 协议或真实存档；JSON 侧带只供双宿主桥接使用。

**当前契约（用户最新纠正，覆盖前轮 25 秒首手约定）**：每小局（含连庄）庄家首手基础 8 秒＋本小局共享备用 20 秒；庄家后续与非庄家基础 5 秒＋剩余备用。备用耗尽时只显示单数字 5，使用原生单数字倒数样式；服务端另留 3 秒网络宽限，不计入可见时限。失焦或切后台对局和倒计时继续，返回前台不关闭连接、不主动恢复同步；只有真实断线及其重同步冻结剩余时间，恢复只续走余量、不重置或补满。已停止其他方面的架构审查，优先完成本次修正。

**当前实现**：
- `mockjs/engine.mjs` 以单一真人窗口时钟统一公告、超时、扣费、快照和 `humanClockState()` 投影；窗口 ID、计时生命周期、迟到 ACK、缓存消费与操作来源都有日志。
- `mock/server.js` 集中“连接存在 + 重同步完成”门禁，双宿主共用；无 20162 时保持冻结并重试。`local/server.mjs`、`web-host.js`、`offline-patch.js` 的可见性暂停、心跳看门狗及前台主动重连已删除；`clock-bridge.js` 不再因隐藏页面冻结活动窗口。
- 多响荣和全部赢家校验后再提交包牌；空鸣牌窗口统一收尾。
- Node 日志直接落盘，`/api/diagnostics` 本地导出并受限接收前端异常；静态宿主保留有界诊断历史。不发远端，不记完整存档/网络载荷。独立审查发现 quiet 会隐藏普通请求结果；已新增不受 quiet 影响的 `[request]` 摘要（请求 ID、序号、大小、handled/replay/unsupported/error、响应 ID），不输出载荷；`test/offline-content.test.mjs` 已补回归。
- 派生计时客户端（[ADR 0009](adr/0009-derived-unity-clock-client.md)）：`npm run build:clock` 由原件生成 `Build_intl/mj-h5.clock-42f4d01559f16d7a.wasm.unityweb` 与清单；`clock-bridge.js` 校验哈希后加载，双宿主把权威余量交给原客户端倒计时，整手重放也显示冻结余量。v2 新增真实末帧消费、渲染空闲与 Reload 返回对局的确认；服务端绑定当前连接/批次/计数验收后才续时，漏帧则追帧，缺少确认则冻结并重连。
- 回归入口：`test/human-clock-regression.test.mjs`、`test/clock-bridge.test.mjs`、`test/riichi-reload-server.test.mjs`、`test/robbed-tile-regression.test.mjs`、`test/host-diagnostics.test.mjs`、`test/local-service.test.mjs`、`test/intl-preferences.test.mjs`。

**已验证**：
- 历史（前轮 25 秒首手约定）：`npm run build && npm run check && npm test && git diff --check`：**480/480**，0 失败/取消/跳过，约 48.3 秒。新契约先由 6 条失败断言复现，再删除旧行为后通过；35 条宿主恢复定点测试亦通过。构建更新 `mock/riichi.js`，没有改 Unity 原件或派生 WASM。本次独立 Spec 审查未发现缺失、越界或可确认的错误；审查员只读静态检查，未独立运行测试或浏览器。
- 历史：前轮最终全量 **477/477**，0 失败/取消/跳过，约 63.5 秒；当时验证消费确认门禁与普通请求日志。
- v2 受控无头 Edge：Node 四麻快照恢复收到真实 Unity `mjSyncAck` 后服务端才解冻；静态三麻强制整手重放在 ACK 发送时仍 `humanPresent=false`，同一窗口余量保持冻结，服务端验收后才转为活动。末帧消费、渲染与绘制机会、同一 Reload 状态机、隐藏/旧连接、错批次/计数、追帧及超时回归均在 `clock-bridge` / `riichi-reload-server` / `match-recovery` 测试中。
- v2 `PYTHONPATH=M:/Temp/mahjong-clock-rebuild-deps npm run build:clock` 重复生成相同产物；解压 WASM 哈希 `42f4d01559f16d7a564ec82632d4be9dc3a85b51d42841e787cf08fd0625cd90`，压缩哈希 `95d6e473…bdc`；`node --test test/clock-bridge.test.mjs` **6/6**。原件哈希仍 `730effb3…cab9`。临时依赖安装方式见 ADR 0009，目录清理后须重新安装。
- 历史：补普通请求结果日志后 `npm run check && npm test && git diff --check`：**473/473**，0 失败/取消/跳过，约 45.8 秒。新增日志用例先以 `0 !== 3` 失败，修复后通过。
- 此前 `npm run build && npm run check && npm test`：**472/472**，0 失败/取消/跳过；接手收尾时已重跑，结果相同。`git diff --check` 通过；`sha256sum Build_intl/mj-h5.wasm.unityweb` 仍为 `730effb3…cab9`。
- 历史实机证据（含已撤销的首手 8 秒补偿，不作为当前 25 秒契约的验收）：隔离 Edge（独立用户目录、端口 8771/8772/9337）从**正式** `game.html` 启动两种宿主，日志均为 `[clock-bridge] ready build=501153db752d03ee`。静态三麻与 Node 四麻各跑一遍：活动 15 秒后冻结显示 18 秒；禁用快照强制 20162 整手重放，前后投影完全相同；续时后原客户端在约 33.1–33.4 秒自行发出 `client-timeout`（服务端宽限内），备用扣到 0；下一窗口为 5 秒基础段，用掉约 2.1 秒后再重放仍显示 3 秒。
- 静态托管不带 `Content-Encoding` 时，派生文件靠内嵌 Unity Brotli 标记由 loader 解压；Node 服务以 `br` + `application/wasm` 发送（有回归）。
- 历史 v1 派生构建复验：默认 Python 缺少 `wasmtime`，先按 ADR 0009 把固定版本 `wasmtime`/`brotlicffi` 安装到临时目录，用 `PYTHONPATH` 指向该目录后执行 `npm run build:clock` 成功；派生哈希仍为 `501153db…7243`，`node --test test/clock-bridge.test.mjs` **4/4**。这些依赖不属于运行时或项目依赖。

**未验证 / 已知问题**：
- 独立 Spec Reviewer 的 2 项发现均已修复：高风险提前解冻改为 v2 客户端消费确认门禁；中风险 quiet 隐藏普通请求结果改为默认 `[request]` 摘要。原问题先失败复现、修复后由正式回归与上述实机证据验证。按流程修复后未再发起第二轮审查，Reviewer 未独立运行测试或校验派生 WASM。
- 真实物理屏幕呈现无法由 WebGL/JS 严格确认；门禁依据真实 Unity 状态、渲染队列及两次绘制机会，而非固定延迟。
- 整手重放由禁用快照强制触发；未自然触发抢杠/抢北，未验收真实系统级后台切换、移动端与全部语言。
- 前轮 Node 后台停心跳造成冻结、返回主动重连的设计已按用户实测反馈删除。当前自动测试覆盖双宿主失焦/隐藏/返回不发可见性请求、不关 WS，镜像余量随墙钟继续减少、服务端无需心跳也会正常超时。真实桌面浏览器后台行为尚未人工验收；浏览器/操作系统完全挂起页内 JavaScript 时，静态宿主无法保证持续执行。
- 派生文件与当前国际版强绑定；中文归档客户端未接入桥接。
- 测试修复：`test/shop-service.test.mjs` 忽略 Node 时钟文本帧；`test/local-service.test.mjs` 避开 Windows 随机分到的 fetch 禁用端口（偶发 `bad port`）。
- 前轮隔离浏览器、Node/静态验证服务已停止（8871/8872/9319 无监听），临时脚本、依赖、日志和中间派生版本已清理，仅保留清单对应的 v2 交付文件。前轮提交已推送至 `origin/main`（`052e95b` / `fe6bfef`）；用户已批准先提交并推送本次 25 秒与后台继续修正，再清理日志并发布；实际远端状态见 Git。

### 已验证（2026-10-22）

- 本轮 `npm run build && npm run check && npm test && git diff --check`：414/414 通过，0 失败/跳过；bundle 已重建（本轮未改引擎，生成物无差异）。`node --test test/offline-content.test.mjs test/intl-preferences.test.mjs test/local-launcher.test.mjs test/local-service.test.mjs`：47/47；覆盖旧错误配额修复、条款同意、六种语言保留、唯一启动入口与固定端口、活动/公告红点和 UTC+9 日界。
- 静态核验：提取出的 45 份协议完全一致，另 2 个反射初始化器未恢复；两版原始构建版本不同，不把协议一致等同于完整 UI/运行时等价。停止逐项浏览器比较，仅针对用户启动回归验收：真实无头 Edge 修复前捕获 PlayerPrefsException，修复后资源加载并连接 WS；UTC+9 边界档案修复前触发签到与空 Get Rewards，修复后同档案直接进入大厅，无 100620 或签到/奖励视图调用。真实档案与 Unity 未修改。本轮自动 Spec 审查未发现缺失、越界或可确认的错误，审查员未独立运行测试；上一轮 AI 结果见 ADR 0006。
- 无头 Chrome + Edge 浏览器验收（隔离存档 `M:/Temp/acc/ud`）：中文与英文（`?mjLang=en`）登录、大厅、首签、四麻御龙东风/半庄、三麻乘风半庄完整比赛（含自动拔北）与原结算、结算后段位条/金币即时刷新、中途刷新重连、第二标签页被拒、商店购买、斗地主/掼蛋快速开始离线提示、改名（需改名卡）、换装、对局设置；停服重启后昵称/造型/设置/段位保留。详见 `repair-backlog.md`“端到端手测”。

### 已验证（2026-10-18）

- 浏览器（隔离无头 Chrome + CDP，端口 8790，隔离存档 `M:/Temp/mj-ud`）：
  - 立直四麻中途刷新：20163 附局面快照后可继续出牌；
  - 立直三麻一局战与（删除前的）四川血流结算界面均显示好感度 Lv.6 / MAX；
  - 四川快速开始：服务端回 20404 `f1=10` 并推 20106，客户端弹出 `Server Debug：{"log":"离线模式下此功能不可用"}`，停留在选房页，不卡匹配。

### 未验证 / 已知问题

- 一键启动器拉起真实桌面浏览器、匹配中取消及全部语言的完整游戏流程未在本轮验收；活动/公告红点最终显示尚未实机复核。
- 问候语修改离线不支持（返回离线不可用提示），客户端字段落点未知。
- 离线提示带客户端自带的 `Server Debug：` 前缀、只显示约 0.5 秒，原客户端没有更友好的通用飘字通道。
- 立直重连快照的抢杠/抢北窗口、若干期限字段语义未实机核验（这些切点退回整手重放）。
- 三档均保留直接影响向听的北，但未完整比较保北/拔北收益或抢北风险。高级真实点数搜索只覆盖一向听以内，对手仍为静态读牌估计；本轮强度差异未获统计支持，尤其三麻放铳倾向需独立样本验证（见 ADR 0006）。
- `mockjs/ai.mjs` 边张两符修正依赖 `riichi` 1.2.0 的内部表示，升级该依赖时需重新验证。
- 无头 Chrome 中 Unity 渲染比服务端慢几十秒到几分钟，截图要等待并以服务端日志为准。

## 6. 下一步

等用户授权发布后，用隔离浏览器在托管页复验一局四麻；验收条件见文末。

### 上轮：三档统一、安静大厅、英文注释

- 用户确认按高级能力逐层裁减，不故意做错；启航/逐梦低级、乘风中级、御龙高级，一局战/默认中级。保留高级现有能力；三档共享合法性、关键北保护、押引框架和隐藏信息隔离。详见 [ADR 0006](adr/0006-riichi-ai-levels.md)。
- `node --test test/ai-*.test.mjs`：62/62；`node --test test/offline-content.test.mjs`：30/30。两种子 × 六座次 × 两种人数 × 两组等级，共 48 场分级冒烟正常终局；样本只检验运行与耗时，不证明强度排序。
- `mock/userdata.js` 的 `normalizeOfflineLobby()` 在登录和查询前更新日期与强弹标记，模块版本至少 `day * 1024`，兼容昨日缓存；现已从原中文 UTC+8 改为国际版 UTC+9。不改余额/月卡权益/已有领取记录，保留正常结算、一局战和有效商店回包。
- 浏览器：隔离临时存档、端口 8766，从 `/` 启动原中文 Unity；改前有空“获得奖励”窗，随后有签到页；改后直接出现大厅，未自动弹奖励/月卡/活动页。手动点推广入口、英文客户端及跨日实机未重新验收（跨日逻辑有单测）。当时裸 `game.html` 存在原 Unity URL 解析异常；当前统一入口已补齐缺省参数并验证裸 URL 启动。
- Writer（Haiku）已完成自有源码/测试/工具注释英文化，排除字符串、测试名、文档、生成/第三方、Unity 和存档。主会话独立核验全部 74 个候选文件：38 个文件仅有注释变化，其余不变；JS、HTML 内联脚本/CSS、Python 与批处理的非注释内容一致。受版本控制的自有源码残留中文注释扫描为 0；忽略的历史临时脚本不在范围。译文未逐条人工审读。
- 完整构建/语法检查/回归 402/402 通过；自动 Spec 审查无缺失/越界，确认 1 项低风险：`mock/server.js:828` 将“不能先认定服务端无问题”译反，现已改为“do not assume the server is fault-free”。修正后重跑构建、语法、402 项测试、差异检查及 74 文件非注释等价核验，全部通过；无忽略的审查项。主会话另校正 honba、押引及三档共用鸣牌注释。
- 本轮临时快照/脚本/隔离存档已清理，8766 测试服务与测试标签页已关闭；仅保留 `M:/Temp/mj-tier-work/bench/` 的分级冒烟 JSON/CSV，不触碰真实 `userdata/`。上一轮基准 JSON/CSV 仍在 `M:/Temp/mj-ai-current/`。

### 上轮已验证：四麻/三麻高级 AI 修复

- 在原未完成补丁上继续修复，保留既有架构、房间难度路由与中级策略；不新增依赖，不改 Unity、协议、存档格式或真实 `userdata/`，不提交/推送。
- 源码涉及 `mockjs/engine.mjs`、`mockjs/riichi_ai_policy.mjs`、`mockjs/riichi_ai_read.mjs`；基准为 `tools/ai_benchmark.mjs`，生成物 `mock/riichi.js` 已重新构建。新增 `test/ai-decision-budget.test.mjs`、`test/ai-benchmark.test.mjs`，并保留已有能力测试的公平性加强。
- `node --test test/ai-*.test.mjs`：52/52 通过；全量命令与结果见第 5 节。覆盖搜索耗牌、赤宝身份、永久振听、未来立直余牌、国士单面/十三面、零预算/分片预算、拔北符数/北宝/国士与雀头保牌、首次调用前隐藏字段陷阱。
- 基准已修正三麻/四麻每种子 6 种均衡布局、按种子聚类、分座位统计及最慢决策记录。Spec 审查唯一中风险：旧 `aiClaim` 动态调用了新 `aiClaimByPolicy`；已同步路由入口/helper，3/3 分派与统计测试通过，旧标签对照已重跑。
- 对 `502b376` 旧高级：四麻配对得失 +522±319，95% CI [−104, 1147]；三麻 −1081±1178，CI [−3390, 1227]。对中级两组区间也跨 0；均为 30 种子（4301–4330），不能证明提升或不劣。按本轮对齐保留探索性策略，但不宣称已证实增强。完整命令、样本与耗时见 [ADR 0006](adr/0006-riichi-ai-levels.md)。
- 性能：修复后旧高级对照中，新高级均值约 4 ms；慢路径定位为鸣牌选项的反复向听计算，seed 4321 单进程加 profile 仍达 676 ms；四进程并行曾达 1088 ms，未证明全局 1 秒上限。
- 原始 JSON/CSV 保留在 `M:/Temp/mj-ai-current/`（仓库外，不随补丁分发）；污染的旧对照与中间 CPU profile/调试脚本已清理。基线工作树 `M:/Temp/general/base` 已移除；复现时依 ADR 重建。未清理用户其他历史临时目录。

### 建议使用的 skill

- `diagnosing-bugs`：优先跟踪手牌可操作起表边界、冷启动快照的 `MGReLoadState` 退出，以及真实 HUD 颜色；用实际客户端状态建立失败回归，不靠固定延时补丁；
- `code-review`：需要新增独立审查时使用；精确冻结及 v2 派生消费钩子均已批准，原件保持只读。

## 7. 修改规则

### 必须遵守

- 修改 `mockjs/` 后执行 `npm run build`，把生成的 `mock/riichi.js` 一并纳入验证；
- 动作必须先校验，再修改权威状态；
- 协议改动同时检查描述、编码/解码、调用方和回归测试；
- 存档 schema 改动必须提升版本并提供兼容迁移；
- AI 不得读取对手暗牌或未来牌山；
- 新功能不得重新接入任何生产域名、远端 WSS 或日志服务；
- 测试存档只能写临时目录，不能污染 `userdata/`；
- 保持补丁最小，不做无关格式化或重写。

### 禁止直接修改

- `node_modules/`；
- `userdata/` 中的真实运行时档案；
- `archive/zh-client/Build/`、`Build_intl/`、`StreamingAssets/` 中的 Unity 二进制或压缩资源；
- 自动生成的 `mock/riichi.js`（应修改 `mockjs/` 后重新构建）；
- `package-lock.json`，除非确实通过 npm 增删或升级依赖。

## 8. 常用命令

```bash
# 完整验证；改过 mockjs/ 时按此顺序
npm run build
npm run check
npm test
git diff --check

# 运行单个测试文件
node --test test/engine-smoke.test.mjs

# 按测试名筛选
node --test --test-name-pattern="固定种子" test/engine-smoke.test.mjs

# 正式启动
npm start

# Windows 一键启动并指定模式
start-game.bat --players=4 --length=east
start-game.bat --players=4 --length=hanchan
start-game.bat --players=3 --length=east
start-game.bat --players=3 --length=hanchan

# 隔离调试档案（Git Bash）
MJ_DEBUG=1 MJ_USERDATA_DIR=.tmp-userdata npm start
```

可用 URL/环境参数和诊断接口详见架构文档第 17 节。

## 9. 故障定位顺序

| 症状 | 先检查 |
| --- | --- |
| 页面打不开或资源加载失败 | `start-game.bat`、`local/launcher.mjs`、`local/server.mjs` |
| 外网请求、WebSocket 地址异常 | `offline-patch.js`、`game.html` |
| 大厅按钮无响应或响应字段错误 | `mock/server.js`、`mock/proto.js`、`mock/userdata.js` |
| 进桌、重连或取消匹配异常 | `mock/server.js` 的 timer/token/table 状态、`local/server.mjs` 的 WS 生命周期 |
| 非法出牌、鸣牌或状态错乱 | `mockjs/engine.mjs` 的动作窗口和实体牌校验 |
| 向听、等待牌或 AI 弃牌异常 | `mockjs/shanten.mjs`、`mockjs/ai.mjs`、`mockjs/tiles.mjs` |
| 役种、符数或点数异常 | `mockjs/ai.mjs` 的计分适配、`mockjs/yaku_map.mjs`、底层 `riichi` 输入 |
| 重启后资料丢失 | `local/profile.mjs`、`local/server.mjs` 的 `saveChain` |
| 浏览器行为与 Node 测试不同 | 是否忘记执行 `npm run build` 更新 `mock/riichi.js` |

## 10. 交付前检查清单

每个后续任务结束时，应报告实际执行结果，而不是只说“理论上通过”。

- [ ] 改动只覆盖当前任务；
- [ ] 新行为有成功路径和失败路径测试；
- [ ] 非法动作后的状态不变量有断言；
- [ ] 修改 `mockjs/` 后已重新构建 bundle；
- [ ] `npm run check` 通过；
- [ ] `npm test` 全部通过；
- [ ] `git diff --check` 通过；
- [ ] 未改原始 Unity 二进制、真实存档或依赖目录；派生计时 WASM 仅按 ADR 0009 生成；
- [ ] 未新增外部网络访问；
- [ ] 更新了 `repair-backlog.md` 中对应项，但没有把部分完成写成全部完成；
- [ ] 报告中说明存档兼容性、协议影响和生成物是否变化。

## 11. 交接完成条件

下一位接手者完成以下动作后，即可认为已正确接管：

1. 阅读第 2.3 节列出的文档；
2. 确认当前测试基线；
3. 确认没有清理或覆盖未提交工作区；
4. 从 backlog 选择一个边界清晰的事项；
5. 对涉及产品、协议或架构的关键方案先完成需求对齐；
6. 为该事项写出可验证的完成标准，再开始编码。

**下一步（单一行动）**：获授权发布后，在实际托管地址做一次 AI 对局冒烟；以新脚本生效、禁用存储仍能带警告进桌、正常存储时刷新仍可恢复手牌与计时余量为验收标准。
