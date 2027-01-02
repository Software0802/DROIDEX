# 实测原始输出

基线 `56ffb3efd`，Apple M4 / 10 核 / Node v22.23.4，合成数据，临时副本。

## 越权读取（`access-probe.ts`）

```
ordinary chat artifact_search: OK count 1, snippet "CANARY-A-OUTPUT", projectTitle "Alpha"
ordinary chat artifact_read:   OK content "CANARY-A-OUTPUT"
ordinary chat memory_search:   OK count 0
ordinary chat memory_get team: OK "CANARY-A-TEAM memory line", scope team, projectTitle "Alpha"
ordinary chat memory_get other repo: OK "CANARY-OTHER-REPO memory line", workspaceKey "/other/repo"
Bot artifact_search:           OK count 1, snippet "CANARY-A-OUTPUT"
Bot artifact_read:             OK content "CANARY-A-OUTPUT"
Bot memory_search:             OK count 2 (team Alpha, workspace /other/repo)
Bot memory_get team:           OK "CANARY-A-TEAM memory line"
Bot memory_get other repo:     OK "CANARY-OTHER-REPO memory line"
ordinary chat memory_retire team: OK {"retired":true}
```

## sidecar（`projects-baseline.ts`、`library-baseline.ts`）

```
list() 20 projects x 200 tasks: p50 0.63 p95 1.86 ms, 1104291 bytes
readTeam all: p50 1.16 p95 4.39 ms, 23 files, order TEAM.md, PLAN.md, tasks/T1/workers/W1/BRIEF.md, notes/n39.md
2000 artifacts: search p50 2.094 p95 2.734 ms; read p50 0.050 p95 0.148 ms
```

## 界面（`panel-baseline.cjs`，生产构建，无头 Chromium 1440×900）

```
first open of a Project (cold chunk): 482 ms
switch to 20 tasks:  p50 148 p95 163 ms, long tasks 0
switch to 200 tasks: p50 148 p95 166 ms, long tasks 0
DOM nodes, 200 tasks, as opened: 768
DOM nodes after opening folds: 2118
50 snapshots: long tasks 0; snapshot 100724 bytes
```

## 首屏

```
现状：     JS 1591949 / 1592000，CSS 127171 / 128000，ProjectRoute 块 130553
侧边栏 Project 段改为单独加载：JS 1585594，新块 SidebarProjects 7524
子会话顶部加清单的最小改法：    JS 1591959（+10），CSS 不变
设计稿组件原样放进源码：        CSS 129782，超出上限 1782（上限估计，含设计稿自己的写法）
```

## 旧版本遇到新字段（`unknown-fields-probe.ts`）

```
opened with a new outer field: Old 1
after this version saved it: {"access":{"bots":"none"}}
new field inside lead: listed 0
```

## 重跑

- `access-probe.ts`、`unknown-fields-probe.ts`、`projects-baseline.ts`、`library-baseline.ts`：复制到 `sidecar/src/` 并改名为 `*.test.ts`，先清掉 `DROIDEX_PORT_*`，再用 `node --import tsx --test` 跑。
- `panel-baseline.cjs`：`node panel-baseline.cjs <装好依赖的目录> <chrome-headless-shell 路径> <vite preview 地址>`。
