# 安装 DROIDEX Dev Windows 预览版

1. 登录 GitHub，在 fork 的 **Actions → Windows package** 打开已通过的运行。在底部 **Artifacts** 下载 `droidex-dev-windows-x64` 并解压。附件保留 7 天。`build.json` 记录源码提交、运行编号和版本。 [Windows package 工作流](https://github.com/Software0802/DROIDEX/actions/workflows/windows-package.yml) · [GitHub 下载说明](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts)
2. 在解压目录打开 PowerShell。运行以下命令，将安装器的 SHA-256 与同一附件里的 `SHA256SUMS` 对照。校验失败时停止安装。

   ```powershell
   $expected, $installer = (Get-Content -LiteralPath .\SHA256SUMS -Raw).Trim() -split '\s+', 2
   $actual = (Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash
   if ($actual -ne $expected) { throw 'SHA-256 不匹配，请停止安装。' }
   $actual
   ```

3. 确认下载来源和 SHA-256 后，用普通 Windows 用户双击 `DROIDEX-Dev-…-x64-Setup.exe`。这个预览包未签名。如果 SmartScreen 显示「Windows 已保护你的电脑」或「未知发布者」，选择「更多信息」，有「仍要运行」选项时再继续。若只提供阻止，或设备策略拦截，请停在提示页。 [Microsoft SmartScreen 说明](https://learn.microsoft.com/windows/apps/package-and-deploy/smartscreen-reputation) · [Smart App Control 说明](https://support.microsoft.com/en-gb/windows/security/threat-malware-protection/smart-app-control-frequently-asked-questions)
4. 从开始菜单或桌面的 **DROIDEX Dev** 打开。升级时先退出应用，再用同样的方法核对并运行新版安装器，直接覆盖。要卸载，在 **设置 → 应用 → 已安装的应用** 选择 **DROIDEX Dev**。覆盖安装和卸载都会保留应用资料。
