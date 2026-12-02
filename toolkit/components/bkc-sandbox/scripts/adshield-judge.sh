#!/bin/sh
# adshield-judge.sh — BKC AdShield 词库批量判定器（guest 侧，首个核外脚本）
#
# 许可：MPL-2.0（与 BKC 内核一致）
#
# 运行形态：BKC 内置容器沙箱（busybox ash + awk，无网络）。
# 宿主经 exec('sh', ['-c', <本脚本>]) 启动；本脚本全部 ASCII，
# 词库与待判样本经 stdin 协议传入（与 argv 长度边界解耦）：
#
#   ===LEXICON===
#   kind<TAB>word          （kind ∈ adult|gambling|lure，逐行）
#   ===SAMPLES===
#   id<TAB>text<TAB>alt<TAB>title   （每行一个待判候选）
#   ===END===
#
# 输出：每样本一行 JSON：
#   {"id":..,"score":N,"verdict":"ad|suspect|weak|clean","hits":[..],"signals":N}
#
# 语义与内核 BKCAdShield.sys.mjs 的 contentSignals 严格对齐：
#   权重 adult/gambling=3、lure=1；score 封顶 12；text+alt+title
#   拼接后 tolower，词库逐词子串匹配。verdict 分级是 guest 批量
#   审计口径（内核在线判定仍走 decide() 语境错位矩阵）。

awk '
function esc(s) {
  gsub(/\\/, "\\\\", s)
  gsub(/"/, "\\\\\"", s)
  return s
}
/^===LEXICON===/ { mode = "lex"; next }
/^===SAMPLES===/ { mode = "smp"; next }
/^===END===/     { mode = "done" }
mode == "lex" {
  p = index($0, "\t")
  if (p <= 0) next
  n = n + 1
  lkind[n] = substr($0, 1, p - 1)
  lword[n] = substr($0, p + 1)
  next
}
mode == "smp" {
  m = m + 1
  split($0, f, "\t")
  sid[m] = f[1]; stext[m] = f[2]; salt[m] = f[3]; stitle[m] = f[4]
  next
}
END {
  for (i = 1; i <= m; i++) {
    text = tolower(stext[i] " " salt[i] " " stitle[i])
    score = 0; hn = 0; hits = ""
    for (j = 1; j <= n; j++) {
      w = tolower(lword[j])
      if (w != "" && index(text, w) > 0) {
        hn = hn + 1
        if (lkind[j] == "adult" || lkind[j] == "gambling") score += 3
        else score += 1
        sep = (hn > 1 ? "," : "")
        hits = hits sep lkind[j] ":" esc(lword[j])
      }
    }
    if (score > 12) score = 12
    verdict = "clean"
    if (score >= 6) verdict = "ad"
    else if (score >= 3) verdict = "suspect"
    else if (score >= 1) verdict = "weak"
    if (hn > 0) hj = "[\"" hits "\"]"
    else hj = "[]"
    printf "{\"id\":\"%s\",\"score\":%d,\"verdict\":\"%s\",\"hits\":%s,\"signals\":%d}\n", esc(sid[i]), score, verdict, hj, hn
  }
}
'
