import { createKernel, fetchDistro, directBackend } from "unkernel/node";

const t0 = Date.now();
const vm = await createKernel({
  distro: await fetchDistro("alpine"),   // 首次从 GitHub Release 下载并校验 SHA-256
  net: directBackend(),                  // Node: 宿主 socket 直连
});
console.log(`[boot] alpine ready in ${Date.now() - t0}ms`);

const r1 = await vm.exec("uname", ["-a"]);
console.log("[exec] uname:", r1.stdout.trim(), `(exit ${r1.exitCode})`);

const r2 = await vm.exec("cat", ["/etc/alpine-release"]);
console.log("[exec] alpine-release:", r2.stdout.trim());

// 命门实验：沙箱内发起真实网络请求
const r3 = await vm.exec("wget", ["-qO-", "https://example.com"], { env: { ...process.env } });
console.log("[net] wget example.com:", r3.stdout.trim().slice(0, 120), `(exit ${r3.exitCode})`);

const r4 = await vm.exec("wget", ["-qO-", "https://www.baidu.com"]);
console.log("[net] wget baidu.com bytes:", r4.stdout.length, `(exit ${r4.exitCode})`);

await vm.stop();
console.log("[done]");
process.exit(0);
