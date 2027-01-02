# 外层环境：假 HOME 和假资料目录，预置文件；另把真实用户目录设为只读，作为保险。
# 用法：source outside-env.sh <结果目录>
OUT=$1
REAL_HOME=$HOME
mkdir -p "$OUT/home/Library/Application Support/DROIDEX" "$OUT/home/.factory/droidex" \
  "$OUT/profile" "$OUT/history" "$OUT/config"
echo 'seed history' > "$OUT/home/Library/Application Support/DROIDEX/seed.txt"
echo 'seed index' > "$OUT/home/.factory/droidex/seed.txt"
echo 'seed profile' > "$OUT/profile/seed.txt"
echo 'seed history' > "$OUT/history/seed.txt"
printf '[user]\n\tname = Fake Home\n\temail = fake@example.invalid\n' > "$OUT/home/.gitconfig"

# 真实用户目录一律不可写，只放行本工作树；真实的 DROIDEX 资料连读也不行。
cat > "$OUT/guard.sb" <<SB
(version 1)
(allow default)
(deny file-write* (subpath "$REAL_HOME"))
(allow file-write* (subpath "$(pwd -P)"))
(deny file-read* (subpath "$REAL_HOME/Library/Application Support/DROIDEX"))
(deny file-read* (subpath "$REAL_HOME/Library/Application Support/DROIDEX Dev"))
(deny file-read* (subpath "$REAL_HOME/.factory"))
SB

# 每个文件的路径、修改时间和哈希，目录也列出来。
snapshot() {
  (cd "$OUT" && find home profile history config \( -type d -exec printf 'dir  %s\n' {} \; \) -o \
    \( -type f -exec sh -c 'printf "file %s %s %s\n" "$1" "$(stat -f %m "$1")" "$(shasum -a 256 < "$1" | cut -c1-12)"' _ {} \; \) | sort)
}

# GUARD=off 时不套沙盒：沙盒里不能启动 setuid 的 /bin/ps，依赖它的测试必然失败。
if [ "${GUARD:-on}" = off ]; then guard=(env); else guard=(sandbox-exec -f "$OUT/guard.sb"); fi

only_home() { # 只有假 HOME，没有其他变量
  env -u DROIDEX_PORT_RANGE -u DROIDEX_PORT_START -u DROIDEX_PORT_END HOME="$OUT/home" \
    "${guard[@]}" "$@"
}
with_outside_vars() { # 像从运行中的 DROIDEX 里启动：带着资料目录和端口
  env HOME="$OUT/home" DROIDEX_USER_DATA_DIR="$OUT/profile" DROIDEX_HISTORY_DIR="$OUT/history" \
    DROIDEX_PORT_RANGE=4110-4119 DROIDEX_PORT_START=4110 DROIDEX_PORT_END=4119 BRIDGE_PORT=4111 \
    BRIDGE_TOKEN=outside XDG_CONFIG_HOME="$OUT/config" CODEX_HOME="$OUT/config" \
    CLAUDE_CONFIG_DIR="$OUT/config" \
    "${guard[@]}" "$@"
}
