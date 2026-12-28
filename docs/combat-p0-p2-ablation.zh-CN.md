# 战斗引擎 P0 / P1 / P2 消融实验施工单

执行人 Helium。交付目标是给出逐项保留、回退或待复验建议，并回答固定 6 分钟下能多完成多少相同的训练工作。只做实验和回执，不合并、不发布、不改默认算法。先确认 V4 的计时负载和其他重型任务已结束，禁止停止用户进程。准备脚本可提前做，编译、预热及计时请独占机器。

## 1. 固定版本和隔离方式

在 shykai-wasm-sim 根目录新增 bench/combat-ablation/ 和 docs/combat-p0-p2-ablation-report.zh-CN.md。所有副本、二进制、日志放 .bench/combat-ablation/<run-id>/。使用 git archive 从下表提交导出到新的空目录，禁止在现有工作树 checkout、reset、清理或覆盖 target、dist、.wasm-build。先用 git rev-parse 和 git merge-base --is-ancestor 校验并记录完整 SHA。缺少提交立即报告，不能用当前 HEAD 替换。

| 组 | 固定提交 | 测什么 |
|---|---|---|
| R0 | f453698 | 优化前真实基线 |
| R1 | 2342e34 | P0，Lite 统计裁剪和整类消耗品冷却跳过 |
| R2 | 100947a | P0 + P1，增加目标延迟查询、自身资源条件缓存、地图模板 |
| R3 | 9d4e3c5 | P0 + P1 + P2 源码，增加事件删除位置提示和前端改动 |

aabfe40 是 P2 构建产物提交，核对其相对 R3 仅变更 dist，不作为独立引擎。R0 是这批改动之前的提交，不代表任意日期的线上版本。对 R1/R0、R2/R1、R3/R2、R3/R0 分别给出结果。

### 六项单独消融

在 R3 导出副本上逐项回退，每个副本只撤一个机制，保持其余五项。以下 OFF 组均与 R3 配对。Q− 直接复用 R2 的 Native 二进制，先核对该区间引擎差异只有队列改动。因此共 9 个不同 Native 构建。使用带源哈希和唯一匹配断言的生成脚本，输出逐组 diff。禁止在热循环里增加运行时开关。尽量完整移除专用字段和初始化成本，若只绕过调用须标为行为消融。

| 组 | 回退内容 | 不可连带改变 |
|---|---|---|
| L− | native/combat-native/src/model.rs 取消 job.lite 下的 enable_search_lite 调用，使四类资源统计照常累计 | 保留 Lite 序列化器和响应协议，不能用 Full 代替 |
| K− | runtime_unit.rs、encounter.rs 去掉 cooling、整类截止判断、写回和失效，恢复逐槽 ready_at | 保留原来单物品 ready_cache，保留 G 的就绪后判断 |
| T− | encounter.rs 的 should_trigger_ready 恢复循环前 first_target，移除按 Target 延迟求值 | 保留目标缺失、升级 Buff 和错误顺序 |
| G− | actions.rs、encounter.rs 去掉 resource_gate、rejected_value 和基于精确数值的失败复用 | 保留 K 及 T，冷却先于触发条件判断 |
| Z− | data.rs、zone.rs 还原至 R1 的地图初始化，移除 last_zone 与共享生成表 | 保留其他 P1 逻辑和原怪物模板缓存 |
| Q− | R2 的 queue.rs 和 CombatEvent 实现，原按 ID 删除 | 不改同时间排序、攻击计数、随机流 |

R3 相对 OFF 的收益只代表其他五项开启时的边际贡献，不能相加。若 K、G 方向异常且需要解释，额外派生 KG− 做两者同时关闭的诊断，仅与 K−、G−、R3 在同一新配对块内比较。该诊断不影响主判定。

## 2. 构建与防止跑错程序

1. 统一 rust-toolchain.toml、Cargo.lock、Native Cargo.lock、Release 配置、目标架构和环境变量。各组在独立目录执行下列命令。设置各自 CARGO_TARGET_DIR，限制编译并发，不对任一组单独开启 target-cpu=native。记录 rustc -Vv、Node、OS、CPU、逻辑核数、电源模式、二进制 SHA256 与实际启动路径。

~~~powershell
cargo build --release --locked --offline --manifest-path native/combat-native/Cargo.toml
cargo test --locked --offline --manifest-path rust/Cargo.toml
~~~

四个原始提交跑完整单测。派生版若测试引用已移除的私有字段，只调整实验副本相应白盒断言并列出差异，行为等价测试不得跳过。所有正式计时用无探针 Release。

2. 沿用 scripts/native-bridge.cjs 和 bench/v4-jade-r3/run-r3.mjs 的 open、evaluateBatch、closeSession、stop 模式。NativeBridge.binaryPath() 优先 target-v2，必须在实验适配器逐实例指定绝对 exe 路径，启动前验证实际 SHA。各组共用一套只读 live/test 数据和 manifest，记录指纹。每个进程确认实际线程数。不可通过 9000 服务、不能用线上私有队伍。
3. 预先锁定 manifest.json，包括版本、补丁、工具链、任务表、顺序、重复数、误差规则、时间上限和脚本哈希。只允许在校准阶段依据耗时统一调整批量，不能按成绩更换种子或删场景。与 V4 实验及其验证面板隔离，不把本轮候选成绩反馈给搜索。

## 3. 固定负载

从原工作区只读复用 bench/v4-jade/fixture.mjs 的 buildSyntheticScenario 和 bench/v4-jade-r2/register-json.mjs。它们可能未跟踪，连同依赖、tests/fixtures/combat/synthetic-party.json 一起记录哈希。固定正式服、五人、T0，完整地图前缀 /actions/combat/。检查所有 extra.testServer=false。

| ID | 场景 | 每任务模拟时长 | 模式 | 主要用途 |
|---|---|---:|---|---|
| S1 | dragon_planet 15D | 15h | Lite | 唯一主负载，近似 JADE 训练 |
| S2 | infernal_abyss 9D | 15h | Lite | 高遭遇频率及跨地图 |
| S3 | pirate_cove 15D | 15h | Lite | 地牢、死亡、波次和清队列 |
| S4 | dragon_planet 15D | 90h | Lite | 长时复选验证开销 |
| S5 | dragon_planet 15D | 24h | Full | 普通模拟及 L− 负对照 |
| S6 | dragon_planet 15D | 0.05h | Lite | 初始化放大，另做连续同图与交替地图两种序列 |

S6 交替使用 dragon_planet 和 infernal_abyss 两个已开 session，单线程逐任务 A/B/A/B，分别与相同任务集合的 A/A…B/B…对照，记录每批 RPC 次数一致。命中率以实际计数为准。S6 单列，不能外推 15h 收益。9D、15D 均注入 15 个触发条件，主要差别为可调维数，禁止将其解读为不同规模战斗。

- 各场景离线冻结 V0 及 11 个合法扰动向量。使用 fixture.specs 的实际离散网格，固定 PRNG 和索引，包含边界及中间值，校验去重。每个向量分别配 3 个战斗种子，形成 36 任务基础批。按场景、重复、批次生成新 seed，例如 410000000 + 场景序号×1000000 + 重复号×10000 + 批号×100 + 槽位，检查 uint32 和唯一性。跨组同一任务逐字相同。S6 可拆单任务 RPC。关闭外层结果缓存，不跳相同向量的不同种子。
- 首先核查真实食物、饮料和默认触发器。若原队未覆盖 G，增设 S7，以合法消耗品分别配置单条件 self/current_hp、current_mp、missing_hp、missing_mp，并混入一项多条件对照，保留原 S1。用诊断计数确认有冷却跳过、资源失败命中、真实消费和目标查询。未命中写“未覆盖”，不能把零命中当成机制无效。

## 4. 正确性先行

- 所有 Native 版本按同一任务清单与 R0 比较。至少三张地图 × 3 个向量 × 3 个种子 × Lite/Full 共 54 例，另加 S4 长局、S6 切图、S7、同地图换难度、同一服务连续开关 session、1/12 线程乱序返回。每次计时也校验全部任务。按 candidateId、seed 对齐，检查条数、状态、实际时长和时限。禁止只比较平均 EPH。
- Lite 逐字段与 R0 Lite 比，Full 与 R0 Full 比。保留所有数组顺序、死亡、团灭、耗蓝、经验、伤害、掉落及战斗统计。只允许规范化对象键顺序、进程元数据和已确认的 wipeEvents[].timestamp 墙钟字段。不得忽略模拟时间或以浮点容差掩盖变化。Lite 另对照同版 Full 的共同指标，若 R0 已存在差异，保留证据并与新增差异分开。
- 独立诊断构建记录事件数、RNG 调用数和事件序列滚动摘要（稳定事件类型、时间位模式、源、目标、ID），比较 R0 与 R3，必要时定位到 OFF。不能修改抽样或增调 RNG。原接口不暴露的字段只加在导出副本中。队列测试覆盖同时间、根节点删除、连续移位、重复 ID 的 ProbeEvent 和 pending_attack 计数。额外验证冷却边界相等、急速变化、同一时间血蓝变化、无目标、地图 tier 与进度重置。
- 任意结果漂移、崩溃、泄漏、错误二进制、缺失或重复任务立即隔离该组，输出最小复现、首个不一致字段和实际值。R0 或 R3 失败则暂停主比较。禁止用失败后成功的结果覆盖原记录。

## 5. Native 计时

### 两级矩阵

| 层次 | 版本 | 场景与线程 | 完整版重复 | 精简版重复 |
|---|---|---|---:|---:|
| 主比较 | R0、R1、R2、R3 | S1 × 12 线程 | 12 | 6 |
| 逐项撤除 | R3、L−、K−、T−、G−、Z−、Q− | S1 × 12 线程 | 10 | 4 |
| 跨场景 | R0、R3 | S2、S3、S4、S5 × 12 线程 | 6 | 3 |
| 扩展性 | R0、R3 | S1 × 1、6 线程 | 5 | 3 |
| 机制诊断 | R3、Z− | S6 × 1 线程 | 6 | 3 |
| 机制诊断 | R3、K−、G−、T−、Q− | S7、S3 × 12 线程 | 5 | 2 |

S7 如已被 S1 完整覆盖，可在预注册时省掉。每层使用本层同块 R3，不能跨层借用计时。1、6、12 线程扩展性保持任务数固定。补测一个 37 任务尾波，不混入主表。

### 执行方式

1. 先跑 R0 校准，主比较每个测量单元目标 2～5 秒，36 任务不足时整批倍增，长局超过目标就保留 36 个。冻结各场景批数。每个版本每种线程配置独立进程，只有当前组执行任务。启动、open、首批冷启动独立记录。热测前至少一次完整预热并确认工作线程已加载数据。内存不足则各组一致地重启预热。
2. 一轮为一个配对块。同一块内所有组按同序任务执行。四组用 R0 R1 R3 R2 起始，循环轮换标签，每四轮再反转。其他层用固定随机初排后循环移位、隔轮反向，两组用 AB/BA。排程预写入 manifest。禁止同时跑两组。原始计时保留异常点，若外部负载突发，标记整块并同时报告含与不含该块的结果。
3. 用 performance.now() 从提交 evaluateBatch 前到全部结果返回并正常解析，包含 RPC、序列化和收集，不含测试脚本日志落盘、哈希、断言和外评。另记服务启动、open、首批、close、峰值工作集、CPU 时间和回收情况。吞吐量为总实际模拟小时除以真实秒，附 tasks/s。固定任务量，不能用不同优化器跑出的候选数量作底层测速。
4. 单独进行低扰动诊断，统计初始化、advance、summary/提取耗时，K 跳过率、G 合格数与命中率、first_target 次数、地图模板命中、队列长度与删除提示命中/回退比例、四类被省略统计量。只用诊断版解释机制，不能拿探针版耗时计算提速。
5. 完整版最后用 R0/R3 各两个 360s 固定任务流，顺序 ABBA。12 线程，S1，预热后从相同起点重放足量冻结任务，只统计截止前完成的完整批及模拟小时，尾批单列。禁止启用真实 JADE 自适应决策。精简版只按吞吐推算，并醒目标记估计值。更多模拟量不等于更高 EPH。

## 6. 前端与 WASM 单独测

使用相同版本 Node、webpack、Edge 和依赖，固定同一份 R3 WASM、数据与 manifest，隔离 JS 差异。另用各版本自己的 WASM 做正确性与纯引擎对照。保持原项目 Blob Worker 用法。只在本地随机端口提供测试文件。

- F0 为 R2 前端，F1 为 F0 加 scripts/trigger-defaults-loader.cjs 及 webpack 中对应 issuer 规则，F2 为 R3 前端去掉该规则，F3 为 R3 完整前端。F2 含 Worker 懒加载、生命周期和固定入口复用，不能只归因为懒加载。逐组独立输出 dist，生产模式，同一 WASM 组禁止重新编译不同引擎。核对全部物品与技能默认触发器、缺省值及自定义覆盖。
- 统计 JS 文件总字节、gzip、冷启动实际传输、首次点击到结果、第二次模拟、取消重启、全地图完成耗时、主线程长任务和存活 Worker 数。冷启动每次全新浏览器上下文，热启动同页重跑。完整 7 轮，精简 3 轮，轮换顺序。记录页面空闲、首次单人、停止、重复 20 次取消后的 Worker 数量。切勿把总包缩小直接等同于首屏提速。
- 在 R3 副本跑 scripts/test-frontend-browser.cjs、scripts/test-labyrinth-browser.cjs --simulator-only、node --test tests/simulationWorkerPool.test.mjs tests/bridgeAndWorkers.test.mjs tests/testServerRouting.test.cjs。旧版入口为哈希路径，测试适配器要区分旧版预建 Worker 与新版按需创建。覆盖 root、子路径、WASM 失败回退、迷宫 Blob、批量排序和取消重启。未提供外部计算器时注明只验证模拟器侧。
- 纯 WASM 对照使用同一个测试驱动加载 R0、R3 各自编译的 WASM，统一 S1/S3 和种子，固定 advance(10000)，分开记录初始化、循环、finish，确认 Full 输出一致。禁止用 Native 与 WASM 直接互相替代基线。若前端单组无法拆分，保留 F0/F3 总对照并明确缺口。

## 7. 统计及处置标准

同一块内旧版时间 t0、新版时间 t1。耗时下降 = 1−t1/t0，吞吐提升 = t0/t1−1。OFF 比较取 OFF 为旧、R3 为新。主指标为 S1、12 线程 R3 相对 R0 的吞吐提升。每块算 log(t0/t1)，汇总均值后取 exp 再减 1；95% 区间在 log 比值上用配对 t 区间后反变换。报告原始秒数、配对中位数、胜平负、最差块、区间和有效 n。每个完整块为一次重复，不能将 36 个任务视作 36 次独立实验。不同地图、线程、模式分表。其他比较为探索性，尤其不能事后挑出最快组直接晋级。

以下是本轮建议工程门槛，开跑前冻结。

- 正确性必须全过。完整版主吞吐提升至少 3% 且区间下界高于 0，才建议整套进入合并评估。任一 S2～S5 或 WASM 常用场景中位耗时恶化超过 3%，或同负载峰值工作集增长超过 10%，单列阻断并复验。
- 单项增益至少 1% 且区间下界高于 0，列为保留候选。显著退化或存在结果差异，列为回退候选。其余标证据不足，结合命中率、复杂度与维护成本判断。Z 在短任务有收益时只允许声称短任务受益。前端以首屏、首次模拟、传输量与资源释放独立判断。精简版不作为最终合并依据。
- 如拟移除某项，必须重新构建实际组合，在全新种子和新计时块上复验后再建议合并。禁止直接加减各项百分比预测净收益。本轮只提交建议，不实际合并。

## 8. 预算、接口与回执

建议完整档 180 分钟，精简档 90 分钟。均为上限，不必跑满。默认完整档。计入构建、正确性、失败重试和回收。先校准估时再锁定档位，保留 10 分钟收尾。若时间不足，优先正确性、主比较、逐项撤除和跨场景，保留缺项，不跨块拼接，不在看到成绩后更换档位。恢复使用原绝对截止。以下是 Helium 需实现的接口，当前尚不存在。

~~~powershell
node --import ./bench/v4-jade-r2/register-json.mjs bench/combat-ablation/run.mjs prepare --run-id p012-01 --profile full --cap-minutes 180
node --import ./bench/v4-jade-r2/register-json.mjs bench/combat-ablation/run.mjs verify --run-id p012-01
node --import ./bench/v4-jade-r2/register-json.mjs bench/combat-ablation/run.mjs measure --run-id p012-01
node --import ./bench/v4-jade-r2/register-json.mjs bench/combat-ablation/run.mjs summarize --run-id p012-01
~~~

prepare 生成副本、构建并校准，verify 通过后才允许 measure。summarize 只读复算。保存 manifest.json、versions.json、patches/、workloads.jsonl、correctness.jsonl、blocks.jsonl、diagnostics.json、browser.json、summary.json、checksums.json 及失败样本。回执写到 docs/combat-p0-p2-ablation-report.zh-CN.md，附实际命令、总耗时、缺口、逐项决策表与原始记录路径。结尾明确回答整套提速多少、哪项拖后腿、六分钟增量、普通模拟是否退化、推荐保留哪组。完成后停下，正式 code-review 前先通知用户。
