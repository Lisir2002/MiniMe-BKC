#!/bin/sh
# py-collector-bootstrap.sh — python 工具链会话引导（guest 侧）
#
# 许可：MPL-2.0（与 BKC 内核一致）
#
# 一次性会话内完成：安装 python3（aarch64 alpine，首次约 5s，已装秒回）
# -> exec 转入 python 执行采集提取器。python 程序经 argv 传入（$1），
# stdin 全留给 HTML 数据。apk 需出站 dl-cdn.alpinelinux.org（宿主
# 白名单裁决，词库/数据不出内核的红线不变：出站仅包仓库）。
#
# 调用形态（宿主）：
#   exec('sh', ['-c', <本脚本>, 'bkc-py', <collect-extract.py 源码>])

# 包仓库：dl-cdn（Fastly→腾讯云 GA）在本环境 http 不通、guest TLS 握手
# 经 BKCSandboxNet 通道不稳定（dev 直连可用，深水区另案攻坚），改用
# 阿里云镜像 http 端点。完整性不受影响：APKINDEX 带 RSA 签名，apk
# 校验索引签名与包哈希。版本号从镜像自带 repositories 动态提取。
VER=$(grep -oE 'v[0-9]+\.[0-9]+' /etc/apk/repositories 2>/dev/null | head -1)
VER=${VER:-v3.24}
sudo sh -c "printf 'http://mirrors.aliyun.com/alpine/$VER/main\nhttp://mirrors.aliyun.com/alpine/$VER/community\n' > /etc/apk/repositories"
sudo apk add -q python3 >/dev/null 2>&1
if ! command -v python3 >/dev/null 2>&1; then
  # 后手原则：安装失败不静默，stderr 留证据（宿主 diagnostics 归因用）
  echo "py-bootstrap: python3 install failed, apk detail:" >&2
  sudo apk add python3 2>&1 | tail -4 >&2
  exit 70
fi
exec python3 -c "$1" bkc-py
