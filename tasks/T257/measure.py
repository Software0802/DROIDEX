#!/usr/bin/env python3
"""Read-only: allocated and APFS-reclaimable size per root, metadata only.

private  = blocks no other file shares (freed by deleting that root alone)
union    = private plus clone families whose every member is inside the given roots
Directories named sidecar/regression are pruned before they are opened.
"""
import ctypes, json, os, struct, sys

libc = ctypes.CDLL(None, use_errno=True)


class AttrList(ctypes.Structure):
    _fields_ = [("count", ctypes.c_ushort), ("reserved", ctypes.c_uint16),
                ("common", ctypes.c_uint32), ("vol", ctypes.c_uint32),
                ("dir", ctypes.c_uint32), ("file", ctypes.c_uint32),
                ("fork", ctypes.c_uint32)]


WANT = AttrList(5, 0, 0x80000000, 0, 0, 0, 0x8 | 0x100 | 0x1000)
BUF = ctypes.create_string_buffer(64)


def clone_info(path):
    """(private bytes, clone id, clone refcount) or None."""
    if libc.getattrlist(os.fsencode(path), ctypes.byref(WANT), BUF, 64, 0x21):
        return None
    fork = struct.unpack_from("=I", BUF, 20)[0]
    if fork & 0x108 != 0x108:
        return None
    private, clone = struct.unpack_from("=qQ", BUF, 24)
    refs = struct.unpack_from("=I", BUF, 40)[0] if fork & 0x1000 else 1
    return private, clone, refs


def walk(root, errors):
    stack = [root]
    while stack:
        top = stack.pop()
        try:
            with os.scandir(top) as entries:
                for entry in entries:
                    if entry.is_dir(follow_symlinks=False):
                        if entry.name == "regression" and os.path.basename(top) == "sidecar":
                            continue
                        stack.append(entry.path)
                    yield entry.path, entry.stat(follow_symlinks=False)
        except OSError as error:
            errors.append(f"{top}: {error.strerror}")


def main():
    roots = [line.strip() for line in sys.stdin if line.strip()]
    rows, families, links, union = [], {}, {}, 0
    for root in roots:
        alloc = private = count = 0
        errors = []
        if os.path.islink(root) or not os.path.isdir(root):
            rows.append({"path": root, "missing_or_link": True})
            continue
        for path, st in walk(root, errors):
            size = st.st_blocks * 512
            count += 1
            alloc += size
            if not size:
                continue
            if (st.st_mode & 0o170000) != 0o100000:
                private += size
                union += size
                continue
            if st.st_nlink > 1:
                seen = links.setdefault(st.st_ino, [st.st_nlink, 0, size])
                seen[1] += 1
                continue
            info = clone_info(path)
            if info is None:
                errors.append(f"{path}: no clone info")
                continue
            own, clone, refs = info
            private += own
            union += own
            if refs > 1 and size > own:
                family = families.setdefault(clone, [refs, 0, 0])
                family[1] += 1
                family[2] = max(family[2], size - own)
        rows.append({"path": root, "alloc": alloc, "private": private,
                     "files": count, "errors": len(errors), "first_error": errors[:1]})
    shared = sum(bytes_ for refs, seen, bytes_ in families.values() if seen >= refs)
    hard = sum(size for nlink, seen, size in links.values() if seen >= nlink)
    json.dump({"rows": rows, "union": union + shared + hard,
               "union_shared": shared, "union_hardlinks": hard}, sys.stdout)


if __name__ == "__main__":
    main()
