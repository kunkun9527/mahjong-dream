# mock/

## Responsibility
原客户端兼容层：以 IIFE 形式挂到 `globalThis.__mj`，既能在浏览器直接加载，也被 `local/server.mjs` 在 Node 中 import。负责外层 wrapper 协议、大厅数据、消息处理器、匹配和对局桥接。

## Key files
- `server.js` — 核心。`Session`、`HANDLERS[msgId]`、`dispatch`、`FakeWebSocket`；匹配 20403（立直、一局战；其他玩法回离线提示）、对局通道 20018、重连 20162、离桌 20102、商店 100500/100502、用户数据查询 100141、牌谱 20801/20901/20803/20805（`savePaipu` 在整场结束时生成）。
- `userdata.js` — 大厅用户数据（DT 模块：6 背包道具、30 商店、41/42 段位与档案等）的可变模型；增量通过 wrapper f24 `DataChangeNotify` 回推。
- `proto.js` — 无 schema 的 protobuf wire 编解码（`P.W()` 写、`dict` 读）。
- `data.js` — 抓包得到的初始大厅数据与消息名表（生成数据，不要手改）。
- `riichi.js` — 由 `mockjs/` 经 esbuild 生成的 bundle，**禁止手改**，改 `mockjs/` 后 `npm run build`。

## Flow
`FakeWebSocket.send` → 解 wrapper → `HANDLERS[msgId]` → 返回 `[msgId, payload, type, change]` 列表作为应答（回显 f11 seq）；对局事件经 `sess.push` 异步下推（不带 f11，发送时才分配 f27 序号）。对局走 `__mj.riichi`（`RiichiSession`）。

## Integration
- Depends on: `mock/riichi.js` 导出的 `__mj.riichi/shop/oneRound`
- Used by: `local/server.mjs`、`game.html`（纯浏览器模式）、`test/*.test.mjs`

## Gotchas
- 保持 ES5 风格 IIFE（`var`、`function`），不要改成 ESM。
- 保存类请求必须带 f24 增量，客户端才认为成功；100141 要按模块版本收敛，否则客户端会无限重查。
- 未实现的请求返回明确失败，不要伪装成空成功。外围在线功能列在 `server.js` 的 `OFFLINE_UNAVAILABLE_IDS`：返回 `f1=10` 并推送 20106 原生飘字；新增本地实现前先把对应 msgId 从表中移除。
- `userdata.js` 的 `normalizeOfflineContent()` 每次装载档案都会补齐头像、固定雀士满好感，不要把它并入只执行一次的经济补给。
- `encTableInfo` 字段号以 `common_define` 为准：5 subType、6 roomType、8 roomID。
- 对局通知帧会缓存用于 20162 重放；已开牌后重放跳过 NtfToPrepare。

- 2026-12：外层 f2/f3/f11 先验形状，20018 的即时回复列表不含异步推送；20162 的恢复回调绑定 socket 和牌桌代次。重放只遍历捕获的数组，过期批次允许确认已消费前缀但不能解冻，最终 ACK 由服务端复核。

- 牌谱 RPC：20801 列表、20803/20805 收藏变更（提供双编号时须一致）、20901 回放（校验真实座位）。仅发布可完整编码的整场牌谱；见 `test/paipu-rpc-identity.test.mjs`、`test/paipu-recording.test.mjs`。

## 恢复与动作验收

`server.js` 的 20018 先核对内层路由再交给会话。冷入桌等 20408 送达；同页局面失败重试受 `_retryWithoutSnapshot` 约束。证据见 `../test/gameplay-protocol.property.test.mjs` 与[实机对照](../docs/audits/gameplay-reliability-2026-12.md)。

server.js 内层/外层帧解析为私有纯函数；先解析再分发。日志、RPC 回复、连接/牌桌/恢复门禁仍由调用者管理。

本轮 Table、Recovery 为同一 IIFE 内的所有者；RPC 处理器只解码、委托和构造已有响应。仍由实际投递取 f27，原生 ready 不是 transport 的连接成功。

只有当前连接实际投递当前桌 20408、收到合法 ReqPrepare 且已识别页面，才足以绑定已入桌原页面。这不意味着 HUD 已可操作。20102 正常收尾与 20025 主动离桌保留，不用吞掉客户端发出的收尾来掩盖恢复选路错误。
