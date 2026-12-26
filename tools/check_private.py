#!/usr/bin/env python3
"""Stops a change that would put private details in the repository.

Looks for spreadsheet ids, keys, tokens, e-mail addresses and long account
numbers in every file that is or could be committed. It prints the file and line, never the text.
"""
import re
import subprocess
import sys

PATTERNS = {
    "spreadsheet or document id": r"(?<![A-Za-z0-9_-])1[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])",
    "Google link with an id": r"docs\.google\.com/[a-z]+/d/[A-Za-z0-9_-]{20,}",
    "API key": r"AIza[0-9A-Za-z_-]{30,}|AKIA[0-9A-Z]{16}|sk-[A-Za-z0-9_-]{20,}",
    "GitHub token": r"gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}",
    "private key": r"-----BEGIN [A-Z ]*PRIVATE KEY",
    "e-mail address": r"[A-Za-z0-9._%+-]+@(?!example\.|anthropic\.com)[A-Za-z0-9-]+\.(?:com|org|net|edu|io|in)\b",
    "card or account number": r"(?<![\d.\-])\d{12,19}(?![\d.\-])",
}
SKIP = re.compile(r"(_journal\.json|bun\.lockb?|package-lock\.json|\.png|\.woff2)$")


def main() -> int:
    files = subprocess.run(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], capture_output=True, text=True, check=True).stdout.split("\0")
    found = 0
    for name in filter(None, files):
        if SKIP.search(name):
            continue
        try:
            lines = open(name, encoding="utf-8").read().splitlines()
        except (UnicodeDecodeError, FileNotFoundError):
            continue
        for n, line in enumerate(lines, 1):
            for what, pattern in PATTERNS.items():
                if re.search(pattern, line):
                    print(f"{name}:{n}: looks like a {what}")
                    found += 1
    print("No private details found." if not found else f"{found} place(s) to check.")
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main())
