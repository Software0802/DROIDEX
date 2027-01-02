#!/usr/bin/env python3
"""Read-only: outermost rebuildable directories under the roots on stdin."""
import os, sys

NAMES = {"node_modules", "dist", "dist-electron", "mac-arm64", "mac", "linux-unpacked", "win-unpacked"}

for root in (line.strip() for line in sys.stdin):
    if not root or os.path.islink(root):
        continue
    stack = [root]
    while stack:
        top = stack.pop()
        try:
            with os.scandir(top) as entries:
                for e in entries:
                    if not e.is_dir(follow_symlinks=False):
                        continue
                    if e.name == "regression" and os.path.basename(top) == "sidecar":
                        continue
                    if e.name in NAMES or e.name.endswith(".app"):
                        print(e.path)
                    else:
                        stack.append(e.path)
        except OSError:
            pass
