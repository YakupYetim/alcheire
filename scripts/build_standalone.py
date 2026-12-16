#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Bundles modular index.html + static/css/* + static/js/* into a single
serverless offline HTML file: standalone.html.
"""

import argparse
import hashlib
import os
import re
import sys
import tempfile
from html.parser import HTMLParser
from typing import List, Optional, Tuple

PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STANDALONE_FILENAME = "standalone.html"

_CSS_SRC_RE = re.compile(r"^/?(static/css/[^?#]+)$", re.IGNORECASE)
_JS_SRC_RE = re.compile(r"^/?(static/js/[^?#]+)$", re.IGNORECASE)
_SERVER_ONLY_LINK_RE = re.compile(r"^/(?:manifest\.webmanifest|api/pwa-icon)", re.IGNORECASE)
_CLOSE_STYLE_RE = re.compile(r"</(style)", re.IGNORECASE)
_CLOSE_SCRIPT_RE = re.compile(r"</(script)", re.IGNORECASE)


def resolve_safe_subpath(project_root: str, rel_path: str) -> str:
    real_root = os.path.realpath(project_root)
    abs_path = os.path.realpath(os.path.join(real_root, rel_path))
    if not abs_path.startswith(real_root + os.sep) or not os.path.isfile(abs_path):
        raise FileNotFoundError(f"Bundled asset not found: {rel_path}")
    return abs_path


def _normalize_lf(text: str) -> str:
    return text.replace("\r\n", "\n").replace("\r", "\n")


def _escape_attr_value(value: str) -> str:
    return (
        value.replace("&", "&amp;")
        .replace('"', "&quot;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
    )


def _format_attrs(attrs: List[Tuple[str, Optional[str]]]) -> str:
    parts: List[str] = []
    for name, val in attrs:
        if val is None:
            parts.append(f" {name}")
        else:
            parts.append(f' {name}="{_escape_attr_value(val)}"')
    return "".join(parts)


def _rewrite_attr_path(value: Optional[str]) -> Tuple[Optional[str], bool]:
    if value is None:
        return None, False
    updated = value
    if updated == "/tailwindcss.js":
        updated = "tailwindcss.js"
    if "/assets/logo/" in updated:
        updated = updated.replace('"/assets/logo/', '"assets/logo/').replace("'/assets/logo/", "'assets/logo/")
        if updated.startswith("/assets/logo/"):
            updated = "assets/logo/" + updated[len("/assets/logo/"):]
    return updated, updated != value


class _StandaloneHTMLRewriter(HTMLParser):
    def __init__(self, project_root: str) -> None:
        super().__init__(convert_charrefs=False)
        self.project_root = project_root
        self._chunks: List[str] = []
        self._skip_next_script_end = False
        self._just_dropped_link = False

    def get_output(self) -> str:
        return "".join(self._chunks)

    def _read_asset(self, rel_path: str) -> str:
        abs_path = resolve_safe_subpath(self.project_root, rel_path)
        with open(abs_path, "r", encoding="utf-8", newline="") as fh:
            return _normalize_lf(fh.read()).rstrip("\n")

    def _consume_dropped_line_newline(self, data: str) -> str:
        if not self._just_dropped_link:
            return data
        self._just_dropped_link = False
        if data.startswith("\r\n"):
            if self._chunks and re.fullmatch(r"[ \t]*", self._chunks[-1]):
                self._chunks.pop()
            elif self._chunks:
                self._chunks[-1] = re.sub(r"[ \t]+$", "", self._chunks[-1])
            return data[2:]
        if data.startswith("\n"):
            if self._chunks and re.fullmatch(r"[ \t]*", self._chunks[-1]):
                self._chunks.pop()
            elif self._chunks:
                self._chunks[-1] = re.sub(r"[ \t]+$", "", self._chunks[-1])
            return data[1:]
        return data

    def _handle_tag(self, tag: str, attrs: List[Tuple[str, Optional[str]]], is_startend: bool) -> None:
        self._just_dropped_link = False
        tag_lower = tag.lower()
        attr_map = {k.lower(): v for k, v in attrs}

        if tag_lower == "link":
            href = attr_map.get("href") or ""
            if _SERVER_ONLY_LINK_RE.match(href):
                self._just_dropped_link = True
                return
            rel_tokens = (attr_map.get("rel") or "").lower().split()
            css_match = _CSS_SRC_RE.match(href) if "stylesheet" in rel_tokens else None
            if css_match:
                rel_path = css_match.group(1)
                css_text = self._read_asset(rel_path)
                css_text = (
                    css_text
                    .replace("url('/assets/logo/", "url('assets/logo/")
                    .replace('url("/assets/logo/', 'url("assets/logo/')
                )
                css_text = _CLOSE_STYLE_RE.sub(r"<\/\1", css_text)
                self._chunks.append(
                    f'<style data-bundle-src="{_escape_attr_value(rel_path)}">\n{css_text}\n  </style>'
                )
                return

        if tag_lower == "script" and not is_startend:
            src = attr_map.get("src") or ""
            js_match = _JS_SRC_RE.match(src)
            if js_match:
                rel_path = js_match.group(1)
                js_text = self._read_asset(rel_path)
                js_text = _CLOSE_SCRIPT_RE.sub(r"<\/\1", js_text)
                extra_attrs = _format_attrs([(k, v) for k, v in attrs if k.lower() != "src"])
                self._chunks.append(
                    f'<script{extra_attrs} data-bundle-src="{_escape_attr_value(rel_path)}">\n{js_text}\n  </script>'
                )
                self._skip_next_script_end = True
                return

        rewritten_attrs: List[Tuple[str, Optional[str]]] = []
        changed = False
        for k, v in attrs:
            new_v, attr_changed = _rewrite_attr_path(v)
            rewritten_attrs.append((k, new_v))
            if attr_changed:
                changed = True

        if changed:
            suffix = " />" if is_startend else ">"
            self._chunks.append(f"<{tag}{_format_attrs(rewritten_attrs)}{suffix}")
        else:
            raw = self.get_starttag_text()
            self._chunks.append(raw if raw is not None else f"<{tag}{_format_attrs(attrs)}>")

    def handle_starttag(self, tag: str, attrs: List[Tuple[str, Optional[str]]]) -> None:
        self._handle_tag(tag, attrs, is_startend=False)

    def handle_startendtag(self, tag: str, attrs: List[Tuple[str, Optional[str]]]) -> None:
        self._handle_tag(tag, attrs, is_startend=True)

    def handle_endtag(self, tag: str) -> None:
        self._just_dropped_link = False
        if tag.lower() == "script" and self._skip_next_script_end:
            self._skip_next_script_end = False
            return
        self._chunks.append(f"</{tag}>")

    def handle_data(self, data: str) -> None:
        data = self._consume_dropped_line_newline(data)
        if data:
            self._chunks.append(data)

    def handle_entityref(self, name: str) -> None:
        self._just_dropped_link = False
        self._chunks.append(f"&{name};")

    def handle_charref(self, name: str) -> None:
        self._just_dropped_link = False
        self._chunks.append(f"&#{name};")

    def handle_comment(self, data: str) -> None:
        self._just_dropped_link = False
        self._chunks.append(f"<!--{data}-->")

    def handle_decl(self, decl: str) -> None:
        self._just_dropped_link = False
        self._chunks.append(f"<!{decl}>")

    def handle_pi(self, data: str) -> None:
        self._just_dropped_link = False
        self._chunks.append(f"<?{data}>")

    def unknown_decl(self, data: str) -> None:
        self._just_dropped_link = False
        self._chunks.append(f"<![{data}]>")


def build_standalone_html(project_root: str = PROJECT_ROOT) -> str:
    index_path = os.path.join(project_root, "index.html")
    with open(index_path, "r", encoding="utf-8", newline="") as f:
        html_src = _normalize_lf(f.read())

    rewriter = _StandaloneHTMLRewriter(project_root)
    rewriter.feed(html_src)
    rewriter.close()
    return _normalize_lf(rewriter.get_output())


def verify_standalone_parity(project_root: str = PROJECT_ROOT) -> Tuple[bool, str, str]:
    out_path = os.path.join(project_root, STANDALONE_FILENAME)
    bundled = build_standalone_html(project_root)
    expected_hash = hashlib.sha256(bundled.encode("utf-8")).hexdigest()
    if not os.path.isfile(out_path):
        return False, expected_hash, ""
    with open(out_path, "r", encoding="utf-8", newline="") as f:
        actual_text = _normalize_lf(f.read())
    actual_hash = hashlib.sha256(actual_text.encode("utf-8")).hexdigest()
    return actual_hash == expected_hash, expected_hash, actual_hash


def main() -> None:
    parser = argparse.ArgumentParser(description="Build standalone offline HTML bundle")
    parser.add_argument("--check", action="store_true", help="Verify standalone HTML matches modular sources")
    args = parser.parse_args()

    out_path = os.path.join(PROJECT_ROOT, STANDALONE_FILENAME)

    if args.check:
        ok, expected_hash, actual_hash = verify_standalone_parity(PROJECT_ROOT)
        if not actual_hash:
            sys.stderr.write(f"[FAIL] Missing {STANDALONE_FILENAME}\n")
            sys.exit(1)
        if not ok:
            sys.stderr.write(f"[FAIL] {STANDALONE_FILENAME} is out of date ({actual_hash[:12]} != {expected_hash[:12]})\n")
            sys.exit(1)
        print(f"[OK] {STANDALONE_FILENAME} SHA-256 matches modular build ({expected_hash[:12]}...)")
        return

    bundled = build_standalone_html(PROJECT_ROOT)
    expected_hash = hashlib.sha256(bundled.encode("utf-8")).hexdigest()
    out_dir = os.path.dirname(os.path.abspath(out_path))
    tmp_path: Optional[str] = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            newline="\n",
            dir=out_dir,
            prefix=f".{STANDALONE_FILENAME}.",
            suffix=".tmp",
            delete=False,
        ) as f:
            tmp_path = f.name
            f.write(bundled)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp_path, out_path)
    except Exception:
        if tmp_path and os.path.exists(tmp_path):
            try:
                os.unlink(tmp_path)
            except OSError:
                pass
        raise
    print(f"[OK] Built {STANDALONE_FILENAME} ({len(bundled.splitlines())} lines, SHA-256: {expected_hash[:12]}...)")


if __name__ == "__main__":
    main()
