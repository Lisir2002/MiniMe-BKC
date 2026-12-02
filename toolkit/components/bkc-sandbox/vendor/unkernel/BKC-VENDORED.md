# unkernel 第三方组件引入声明（vendored copy）

本目录是 unkernel 项目（https://github.com/pithings/unkernel）的本地副本，
随 BKC 分发。引入前请完整阅读本文件——它同时是 GPL-2.0 义务的执行记录。

## 引入信息

| 项目 | 值 |
|---|---|
| 上游版本 | npm `0.3.0-261129-61519ce`（package.json 版本 0.3.0） |
| 上游源码 commit | `6f3b27b94da3ed3b5012df40a06403394717762c`（2026-11-29） |
| 引入日期 | 2026-11-30 |
| 内核 wasm SHA-256 | `041e9575851adc93bd7f3b99a7e5fb00cc94db88326bff521371262de22270e9` |
| 引入范围 | `unkernel.wasm`（Linux 内核，GPL-2.0）+ `node/web.mjs` 及 `_chunks`（JS SDK，MIT）。**未引入** GPU 相关产物（virgl.wasm、kwvk-naga.wasm，MVP 不需要） |
| 本地修改 | 无（保持上游原样；对上游的任何改动必须在 BKC 自己的 fork 进行并同步上游 issue/PR） |

## 许可与义务

- `js/`（SDK）、`web/`：**MIT**（LICENSE-MIT）——无附加义务，可随 BKC 任意分发。
- `kernel/`（Linux 7.3.4 + arch/wasm 补丁）编译产物 `unkernel.wasm`：**GPL-2.0-only**
  （部分 LLVM 补丁为 Apache-2.0 WITH LLVM-exception，见上游 THIRD-PARTY.md）。
- Alpine/Debian 用户态镜像内的软件包各自保留其许可（运行时下载，不经本仓库分发）。

### GPL-2.0 合规清单（分发 BKC 时必须满足）

1. **对应源码提供**：随 BKC 二进制分发时，提供或指明获取以下源码的途径：
   - 本 vendored 目录全部文件（JS SDK + wasm 本身即为分发物）；
   - 生成 `unkernel.wasm` 的内核源码：Linux 7.3.4 + `kernel/patches/linux`
     （arch/wasm）+ `kernel/tools/fake-llvm`，位于上游仓库对应 commit
     `6f3b27b94da3ed3b5012df40a06403394717762c`。BKC 分发物中必须以
     显著方式（关于页面/README）声明该仓库地址与 commit，或直接附带源码包。
2. **许可文本随行**：LICENSE（GPL-2.0）与 LICENSE-MIT 必须保留在本目录，
   不得删除或改写。
3. **wasm 完整性**：升级 vendored 副本时更新本文件中的 SHA-256 与 commit，
   `unkernel.wasm` 与其源码的对应关系以本文件为准。
4. **about:license**：GPL-2.0 与 MIT 文本已登记进 `about:license`——由
   `toolkit/components/bkc-sandbox/moz.build` 的 `LICENSES`/`LICENSED_UNDER` 声明，
   经 `gen_license_html.py` 生成第三方许可页；构建产物已核对含两条声明。

## 升级策略

- 锁定版本 + 哈希双锁定（npm 安装 `unkernel@<完整版本号>`，仓库 tag/commit 复核）；
- 上游日更节奏快，升级必须重跑 D1~D3 验证（boot/exec/网络桥/白名单）；
- 关注上游许可或依赖变动，任何新增依赖先过一遍本文件。
