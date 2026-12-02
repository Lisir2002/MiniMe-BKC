# BKC 内核压缩产物（0.0.1-rc1）

本目录存放用 **Firefox/Fennec 官方压缩方法**处理的内核 `libxul.so` 压缩产物，供 release 分发与校验。

## 压缩方法（官方，非自定义）

沿用 Mozilla 官方对 `libxul.so` 的 XZ/LZMA2 压缩机制：

- Bug 1291913 — Use LZMA compression for libxul
- Bug 1294736 — Add linker support for LZMA-compressed shared libraries
- Bug 1498715 — 官方 release XZ 参数（正式发布档）

参数（release 正式档）：

```
xz -z -k -f -T0 --<BCJ> \
   --lzma2=dict=8MiB,lc=3,lp=0,pb=2,mode=normal,nice=64,mf=bt4,depth=0
```

- `<BCJ>` 为与目标 ABI 匹配的分支/调用过滤器。本产物源为 x86-64 内核，对应 `--x86`（x86 BCJ 覆盖 32/64 位）。
- 原始 `libxul.so` 保持不动；运行时由 mozglue 的 `ElfLoader`/linker 按需解压（见 `mozglue/android/APKOpen.cpp`、`ElfLoader.cpp`）。

## 可复现脚本

```bash
cd browser/bkc-android
./tools/compress-kernel.sh        # 默认压缩最近一次构建的 libxul.so
# 或指定路径：
./tools/compress-kernel.sh /path/to/libxul.so ./kernel
```

## 本批产物

| 项 | 值 |
|---|---|
| 源内核 | BKC 163.0a1（MiniMe-BKC，最新修改） |
| 源文件 | `obj-x86_64-pc-linux-gnu/dist/bin/libxul.so` |
| 原始大小 | 329,901,856 B（约 315 MiB） |
| 压缩产物 | `libxul.so.xz` |
| 压缩大小 | 67,940,684 B（约 65 MiB） |
| 压缩比 | 20.6% |
| 校验和 | `SHA256SUMS`（`sha256sum -c SHA256SUMS` 校验） |

> 说明：该压缩产物用于 release 分发与体积对比。Android App 实际加载的内核来自由本仓库源码构建的 GeckoView AAR（经 `mavenLocal()` 解析，版本 163.0a1），其内 `libxul.so` 由 Gecko 构建系统按 Android ABI（arm64 等）产出并打包。
