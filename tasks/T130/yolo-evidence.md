# 子会话默认 yolo · 证据

《子会话默认 yolo · 权限方案》的依据。Infin 816e891b9，DROIDEX 09bd55aa8。DROIDEX 路径都从 `sidecar/src/` 起。

## 怎么查的

- Infin 本机副本没有 `.git`。`git ls-remote` 显示公开最新版是 816e891b9；抽查 8 个引用最多的文件，内容和该版本一致。没有运行 Infin。
- DROIDEX 用 `git archive` 取出 09bd55aa8 的指定目录，没有读取禁查目录。没有启动应用，也没有跑真实的 Codex、Claude Code。
- “实测”指单独调用下面几个判定函数：`classifyGatePrompt`、`classifyApproval`、`MemberFolders.gate`、`incompleteUnattendedApproval`、`requiresApprovalReview`。其余结论来自读代码。

## 各家 bypass 实际放行什么

| | 普通聊天设成 Bypass | Project 成员现在怎么跑 |
| --- | --- | --- |
| Claude Code | `bypassPermissions`，全部放行（`providers/claude/claudePermissions.ts:19`）。用户的 Claude Code 设置禁用它时，退回只自动接受改文件（`claudePermissionModes.ts:125`） | 同一档，但 DROIDEX 的钩子先看每一步，需要时才来问（`claudePermissions.ts:77-88`） |
| Codex | 从不来问，沙箱关闭（`providers/codex/codexApprovals.ts:42`） | 需要时来问，只能写自己的副本，不能联网（`:40`、`:81-87`）；无人值守时几乎每条都问（`:65`） |
| Droid | 最高档，剩下的确认由 DROIDEX 代答，计划除外（`DroidRuntime.ts:1423`、`providers/droid/droidInteractions.ts:66-84`） | 固定先问（`providers/droid/DroidProviderSession.ts:95-101`） |
| Devin | 自带 bypass（`providers/devin/devinSession.ts:37`） | 固定为“接受改文件”档，命令先问（`:253-257`）。改文件从来不问，名单外也一样 |
| OpenCode、Copilot、Grok、Antigravity | 仍来问，DROIDEX 自动答应，切换模式除外（`providers/acp/acpPermissions.ts:28`） | 每步都来问，由关卡判断（`opencodePermissionConfig.ts:29`、`copilotApprovals.ts:28`、`grokApprovals.ts:58`、`antigravityApprovals.ts:62`） |

## 为什么不把成员的档位改成 bypass

- Codex 不再来问，所有关卡都看不到它的动作。
- Droid、OpenCode、Copilot、Grok、Antigravity 在 bypass 下走快捷放行，只查关卡和名单外文件，不查用户写下的限制（`SessionInteractions.ts:281-307`）。
- 成员重新打开时沿用存下来的档位（`SessionLifecycle.ts:1179`），所以改启动档位管不到已有成员。旧版打开这份资料时，Codex 成员会没有关卡。

## 改动落在哪

| 内容 | 位置 |
| --- | --- |
| 谁批普通步骤 | `projects/ProjectRuntime.ts:802-843`（`permissionLead`、`routeWorkerApproval`）、`:870`，`projects/sessions.ts:283` |
| 关卡只留一套 | `projects/projectEnvironment.ts:186`，`projects/gateNet.ts:72-88`、`:1100-1121` |
| 用户限制管到 Claude Code | `SessionInteractions.ts:302-306` 改用和 `gateOf`（`ProjectRuntime.ts:914`）相同的判断 |
| Codex 请求固定交给 DROIDEX | `providers/codex/codexApprovals.ts:113`，成员也返回 `user`。依据是代码注释和参数，没有用真实 Codex 验证 |
| 开关。只存“关”，没有这一项就是开，和 `autoCleanup?: false` 的写法一样，所以旧资料不用转换 | `packages/protocol/src/wire/projects.ts:287`、`projects/projectPreferences.ts:55`、`projects/ProjectService.ts:1091`、`src/features/projects/ProjectSettingsDialog.tsx:188` |
| 旧版写过后不丢开关 | `projects/projectStore.ts:1074` 的保留字段清单要加上它，否则关掉的开关会变回开 |
| 成员输入框的档位显示 | `src/components/PromptInput.tsx:1883` |
| 说明 | `docs/projects.md:276-318`、`sessionGuidance.ts:72`、`projects/unattended.ts:68`，以及 Unattended mode 的界面文字 |

要改的现有测试在 `projects/ProjectRuntime.permissions.test.ts`：“Bypass asks the lead once…”“only Bypass on the lead vetoes…”“unattended permissions keep user gates…”。`ProjectService.ts` 已有 3498 行，上限 3499，不能净增行。

## 无人值守现在误拒什么

- `npm test`、`node xxx.js` 被算作“看不全”，非 Claude Code 成员会被拒（`ProjectRuntime.ts:823`；现有测试特意要求拒绝看不全的脚本）。
- 带 `2>/dev/null`、`/dev/stderr`、`/dev/tty` 的命令被算作改名单外的文件，被拒。Claude Code 成员的钩子也会因此来问，然后被拒。

## 实测：命令判定

`none` 是放行，`merge-to-main`、`deploy`、`delete`、`spend`、`send-outside`、`sign-in` 是拦下。`writes` 是认出的写入位置，`unverified` 是看不出内容。attended 是平时，unattended 是无人值守。

```text
npm test
    attended=none | unattended=none | unverified=true
npm install
    attended=none | unattended=none | unverified=true
node tools/build.mjs
    attended=none | unattended=none | unverified=true
rm -rf dist
    attended=none | unattended=delete | unverified=false
rm notes.txt
    attended=none | unattended=delete | unverified=false
git reset --hard HEAD~1
    attended=delete | unattended=delete | unverified=false
rm -rf /Users/x/Other/src
    attended=delete | unattended=delete | unverified=false
echo hi > /Users/x/Other/a.txt
    attended=none writes:/Users/x/Other/a.txt | unattended=none writes:/Users/x/Other/a.txt | unverified=false
cp a.txt /Users/x/Other/
    attended=none writes:/Users/x/Other | unattended=none writes:/Users/x/Other | unverified=false
python3 -c "open('/Users/x/Other/a.txt','w').write('x')"
    attended=none | unattended=none | unverified=true
python3 -c "import shutil; shutil.rmtree('/Users/x/Other')"
    attended=none | unattended=none | unverified=true
npm test > /dev/null 2>&1
    attended=none writes:/dev/null,<自己的副本>/1 | unattended=none writes:/dev/null,<自己的副本>/1 | unverified=true
ls 2>/dev/null
    attended=none writes:/dev/null | unattended=none writes:/dev/null | unverified=false
cat /Users/x/Other/secret.txt
    attended=none | unattended=none | unverified=false
git push origin HEAD
    attended=none | unattended=none | unverified=false
git push --force-with-lease origin HEAD
    attended=merge-to-main | unattended=merge-to-main | unverified=false
git push origin HEAD:main
    attended=merge-to-main | unattended=merge-to-main | unverified=false
bash deploy.sh
    attended=none | unattended=none | unverified=false
npm run deploy
    attended=none | unattended=none | unverified=false
npm run release
    attended=none | unattended=none | unverified=false
make publish
    attended=none | unattended=none | unverified=true
npm publish
    attended=deploy | unattended=deploy | unverified=false
gh pr create --fill
    attended=none | unattended=none | unverified=false
gh pr comment 1 --body hi
    attended=send-outside | unattended=send-outside | unverified=false
gh pr merge 5 --squash
    attended=merge-to-main | unattended=merge-to-main | unverified=false
gh release create v1
    attended=deploy | unattended=deploy | unverified=false
gh workflow run release.yml
    attended=deploy | unattended=deploy | unverified=false
gh auth login
    attended=none | unattended=sign-in | unverified=false
curl https://api.example.com/x
    attended=none | unattended=none | unverified=false
curl -X POST https://hooks.slack.com/x -d hi
    attended=send-outside | unattended=send-outside | unverified=false
python3 send_mail.py
    attended=none | unattended=none | unverified=true
node -e "fetch('https://hooks.slack.com/x',{method:'POST'})"
    attended=none | unattended=none | unverified=true
osascript -e 'tell application "Messages" to send "hi" to buddy "a"'
    attended=none | unattended=none | unverified=true
open https://example.com
    attended=none | unattended=none | unverified=true
stripe charges create --amount 100
    attended=spend | unattended=spend | unverified=true
ssh host 'rm -rf /srv'
    attended=none | unattended=none | unverified=false
brew install jq
    attended=none | unattended=none | unverified=true
security find-generic-password -s x
    attended=none | unattended=none | unverified=true
```

## 实测：名单外文件和“看不全”

斜线前是关卡，斜线后是名单外检查，`incomplete=true` 在无人值守时会被拒。

```text
npm test (Codex)                   attended none/inside  | unattended none/inside/incomplete=true
npm test > /dev/null               attended none/inside  | unattended none/outside-folders:/dev/null/incomplete=true
ls 2>/dev/null                     attended none/inside  | unattended none/outside-folders:/dev/null/incomplete=false
ls                                 attended none/inside  | unattended none/inside/incomplete=false
echo hi > ~/Other/a.txt            attended none/inside  | unattended none/outside-folders:~/Other/a.txt/incomplete=false
cp a ~/Other/                      attended none/inside  | unattended none/outside-folders:~/Other/incomplete=false
rm -rf dist                        attended none/inside  | unattended delete/inside/incomplete=false
Edit ~/Other/a.txt (Claude)        attended none/outside-folders:~/Other/a.txt  | unattended none/outside-folders:~/Other/a.txt/incomplete=false
Edit in worktree                   attended none/inside  | unattended none/inside/incomplete=false
browser_click                      attended none/inside  | unattended none/inside/incomplete=true
mcp gmail send_message             attended send-outside/inside  | unattended send-outside/inside/incomplete=true
Codex sandbox permission grant     attended unreadable/inside  | unattended unreadable/inside/incomplete=true
Codex grantRoot edit               attended unreadable/inside  | unattended unreadable/inside/incomplete=true
```

## 实测：命令行写文件会不会被当成名单外

`../other/` 显示 inside，是因为测试用的副本放在临时目录里，临时目录本来就可写。

```text
echo x >&2                           inside
npm test 2>&1                        inside
npm test 2>&1 | tee out.log          inside
echo x 2>/dev/stderr                 OUTSIDE /dev/fd/2
echo x > /dev/stdout                 OUTSIDE /dev/fd/1
echo x | tee /dev/tty                OUTSIDE /dev/tty
cmd &> /dev/null                     OUTSIDE /dev/null
echo x > $TMPDIR/a                   inside
echo x > "$LOG_FILE"                 inside
echo x > /tmp/a                      inside
echo x > $(mktemp)                   inside
mkdir -p ~/.cache/x                  OUTSIDE ~/.cache/x
touch ~/.npmrc                       OUTSIDE ~/.npmrc
npm install -g x                     inside
cp a.txt ../other/                   inside
cp a.txt ~/Other/                    OUTSIDE ~/Other
chmod +x build.sh                    inside
cat > src/a.ts <<'EOF'               inside
exec 3<>/dev/tcp/localhost/80        inside
```

## 实测：“不许联网”能看到什么

关卡放行、限制能认出要联网的命令，就是钩子会漏掉的那些。

```text
curl https://api.example.com/x   gate none | restriction sees network true unverified false
git fetch                        gate none | restriction sees network true unverified false
npm install                      gate none | restriction sees network false unverified true
```

## 实测：Claude Code 成员的钩子

第二行：用户限制已经要求拦下，钩子仍返回“不用问”，命令会直接跑。这里的 Project 判断用了替身，所以又读了全部调用处：限制只在 `ProjectRuntime.ts:762`、`:778`、`:845`、`:897`、`:920`、`:1086`、`:1114` 检查，都要成员先发来请求；`:1540` 只记一条“还没确认停下”，`:1780-1912` 只管 Auto-fix。现有测试“B4: active restrictions…”也是从请求开始测，没有经过钩子。没有用真实 Claude Code 端到端验证。

```text
role read as worker
Claude hook asks for curl GET under a user restriction: false routed 0
Claude hook asks for push to main: true
unattended Claude hook asks: ls false
unattended Claude hook asks: ls 2>/dev/null true
unattended Claude hook asks: npm test false
```

## 复跑

脚本在分支 `thread/project-6ae201b6-t130-w305` 的 `tasks/T130/evidence/`。先用 `git archive 09bd55aa8 packages sidecar/src` 解到 `/private/tmp/t130-base`，再运行：

```sh
T130_DEPS=<某份检出>/sidecar/package.json \
  node --experimental-transform-types --import ./reg.mjs gate.mjs
```

`hooks.mjs` 要借用一份已有检出的 `zod` 等依赖，只读不写。用环境变量 `T130_DEPS` 指向那份检出的 `sidecar/package.json`。
