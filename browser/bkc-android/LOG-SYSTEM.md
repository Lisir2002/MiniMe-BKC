# BKC Browser 日志系统（0.0.1-rc2 起）

## 设计依据（联网调研结论）

日志系统按 Android 官方最佳实践 + Mozilla GeckoView 崩溃处理体系设计：

| 层面 | 方案 | 依据 |
|---|---|---|
| Java 层崩溃 | `Thread.setDefaultUncaughtExceptionHandler` 捕获未处理异常，同步落盘后交还系统默认 handler | Android 官方/业界通用做法 |
| 原生崩溃 | GeckoView `crashHandler(Service)` + `ACTION_CRASHED`，独立进程复制 minidump | GeckoView 官方 Javadoc / geckoview_example |
| 日志分级 | V/D/I/W/E + 时间戳 + 线程 + tag + 消息 + 堆栈 | 结构化日志通用规范 |
| 存储位置 | `context.getExternalFilesDir("logs")` | Android 官方文档：应用专属外部目录，Android 4.4+ **无需任何权限**，卸载自动清除 |
| 文件轮转 | 单文件 512KB 上限，最多 8 个，超出自动滚动删除 | 避免无限占用存储 |
| 隐私 | 不采集 IMEI/MAC/联系人；不上传任何数据；minidump 仅本地保存 | Mozilla 崩溃报告隐私原则（minidump 可能含 PII） |

## 日志保存位置（外部目录）

```
/sdcard/Android/data/com.bkc.browser/files/logs/
├── bkc-browser.log          # 当前日志（滚动中）
├── bkc-20261203-221500.log  # 轮转归档
├── crash-java-*.txt          # Java 层闪退报告（含完整堆栈 + 面包屑）
├── crash-gecko-*.txt         # GeckoView 原生崩溃报告
├── minidump-*.dmp            # 原生崩溃 minidump（可离线符号化分析）
└── extras-*.json             # 崩溃附加信息
```

> 若外部存储不可用（如未挂载），自动回退到内部 `filesDir/logs`，保证日志不丢失。

## 如何在设备上取日志

1. **App 内**：菜单 → 「日志与崩溃报告」→ 选择文件 → 分享（通过系统分享面板发给自己/电脑）。
2. **ADB**（无需 root）：
   ```bash
   adb pull /sdcard/Android/data/com.bkc.browser/files/logs/ ./bkc-logs/
   ```
3. **文件管理器**：进入 `Android/data/com.bkc.browser/files/logs`（部分文件管理器需授权访问 Android/data）。

## 面包屑

崩溃报告包含最近 60 条用户操作轨迹（导航、点击、加载、内容进程崩溃等），
形如 `12-03 22:15:03.123 nav -> https://example.com`，用于还原闪退前现场。

## 闪退修复（0.0.1-rc2）

1. **session 顺序修正**：遵循 GeckoView 官方顺序——先 `session.open(runtime)` 再 `geckoView.setSession(session)`。
   旧实现先 setSession 后 open 且把 open 延迟到 `loadUri`，导致首次加载时 session 未就绪 → 白屏/闪退。
2. **首页加载方式**：从超长 `data:text/html;base64,...` URI（截图中地址栏那一长串）改为
   `GeckoSession.Loader.data(html, "text/html")`，由内核直接加载 HTML，规避 URI 解析问题。
3. **全链路日志**：Application 初始化、引擎创建、session 生命周期、导航、页面加载、内容进程崩溃
   全部打点；启动失败单独捕获并落盘。
