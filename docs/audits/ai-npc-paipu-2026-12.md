# 立直 AI、NPC 与牌谱审查 · 2026-12

基线 `51f1ae5150c1b2759ce6003d8ea162acadccfd04`，分支 `ai-npc-paipu-2026-12`。以下方案在验收模拟之前登记。基准不调用网络、不改牌山或规则；不把通过合法性用例等同于强度提升。

## 1. 预先确定的统计口径

- 调整与自测对局只用 1–9999，**不根据验收对局再选参数**。本次自测先导样本 4200–4205（各 6 种子 × 6 布局；此时已做向听和赤牌修正，尚未冻结其他策略）。训练和验收都沿用东风、0 号座位起庄；标签均匀轮流占每个座位。半庄另作回放覆盖，不把东风结果外推为半庄收益。
- 每组每个种子是一个独立抽样单位。四麻两对两，三麻两对一和一对二，分别穷举平衡的 6 个不重复布局，双方每个种子在每个座位各出现 3 次。每个种子先对每侧座位的终局得失求均值再相减；报告种子间平均差 ±1.96 × SE，不含顺位马。仅双侧 95% 区间完全大于零才称 **该项** 提升；不跨零的负差是退化。跨零不等于非劣。区间是逐对正态近似，不作 16 组同时显著或真人对战推断。
- 三、四麻分别运行下表全部 8 组，共 868 个组内种子、5,208 场。相同数字种子在三、四麻之间复用，禁止把两种规则当同分布扩样。终局缺失或没有发出结算时整个基准报错而非用残局代替。新版对旧版的对局共用同一套权威规则，旧座位单独分派 51f1ae5 的 aiTurn、aiClaim 与 aiClaimByPolicy；对照不是两个各自独立的整场模拟。旧版决策耗时另在独立基线工作树测。
- 功效：双侧 α=.05，80% 功效，一阶近似 n≈(2.80×配对标准差/希望辨别的点差)²。先导中/低三、四麻 SE=3290/1769，高/中=1907/3457，折合配对标准差约 8059/4333、4671/8468。n=64 的最小可辨差约 2821/1517、1635/2964 点；ADR 0006 历史高/中 SE=1331/1293（30 种子）对应约 2552/2479 点。样本针对约一局中等打点的明显差距，不足以稳定识别数百点的小改进。若标准差为 7300 点，要识别 1000 点需约 418 种子/组。旧高级与新版常走相同路径，旧版对旧版历史方差不可作为本轮保证。
- `npc:档位` 仅为基准标签。风格由绝对种子、互补布局对和座位决定，19 人轮换，避免同桌重复角色。固定座位，在同一初始牌山互补布局 `rot` 与 `5-rot` 对照。干预是整桌标签互换，并非其余三人永远不变的因果试验。各档同档风格对中性用 38 种子即两整轮，每人三/四麻 18/24 对座位场。报告每人每档的风格与中性比率、平均每和纯打点、配对得失、按种子聚类 SE。风格损失护栏预定为每座每场三麻 1500、四麻 1000 点，检验单侧 95% 损失上界 `-Δ+1.645 SE`。一项未通过即不宣称所有人有保证。样本只足以暴露大偏移、观察行为；局部偏好限幅不是对终局点数的硬性保证。
- 立直、副露、和牌、放铳率按座位·小局计（拔北、暗杠不算副露；多响每个赢家各计一次和，出铳方仅计一次）。和牌打点用 `yiFanChangeDian`，不含本场、立直棒和罚符；零和牌不估打点。行为统计描述实际出现频率，不把噪声解读为人物性格验证。验收之外另以相同决策输入验证偏好机制。
- 性能：相同机器无并发模拟，每项新进程；以基线/候选、候选/基线、基线/候选交替，测高级每次 aiTurn/aiClaim 的均值、p99、最大毫秒，三轮按指标取中位数。p99 为 1% 对数桶上界，最大值是实测值；同时看所有单进程原始最大值。计时包括原 ADR 0006 的慢例 seed 4321。并行强度对局不作 p99 验收。

|组|A|B|起止种子（含）|场数/规则|
|---|---|---|---|---:|
|0|intermediate|basic|10001–10064|384|
|1|advanced|intermediate|11001–11064|384|
|2|advanced|old:advanced|12001–12064|384|
|3|npc:intermediate|npc:basic|13001–13064|384|
|4|npc:advanced|npc:intermediate|14001–14064|384|
|5|npc:basic|basic|15001–15038|228|
|6|npc:intermediate|intermediate|16001–16038|228|
|7|npc:advanced|advanced|17001–17038|228|

### 复现命令

用仓库根目录作为工作目录，预留空的兄弟目录。运行环境 Linux、Node 24.24.0，先在两个工作树中独立安装锁文件依赖。以下给出串行等价命令；强度实跑按组分段并行，原始分段按工具的 `--merge=分段1.json,分段2.json` 合并，不能重复布局。JSON 含原始逐场结果和聚类统计，CSV 每行一个座位场；实测原始文件不打入游戏。并行度不同会改变时间读数，不应影响动作序列。

```bash
set -eu
git worktree add --detach ../r2-base 51f1ae5150c1b2759ce6003d8ea162acadccfd04
(cd ../r2-base && npm ci)
npm ci
for p in 3 4; do
  while read -r group a b n start; do
    node tools/ai_benchmark.mjs "$a" "$b" "$n" "$p" east "$start" --baseline=../r2-base --out=../r2-blind/summary --tag="g$group"
  done <<'GROUPS'
0 intermediate basic 64 10001
1 advanced intermediate 64 11001
2 advanced old:advanced 64 12001
3 npc:intermediate npc:basic 64 13001
4 npc:advanced npc:intermediate 64 14001
5 npc:basic basic 38 15001
6 npc:intermediate intermediate 38 16001
7 npc:advanced advanced 38 17001
GROUPS
done
for round in 0 1 2; do
  order="base freeze"; if [ "$round" = 1 ]; then order="freeze base"; fi
  for p in 3 4; do
    for label in $order; do
      dir=.; if [ "$label" = base ]; then dir=../r2-base; fi
      (cd "$dir" && node tools/ai_benchmark.mjs advanced intermediate 2 "$p" east 4321 --out=../r2-iso --tag="$label$round")
    done
  done
done
```

### 1.1 首轮后另立的诊断，不回填首轮

预登记第 7 组四麻风格对中性得失区间为负；这不是新风格对旧风格的直接比较。为检查是否有证据表明本版相对原有角色退步，**不改任何策略、风格参数或首轮结论**，另定独立配对：相同角色号、同档、同座，旧侧使用 51f1ae5 的决策及名册，新侧用本版两者，统计二者合并效果而非仅名册的边际效果。三四麻分别低 18001–18038、中 19001–19038、高 20001–20038；两轮 19 人，38 个种子，各 228 场。采用相同种子聚类置信区间，估计能识别约 0.45 个配对标准差的效应，不能证明小损失不存在。不得把此追加诊断当作扩大首轮样本。复现：

```bash
for p in 3 4; do
  start=18001
  for label in basic intermediate advanced; do
    node tools/ai_benchmark.mjs "npc:$label" "old:npc:$label" 38 "$p" east "$start" --baseline=../r2-base --out=../r2-addon --tag="$label"
    start=$((start+1000))
  done
done
```
