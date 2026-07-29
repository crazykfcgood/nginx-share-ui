# Windows 离线部署

本离线包适用于 Windows Server 2016 或更高版本。目标服务器不需要安装 Git，也不需要连接互联网。软件安装包不会包含在本离线包中，必须通过 `-SoftwareRoot` 指定独立的本地目录。

## 部署前检查

1. 从可信的 GitHub Releases 页面同时下载 ZIP 和同名 `.sha256` 文件。
2. 在提升权限的 Windows PowerShell 5.1 中校验外层 ZIP：

```powershell
$expected = (Get-Content .\nginx-file-ui-windows-bundle.zip.sha256).Split()[0]
$actual = (Get-FileHash .\nginx-file-ui-windows-bundle.zip -Algorithm SHA256).Hash
if ($actual -ne $expected) { throw '离线包 SHA-256 不匹配。' }
```

3. 解压到仅管理员可写的本地磁盘目录：

```powershell
Expand-Archive .\nginx-file-ui-windows-bundle.zip .\nginx-file-ui-windows
Set-Location .\nginx-file-ui-windows
```

## 首次部署

软件目录必须是本地固定磁盘目录，不能是盘符根目录、UNC 路径或包含重解析点。下面的目录不会被打进离线包：

```powershell
.\deploy-windows.ps1 -SoftwareRoot 'D:\Software'
```

脚本自动读取同目录的 `manifest.json`，逐个验证项目文件及官方 Nginx ZIP 的 SHA-256。任何文件缺失、增加了未知清单项或哈希不一致都会停止部署。

默认配置：

- 站点地址：`http://0.0.0.0:8080/`
- 前端目录：`C:\nginx-file-ui`
- Nginx 目录：`C:\nginx`
- 站点配置：`C:\nginx\conf\conf.d\nginx-file-ui.conf`
- 图标任务：`nginx-file-ui package icons`

指定其他端口或安装路径：

```powershell
.\deploy-windows.ps1 `
  -SoftwareRoot 'D:\Software' `
  -ListenPort 8090 `
  -AppRoot 'D:\nginx-file-ui' `
  -NginxRoot 'D:\nginx'
```

## 升级

下载并校验新的离线 ZIP，解压到新的管理员可写目录，然后使用相同参数再次运行 `deploy-windows.ps1`。脚本会重新验证清单、替换项目文件、测试 Nginx 配置并重载服务。不要直接修改解压目录中的 `manifest.json` 或项目文件。

## 验证

```powershell
& C:\nginx\nginx.exe -p C:\nginx\ -t -c conf\nginx.conf
Get-ScheduledTask -TaskName 'nginx-file-ui*'
Get-ScheduledTaskInfo -TaskName 'nginx-file-ui package icons'
Invoke-WebRequest http://127.0.0.1:8080/ -UseBasicParsing
```

浏览器应能打开页面、按分类浏览和下载文件。直接访问软件目录中的 HTML 或 SVG 应触发下载，而不是作为站点页面执行。

## HTTPS

部署脚本默认只配置 HTTP。后期需要 HTTPS 时，自行修改 `conf\conf.d\nginx-file-ui.conf`，添加证书配置并在修改后执行 Nginx 配置测试。

## 回滚与安全边界

- Nginx 配置测试失败时，脚本会恢复原站点配置且不会重载。
- 保留上一版离线包，重新解压并运行即可回滚前端和部署配置。
- 软件目录只能由管理员或可信发布流程写入。
- Windows Nginx 无法像 Linux 一样持续禁止符号链接；部署会拒绝当时存在的重解析点，但仍需通过目录 ACL 防止之后被添加。
- `manifest.json` 用于检测损坏，不能替代可信发布来源；必须先核对 GitHub Releases 提供的外层 ZIP SHA-256。
