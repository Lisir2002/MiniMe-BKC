#!/usr/bin/env python3
# collect-extract.py — BKC 采集快照结构化提取器（guest 侧，纯标准库）
#
# 许可：MPL-2.0（与 BKC 内核一致）
#
# 定位：采集管线的核外工具链脚本。HTML 快照经 stdin 输入，Python
# html.parser 做结构化提取（比 busybox awk 的正则方案更贴近真实 HTML），
# 输出单行 JSON：标题、描述、标题层级、外链清单、正文统计。
# 在 BKC 容器沙箱（aarch64 alpine + kwemu）内由 py 会话引导脚本调起。
#
# 协议：stdin = HTML 全文；stdout = 一行 JSON；stderr = 诊断。

import json
import sys
from html.parser import HTMLParser

MAX_LINKS = 50       # 采集上限（输出再截 20）
MAX_HEADINGS = 30    # 输出再截 15


class Extractor(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.title_parts = []
        self.description = ""
        self.links = []
        self.headings = []
        self.text_parts = []
        self._skip = 0
        self._in_title = False
        self._in_a = False
        self._a_text = []
        self._a_href = ""
        self._heading_tag = None
        self._heading_parts = []

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag in ("script", "style"):
            self._skip += 1
        elif tag == "title":
            self._in_title = True
        elif tag == "meta":
            if (a.get("name") or "").lower() == "description":
                self.description = (a.get("content") or "")[:300]
        elif tag == "a":
            if a.get("href"):
                self._in_a = True
                self._a_text = []
                self._a_href = a.get("href", "")[:500]
        elif tag in ("h1", "h2", "h3"):
            self._heading_tag = tag
            self._heading_parts = []

    def handle_endtag(self, tag):
        if tag in ("script", "style"):
            if self._skip:
                self._skip -= 1
        elif tag == "title":
            self._in_title = False
        elif tag == "a" and self._in_a:
            self._in_a = False
            t = " ".join("".join(self._a_text).split())
            if t and len(self.links) < MAX_LINKS:
                self.links.append({"href": self._a_href, "text": t[:120]})
        elif tag in ("h1", "h2", "h3") and self._heading_tag:
            t = " ".join("".join(self._heading_parts).split())
            if t and len(self.headings) < MAX_HEADINGS:
                self.headings.append({"tag": self._heading_tag, "text": t[:150]})
            self._heading_tag = None

    def handle_data(self, data):
        if self._skip:
            return
        if self._in_title:
            self.title_parts.append(data)
        if self._in_a:
            self._a_text.append(data)
        if self._heading_tag:
            self._heading_parts.append(data)
        s = data.strip()
        if s:
            self.text_parts.append(s)


def main():
    html = sys.stdin.read()
    ex = Extractor()
    try:
        ex.feed(html)
        ex.close()
    except Exception as e:  # 真实世界 HTML 容错：提取失败不炸会话
        sys.stderr.write("parse-warning: %s\n" % e)
    text = " ".join(ex.text_parts)
    out = {
        "title": " ".join("".join(ex.title_parts).split())[:200],
        "description": ex.description,
        "textChars": len(text),
        "textWords": len(text.split()),
        "linkCount": len(ex.links),
        "links": ex.links[:20],
        "headings": ex.headings[:15],
    }
    sys.stdout.write(json.dumps(out, ensure_ascii=False))
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
