import { createKernel } from "unkernel/node";

const t0 = Date.now();
const vm = await createKernel();            // 基础系统，无需下载发行版
console.log(`[boot] kernel ready in ${Date.now() - t0}ms`);

vm.onOutput((b) => process.stdout.write("[guest] " + new TextDecoder().decode(b)));

const r1 = await vm.exec("uname", ["-a"]);
console.log("[exec] uname:", r1.stdout.trim(), "| exit", r1.exitCode);

const r2 = await vm.exec("sha256sum", [], { input: "hello-bkc" });
console.log("[exec] sha256sum:", r2.stdout.trim());

const r3 = await vm.exec("ls", ["/"]);
console.log("[exec] ls /:", r3.stdout.trim().split("\n").join(" "));

await vm.stop();
console.log("[done]");
process.exit(0);
