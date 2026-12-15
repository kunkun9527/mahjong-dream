# mockjs/

## Responsibility
可维护的 ESM 后端源码：立直麻将权威引擎与 AI、商店、一局战和 protobuf 编解码。经 `build_browser.mjs` 打包成 `mock/riichi.js`。

## Key files
- `browser_entry.mjs` — bundle 入口；定义 `RiichiSession`（计时、AI 调度、消息桥接），把各模块导出到 `globalThis.__mj`。
- `riichi_ai_policy.mjs` — 立直三档 AI 共用期望值弃牌/鸣牌、押引与立直/默听框架；低级裁减待牌质量与顺位，中级保留但不搜索，高级加公开读牌和固定预算摸牌搜索（ADR 0006）。`engine.mjs` 的 `aiTurn/aiClaim` 按 `aiLevels` 控制能力，合法性与关键北保护三档共用。
- `riichi_ai_read.mjs` — 高级 AI 读牌模型：只用公开信息（牌河顺序/摸切/立直/副露/宝牌/余牌）估计各家听牌概率、逐张放铳率与威胁打点；公开牌河日志由 `engine.mjs` 的 `discardLog` 提供。
- `riichi_reload.mjs` — 重连快照：把本手已下发通知帧折叠为客户端可见局面，构造 `Offline2OnlineGameScene`（20163 `f100`）；不安全切点返回 `null` 退回整手重放。
- `engine.mjs` — 立直 `GameEngine`：牌山、动作窗口、鸣牌/立直/杠/拔北、和了与流局、计分、局序（东风/半庄/一局）。牌局唯一真相。记录真人决策（`matchRecord()`），可按记录重演恢复（`replayLog`），同一决策可恢复已用时间（`replayClock`），断线冻结真人计时（`setHumanPresent`）。每局生成牌山代码与盐，开局下发 SHA-256、局结束公开（`buildWallRecord`，见架构 10.0.2）。
- `ai.mjs`、`shanten.mjs` — AI 决策与向听；`yaku_map.mjs` 役种映射（计分依赖 `riichi` 包）。
- `tiles.mjs` — 实体牌 ID ↔ 牌种转换，红宝依赖它。
- `pb.mjs` + `riichi_desc.mjs` + `proto_enum.mjs` — 立直协议（protobufjs）。
- `shop.mjs` — 杂货铺/雀币/招募/荣耀积分四类商店的购买、限购与刷新（DT 30）。
- `one_round.mjs` — 一局战报名费与番数奖励。
- `profile.mjs`、`economy.mjs`、`profile_host.mjs` — 档案规则、一次性经济补给、共享档案宿主（装载/会话回调/结算记账/存档修改器操作）。网页版经 bundle 的 `__mj.host` 使用，Node 版直接 import（ADR 0007）。
- `paipu.mjs` — 牌谱 store：同步内存列表（翻页/分类/收藏/保留 100 场未收藏），`save/remove` 回调交宿主持久化，导出导入用 base64（架构 12.6）。
- `npc_roster.mjs` — 19 位 NPC（固定角色/皮肤/头像、风格五轴与情景特性）与按种子抽人 `pickNpcs`（NPC 一律满好感 6，客户端据此解锁和牌役名语音，ADR 0011）；风格由 `riichi_ai_policy.mjs` 的 `resolveStyle` 应用，真人席保持中性（ADR 0008）。
- `process_shim.mjs` — 构建时注入的 `process` 替身；缺它时 bundle 在浏览器里报 `process is not defined`。
- 生成数据：`economy_catalog.mjs`、`riichi_desc.mjs`，由 `tools/` 脚本生成，不要手改。

## Flow
服务端收到 20018 → `RiichiSession.handleClient` → 引擎按当前动作窗口校验实体牌 → 提交状态 → 生成通知帧 → `sess.push`。终局回调 `onFinalResult` 交给服务端结算段位/雀币/奖励。

## Integration
- Used by: `mock/server.js` 与 `web-host.js`（经 bundle）、`local/*.mjs`（直接 import）、`test/`
- Depends on: `protobufjs`、`riichi`、`@noble/hashes`

## Gotchas
- 所有动作先校验再改状态；非法动作后状态不变。
- AI 不得读取对手暗牌、未来牌山。
- 规则争议：以 ADR 0002（雀魂段位战）为准。
- 改完必须 `npm run build`，并把 `mock/riichi.js` 一起提交。

- 2026-12：三麻与四麻分开算罚符和本场；等待符排除固定副露；立直估值仅用可见实体排除赤牌。档案导入先验完整牌谱、落盘档案后再替换；`paipu.mjs` 的清理任务只有写入成功才删除旧谱。

- 2026-12 AI/回放：低级进听前只估有效牌种密度，高级按未见实体区分赤牌，读牌叠加公开拔北和北宝。风格和档位分离（ADR 0006/0008）。导入等待牌谱存储确认；坏摘要逐条隔离，同分享 ID 最新项保留链接，旧项分配备用链接，原文件不因载入被删除。

## 操作与历史回归

`browser_entry.mjs` 区分历史与活动设置，坏动作、非二元开关不得生效；`engine.mjs` 在停桌后阻断决策续体，区分已收鸣牌与真正无窗口；`riichi_reload.mjs` 回放快照必须逐张核对本人实体。见 `../test/gameplay-{automation,engine,rules,wall,ai,protocol}.property.test.mjs` 及[映射表](../docs/audits/gameplay-reliability-2026-12.md)。

storage-codec.mjs 是共享的字节与 Base64 转换，paipu.mjs 不再为此依赖 profile_host.mjs；档案宿主的原编码出口保留。关停的 RiichiSession 不可被晚到请求复活。

decision-window.mjs 管真人期望、缓存、确认、等待与单调时钟；riichi_action_rules.mjs 纯动作规则；session-records.mjs 管检查点和全明牌采集。GameEngine 仍写牌/分数及编排有序效果。

合法 Prepare 明确向恢复层报告已受理，不代表可起表；同窗已受理并缓存的人类动作不会因迟到的 ready 再计时。退桌释放等待时，旧 Prepare、吃碰动画和拔北的异步续体不得再改手牌、消费补牌或开新窗。
