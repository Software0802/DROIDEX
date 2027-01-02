#!/usr/bin/env python3
"""Write manifest.json and the per-path table from the audited batch list."""
import json, os, subprocess, time

from cleanup import MANIFEST, HERE, newest, root_of, under
from measure import walk

BATCH = "/private/tmp/t257-batch.txt"
# Task state not confirmed yet, so these wait for the next batch.
LATER = ("/private/tmp/droidex-t252-home", "/private/tmp/droidex-t237-npm-cache")


def main():
    dirs = [l.strip() for l in open(BATCH) if l.strip()]
    dirs = sorted(d for d in dirs if root_of(d) not in LATER)
    facts = json.load(open("/private/tmp/t257-final.json"))
    links = {}
    for d in dirs:
        root = root_of(d)
        for link in facts[root]["dirs"][d]["borrowed_by"]:
            if not under(link, root):
                if os.readlink(link) != d:
                    raise SystemExit(f"indirect borrower, review by hand: {link}")
                links[link] = d
    sizes = subprocess.run(["/usr/bin/python3", "-I", "-B", os.path.join(HERE, "measure.py")],
                           input="\n".join(dirs), capture_output=True, text=True, check=True)
    sizes = json.loads(sizes.stdout)
    rows = {r["path"]: r for r in sizes["rows"]}
    items = [{"path": d, "kind": "dir", "newest": newest(d), "private": rows[d]["private"],
              "alloc": rows[d]["alloc"]} for d in dirs]
    items += [{"path": l, "kind": "link", "target": t} for l, t in sorted(links.items())]
    with open(MANIFEST, "w") as f:
        json.dump({"made": time.strftime("%Y-%m-%d %H:%M"), "union": sizes["union"], "items": items}, f, indent=1)
    print("dirs", len(dirs), "links", len(links), "roots", len({root_of(d) for d in dirs}))
    print("union GiB", sizes["union"] / 2**30, "private GiB", sum(r["private"] for r in rows.values()) / 2**30)
    for root in sorted({root_of(d) for d in dirs},
                       key=lambda r: -sum(rows[d]["private"] for d in dirs if root_of(d) == r)):
        mine = [rows[d] for d in dirs if root_of(d) == root]
        print("%6.0f %6.0f %2d %s %s" % (sum(x["private"] for x in mine) / 2**20,
              sum(x["alloc"] for x in mine) / 2**20, len(mine), facts[root]["newest"], root))


if __name__ == "__main__":
    main()
