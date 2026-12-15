# ADR 0007：网页版与 Node 版共用后端，存档按宿主分开

## 决策

同一套 `mock/` + `mockjs/` 后端支持两种宿主，由 `host-mode.js` 决定：

- **浏览器宿主**（默认，静态托管如 Cloudflare Pages / GitHub Pages）：`web-host.js` 在页面内加载后端，`FakeWebSocket` 派发协议，档案存在该站点的 `localStorage['mahjong-dream/profile']`，牌谱（每场 30–80 KB）存 IndexedDB `mahjong-dream/paipu`。存储拒绝访问或无法写入时，仅在本页内存中继续，页面持续提示进度不会保存；不会重试覆盖原档，仍可导出本页档案。
- **Node 宿主**（`start-game.bat` / `npm start`）：`local/server.mjs` 运行后端并为 `/host-mode.js` 动态返回 `node`（不改磁盘文件）；档案仍按 ADR 0001 存在 `userdata/profile.json`，牌谱为 `userdata/paipu/<id>.json`。

档案规则、一次性经济补给、结算记账和存档修改器操作都放在共享的 `mockjs/profile_host.mjs`，两种宿主只负责“怎么持久化”。网页默认入口为国际版英文（中文客户端已归档到 `archive/zh-client/`）。

存档修改器（`modifier.js`）面向单人离线游玩：可直接改昵称、段位、钱包，重置战绩，导入/导出、新建账号。导出 JSON 是两种宿主之间迁移存档的方式。

## 理由

- 游戏已关服且只做单机，网页版免安装即可游玩；Node 版保留给离线包、日后打包其他平台和 Release。
- 共享宿主逻辑避免两边的补给、记账和修改器行为分叉。
- `localStorage` 足够容纳约 20 KB 的档案，同步读取使后端能在 Unity 启动前就绪。github.io 下同一用户的项目页共享来源，所以键名带项目名。

## 代价与边界

- 网页存档跟随浏览器与站点：清除站点数据、无痕窗口、换浏览器或设备都会得到另一份档案；README 提示定期导出。ADR 0001 关于“浏览器存储易丢档”的顾虑对网页版依然成立，靠导出缓解。同站点请只开一个游戏标签页；检测到共享存档已变化时，旧标签页拒绝继续写入，刷新后才能接着保存。
- 修改器不做防作弊；写操作只在没有进行中对局时允许，避免改动与牌局结算交错。
- 静态托管没配置 `Content-Encoding` 时，`.unityweb` 由 Unity loader 解压；Cloudflare Pages 通过 `_headers` 配置 Brotli，Node 服务也为派生计时 WASM 附带 `Content-Encoding: br`（ADR 0009）。
- 网页版刷新会重建页面内后端；进行中的对局靠档案里的对局记录重演恢复（ADR 0008），两种宿主行为一致。

### 2026-12：失败顺序

被其他页面阻塞的牌谱库降级为内存，不阻止页面启动；可选的 Unity 偏好库也不得拦住启动。其他标签修改档案时旧页停写并显示常驻提示。显式导入必须先验证全部牌谱的标识、摘要和回放信封，省略该字段保留原记录，显式空列表清空。先保存档案再触发牌谱替换，先确认新谱写入再删除应退役的旧谱；正常关服排空写入链。各文件或两个浏览器存储之间没有跨介质原子事务保证，强退前请导出备份。

## 2026-12-15 实现补记

静态版与 Node 共享动作解码、牌桌代次和重放门禁；Node 时钟侧带按连接失效，避免后台用旧时钟启动新决策。[证据与回归](../audits/gameplay-reliability-2026-12.md)。

边界后续（2026-12）：[ADR 0012](0012-session-effects-boundaries.md) 增加 Table/Recovery 与 Session 分工，未修改本决策的两种宿主加载、真实保存与回执语义。
