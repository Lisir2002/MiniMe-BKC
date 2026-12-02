#!/bin/bash
# BKC 内核内置沙箱端到端测试（xpcshell 特权上下文）
# 用法：bash /workspace/bkc-sandbox-e2e-test.sh [--dev]
#   默认：走 moz-src:// 生产加载链（dist/bin/moz-src 分发路径，
#         模拟真实 chrome 特权上下文，无需 resource:// 别名）
#   --dev：走 resource:// 别名直连源码树（开发期快速迭代用）
# 验证：unkernel wasm Linux 内核在 BKC 内核进程内启动、执行任务、干净关停
XPDIR=/workspace/mozilla-central/obj-x86_64-pc-linux-gnu/dist/bin
MC=/workspace/mozilla-central
MODE=${1:---prod}

if [ "$MODE" = "--dev" ]; then
  SETUP='
const res = Services.io.getProtocolHandler("resource").QueryInterface(Ci.nsIResProtocolHandler);
res.setSubstitution("bkc-sdk", Services.io.newURI("file://'"$MC"'/toolkit/components/bkc-sandbox/vendor/unkernel/dist/"));
res.setSubstitution("bkc-comp", Services.io.newURI("file://'"$MC"'/toolkit/components/bkc-sandbox/"));
const SHIM = "resource://bkc-comp/BKCSandboxShim.sys.mjs";
const SDK  = "resource://bkc-sdk/web.mjs";
'
else
  SETUP='
const SHIM = "moz-src:///toolkit/components/bkc-sandbox/BKCSandboxShim.sys.mjs";
const SDK  = "moz-src:///toolkit/components/bkc-sandbox/vendor/unkernel/dist/web.mjs";
'
fi

cd "$XPDIR" && LD_LIBRARY_PATH=. timeout 120 ./xpcshell -e "
$SETUP
let done = false, failure = null, summary = [];
async function main() {
  try {
    dump('[bkc-sandbox] shim=' + SHIM + '\n');
    ChromeUtils.importESModule(SHIM);
    const sdk = ChromeUtils.importESModule(SDK);
    const { createKernel } = sdk;
    const t0 = ChromeUtils.now();
    const vm = await createKernel();
    summary.push('boot=' + Math.round(ChromeUtils.now() - t0) + 'ms');
    const r = await vm.exec('sha256sum', [], { input: 'bkc-in-kernel' });
    summary.push('exec=' + r.stdout.trim().split(' ')[0] + ' exit=' + r.exitCode);
    await vm.stop();
    summary.push('stopped');
  } catch (e) {
    failure = 'name=' + e.name + ' msg=' + e.message + ' stack=' + (e.stack || '').slice(0, 200);
  }
  done = true;
}
main();
Services.tm.spinEventLoopUntil('bkc-test', () => done);
dump((failure ? '[bkc-sandbox] FAILED ' + failure : '[bkc-sandbox] OK | ' + summary.join(' | ')) + '\n');
"
echo "--- 对照：本机 sha256sum ---"
printf "bkc-in-kernel" | sha256sum
