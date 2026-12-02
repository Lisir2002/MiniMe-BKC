// ============================================================================
// MiniMe-BKC 二开增量 prefs（追加到 modules/libpref/init/all.js 末尾即可）
// 默认全部 false：零开销待命，由控制面按需开启。
// ============================================================================

// ---- BKC 智能采集（bkc-collector）----------------------------------------
// content 进程虚拟列表 actor 门控。默认关闭以落实「零开销待命」红线。
pref("bkc.collector.dom.enabled", false);
// L1 跳索引会设置容器 scrollTop，严格意义上页面 scroll 监听器可观察。
// 默认关闭时只做只读识别 + 可见项收集；开启后才按 index 跳位。
pref("bkc.collector.dom.jumpIndex", false);
// P2 行为图增强：是否把真实 DOM 交互事件纳入行为因果图的 trigger。
pref("bkc.collector.dom.events", true);
// v7 原始直链还原：允许从搜索结果 DOM 属性提取真实落地直链。
pref("bkc.collector.directLinks.enabled", false);
// v8 广告净化（AdShield）：语境错位三链交叉判定，词库本地运行不上传。
pref("bkc.collector.adShield.enabled", false);
// v8 搜索引擎全分页采集：分页构造 + 指纹 headers + 拟人化节流 + 降级重试。
pref("bkc.collector.searchPaginator.enabled", false);

// ---- BKC 内置沙箱（bkc-sandbox）------------------------------------------
// 默认 false 零开销待命；启用后脚本任务以 manifest 声明（镜像、入口、
// 出站白名单、超时），一次性会话执行，trap 即重建。
pref("bkc.sandbox.enabled", false);
// 沙箱内核 wasm 与发行版镜像的存放目录（相对于 profile）
pref("bkc.sandbox.assetsDir", "bkc-sandbox");
// 默认出站白名单（逗号分隔；空 = 仅开发态放行，生产环境必须配置）
pref("bkc.sandbox.defaultAllowlist", "");
// 发行版镜像 URL（http(s)，SDK 下载时做 SHA-256 校验；留空 = 无发行版
// 基础系统，含 busybox 工具链）。键名与 manifest.distro 对应。
pref("bkc.sandbox.distro.alpine", "");
pref("bkc.sandbox.distro.debian", "");
// 会话内存配额（进程 RSS 采样强制，MB）：manifest.memoryLimitMB 未声明时
// 取 default；硬上限超出直接拒绝 manifest 而非静默 clamp。
pref("bkc.sandbox.defaultMemoryLimitMB", 256);
pref("bkc.sandbox.maxMemoryLimitMB", 1024);
