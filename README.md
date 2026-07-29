# Nginx File UI

一个只读的、Microsoft Store 风格的 Nginx autoindex JSON 浏览器：目录显示为分类，文件显示为应用，支持面包屑、安全的目录导航与历史记录、全库即时搜索和下载。

## 功能

- 响应式 Fluent 风格软件中心界面
- 安全的目录导航与浏览器历史记录
- 不区分大小写的全库客户端即时搜索
- 从文件名和扩展名推导文件元数据；EXE/MSI 显示提取出的真实图标，缺失时回退为字母图标
- 图标生成器按源文件更新时间增量刷新，前端图标 URL 自动随更新时间刷新
- 加载、空目录、403、404、网络错误和无效 JSON 状态
- 前端保持无构建步骤、无第三方依赖、纯静态文件；图标生成在部署主机上运行

首次搜索时，浏览器会按需读取所有目录并在当前页面会话中缓存索引；后续搜索直接复用缓存。刷新页面后会重新建立索引，以包含新增软件。

## 要求

- 现代浏览器
- 启用 `autoindex_format json` 的 Nginx
- 仅运行测试时需要 Node.js
- Linux 图标生成器需要 `wrestool`、`icotool`（均来自 icoutils）和 `msiinfo`（来自 msitools）。包名和可用性因发行版而异，安装后始终用 `command -v wrestool icotool msiinfo` 验证。
- Windows 图标生成器使用内置 Windows PowerShell 5.1、`System.Drawing` 和 Windows Installer；无需额外前端依赖。

## 自定义首页文案

首页 Hero 的三段文字直接保存在仓库的 `index.html` 中。修改下面三行后，使用原有 Linux、Windows 或 Windows 离线包流程重新部署：

```html
<section id="hero" class="hero" aria-labelledby="hero-title">
  <p class="eyebrow">团队软件库</p>
  <h2 id="hero-title">查找和下载团队软件</h2>
  <p>集中提供经过团队整理的应用安装包和工具分类，按需选择并直接下载。</p>
</section>
```

可以替换三段标签之间的文字，但不要删除 `id="hero-title"` 或 `aria-labelledby="hero-title"`，它们用于保持 Hero 区域与标题的无障碍关联。文字中的 `&`、`<`、`>` 应分别写成 `&amp;`、`&lt;`、`&gt;`。

请修改代码仓库中的 `index.html` 后重新部署；不要只修改服务器上的已部署文件，因为下次部署会覆盖它。

## 部署

### 自动部署（推荐）

Linux 脚本支持 Debian、Ubuntu、RHEL、Rocky Linux 和 AlmaLinux。必须明确传入代码仓库 URL 和软件目录；软件目录没有默认值：

```sh
sudo ./deploy/deploy-linux.sh \
  --repository-url https://github.com/example/nginx-file-ui.git \
  --software-root /data/software
```

Windows Server 2016+ 请在提升权限的 Windows PowerShell 5.1 中运行：

```powershell
.\deploy\deploy-windows.ps1 `
  -RepositoryUrl 'https://github.com/example/nginx-file-ui.git' `
  -SoftwareRoot 'D:\Software'
```

Windows 目标服务器没有 Git 或不能联网时，可在一台联网的 Windows 机器上生成离线包：

```powershell
.\deploy\build-windows-bundle.ps1
```

解压生成的 `dist\nginx-file-ui-windows-bundle.zip` 后，按照包内 `WINDOWS-OFFLINE-DEPLOYMENT.md` 执行：

```powershell
.\deploy-windows.ps1 -SoftwareRoot 'D:\Software'
```

离线包包含项目运行文件、部署脚本和校验过的官方 Nginx ZIP，不包含软件安装包。生成的 ZIP 和 `.sha256` 应上传到可信的 GitHub Releases，不要提交进 Git 仓库。离线模式会校验 `manifest.json` 中的每个文件，不检测或安装 Git，也不访问网络。

两个脚本默认绑定 `0.0.0.0:8080` 并使用 HTTP。后期启用 HTTPS 时，自行修改脚本生成的站点配置并配置证书。可用 `--listen-port`、`--server-name` 或对应的 PowerShell 参数修改监听设置。

如果系统已有 Nginx，脚本会复用并只管理 nginx-file-ui 的站点配置，不会重复安装或替换其他站点。Windows 已有 Nginx 必须在 `http` 块中包含 `include conf.d/*.conf;`；缺少时脚本会停止并提示。仅上一版脚本生成的错误主配置会被自动迁移，Nginx 配置校验失败时会恢复原配置。Windows 没有 Nginx 时，从 nginx.org 下载固定版本并校验 SHA-256。

重复运行相同命令会从指定分支更新部署，可用 `--branch` 或 `-Branch` 选择分支。部署专用代码检出目录如果存在本地修改，脚本会拒绝覆盖。

软件目录必须只包含可信内容，并且只允许管理员或可信的软件发布流程写入。Linux 配置禁止 Nginx 跟随符号链接；Windows 部署会拒绝现有重解析点，但无法阻止之后由其他写入者创建的新重解析点。软件文件以附件方式下载，HTML/SVG 不会作为站点同源页面直接执行。

Linux 生成的站点配置位于 `/etc/nginx/sites-available/nginx-file-ui.conf` 或 `/etc/nginx/conf.d/nginx-file-ui.conf`。Windows 生成的站点配置位于 `<NginxRoot>\conf\conf.d\nginx-file-ui.conf`。

### 手工部署（高级）

1. 复制 `index.html`、`styles.css` 和 `app.js` 到 `/srv/nginx-file-ui`。升级时也要同步复制这三个前端文件、`scripts/generate-icons-linux.sh` 和两个 `deploy/nginx-file-ui-icons.*` 单元文件。
2. 在 `/srv/share` 放置共享文件，并预留不存在的 `__autoindex_only__` 文件名。
3. 按需调整 `nginx.conf.example` 中的路径和端口，再选择一种安装方式：

### 软件图标生成（Linux）

在启用图标定时器前，安装脚本和单元文件，并为专用账号授予最小所需权限：

```sh
# Debian/Ubuntu
apt-get update
apt-get install -y icoutils msitools acl
command -v wrestool icotool msiinfo setfacl

# RPM 系发行版：使用本发行版提供的 icoutils/msitools/acl 包，再验证上面的命令；
# 不要假定任意 RPM 发行版（包括 openEuler）都提供 msitools。

install -d -m 0755 /srv/nginx-file-ui
install -m 0644 index.html styles.css app.js /srv/nginx-file-ui/
install -Dm 0755 scripts/generate-icons-linux.sh /srv/nginx-file-ui/scripts/generate-icons-linux.sh
getent group nginx-file-ui-icons >/dev/null || groupadd --system nginx-file-ui-icons
id nginx-file-ui-icons >/dev/null 2>&1 || useradd --system --gid nginx-file-ui-icons --home-dir /nonexistent --shell /sbin/nologin nginx-file-ui-icons
install -d -o nginx-file-ui-icons -g nginx-file-ui-icons -m 0755 /srv/nginx-file-ui/icons
setfacl -R -m u:nginx-file-ui-icons:rX /srv/share
find /srv/share -type d -exec setfacl -m d:u:nginx-file-ui-icons:r-x {} +
install -m 0644 deploy/nginx-file-ui-icons.service deploy/nginx-file-ui-icons.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now nginx-file-ui-icons.timer
systemctl start nginx-file-ui-icons.service
```

`/srv/share` 必须是可信、只读提供的内容；上述 ACL 只增加图标服务账号的读取和遍历权限，不改变现有所有者或组。默认 ACL 让之后创建的目录也授予该账号读取和遍历权限。

首次部署或排查时，可用服务账号手动执行一次：

```sh
runuser -u nginx-file-ui-icons -- /srv/nginx-file-ui/scripts/generate-icons-linux.sh /srv/share /srv/nginx-file-ui/icons
systemctl show nginx-file-ui-icons.service -p Result -p ExecMainStatus
systemctl list-timers nginx-file-ui-icons.timer
journalctl -u nginx-file-ui-icons.service
```

该服务是 `oneshot`，成功运行后显示为 `inactive` 是正常现象；检查 `Result=success` 和 `ExecMainStatus=0`。

在 Nginx 的 `server` 中提供只读图标目录并重载：

```nginx
location /icons/ {
    alias /srv/nginx-file-ui/icons/;
    add_header Cache-Control "no-cache" always;
    limit_except GET HEAD { deny all; }
}
```

将 `<relative-path-to-a-generated.png>` 替换为下面 `find` 找到的、相对于图标根目录 `/srv/nginx-file-ui/icons` 的真实 PNG 路径；URL 中每个路径段都要做百分号编码，包括中文和空格。

```sh
nginx -t
nginx -s reload
find /srv/nginx-file-ui/icons -type f -name '*.png' -print -quit
curl -I 'http://127.0.0.1:8080/icons/<relative-path-to-a-generated.png>'
```

### 软件图标生成（Windows）

在 Windows Server 2016+ 上，只从可信发布源复制脚本，并在注册任务前把脚本目录锁定为仅 Administrators 可修改、SYSTEM 可读取和执行。下面这一行任务注册命令只适用于所示的固定本地路径；定制路径时要保留 `$taskCommand` 中每个路径的双引号。

```powershell
$scriptDir = 'C:\nginx-file-ui\scripts'
$scriptPath = Join-Path $scriptDir 'generate-icons-windows.ps1'
New-Item -ItemType Directory -Path $scriptDir -Force
Copy-Item .\scripts\generate-icons-windows.ps1 $scriptPath -Force
icacls.exe $scriptDir /reset /T
if ($LASTEXITCODE) { throw 'Failed to reset the script ACL.' }
icacls.exe $scriptDir /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)RX' /T
if ($LASTEXITCODE) { throw 'Failed to grant the script ACL.' }
icacls.exe $scriptDir /inheritance:r /T
if ($LASTEXITCODE) { throw 'Failed to protect the script ACL.' }
icacls.exe $scriptDir /verify /T
if ($LASTEXITCODE) { throw 'Failed to verify the script ACL.' }
icacls.exe $scriptDir
icacls.exe $scriptPath

$powerShell = 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe'
& $powerShell -NoProfile -ExecutionPolicy Bypass -File C:\nginx-file-ui\scripts\generate-icons-windows.ps1 -SoftwareRoot C:\share -IconRoot C:\nginx-file-ui\icons
$taskCommand = '"' + $powerShell + '" -NoProfile -ExecutionPolicy Bypass -File "C:\nginx-file-ui\scripts\generate-icons-windows.ps1" -SoftwareRoot "C:\share" -IconRoot "C:\nginx-file-ui\icons"'
schtasks.exe /Create /TN "nginx-file-ui package icons" /TR $taskCommand /SC MINUTE /MO 1 /RU SYSTEM /RL HIGHEST /F
if ($LASTEXITCODE) { throw 'Failed to register the icon task.' }
$taskName = 'nginx-file-ui package icons'
$previousRunTime = (Get-ScheduledTaskInfo -TaskName $taskName).LastRunTime
schtasks.exe /Run /TN "nginx-file-ui package icons"
if ($LASTEXITCODE) { throw 'Failed to start the icon task.' }
$deadline = (Get-Date).AddMinutes(5)
do {
    Start-Sleep -Seconds 1
    $taskInfo = Get-ScheduledTaskInfo -TaskName $taskName
    $taskState = (Get-ScheduledTask -TaskName $taskName).State
    if ((Get-Date) -ge $deadline) { throw 'Icon task wait timeout.' }
} while ($taskInfo.LastRunTime -le $previousRunTime -or $taskState -eq 'Running')
if ($taskInfo.LastTaskResult -eq 0) {
    Write-Host 'Icon task completed successfully.'
} else {
    throw 'Icon task failed; inspect C:\ProgramData\nginx-file-ui\icon-generator.log.'
}
schtasks.exe /Query /TN "nginx-file-ui package icons" /V /FO LIST
schtasks.exe /Query /TN "nginx-file-ui package icons" /XML
$logPath = 'C:\ProgramData\nginx-file-ui\icon-generator.log'
if (Test-Path -LiteralPath $logPath) { Get-Content -LiteralPath $logPath -Tail 50 }
Get-ChildItem C:\nginx-file-ui\icons -Recurse -Filter *.png | Select-Object -First 1 -ExpandProperty FullName
```

`/reset /T` 先清理目录及已复制脚本的预先存在显式 ACE，后续 `/T` 再把稳定 SID 对应的 Administrators 和 SYSTEM 权限应用到两者并关闭继承。最后两条 `icacls.exe` 输出应无继承项，且只列出这两个主体；`/verify /T` 或任一 ACL 命令失败都会停止安装。

`SoftwareRoot` 必须是本地磁盘目录；不要使用 `\\server\share` 形式的 UNC 路径，因为 `ExtractAssociatedIcon` 不接受 UNC 源。示例用 SYSTEM 运行，SYSTEM 需要读取和遍历 `C:\share`、修改 `C:\nginx-file-ui\icons`，并写入 `C:\ProgramData\nginx-file-ui\icon-generator.log`。改用自定义任务身份时，仅授予脚本和软件源的读取/遍历权限，以及图标目录和日志文件所需的修改权限。Nginx 工作进程身份只需要读取和遍历 `IconRoot`，不需要访问脚本或软件源。

Windows Nginx 使用相同的只读边界：

```nginx
location /icons/ {
    alias C:/nginx-file-ui/icons/;
    add_header Cache-Control "no-cache" always;
    limit_except GET HEAD { deny all; }
}
```

将 `<relative-path-to-a-generated.png>` 替换为相对于图标根目录 `C:\nginx-file-ui\icons` 的真实 PNG 路径；URL 中每个路径段都要做百分号编码，包括中文和空格。

```powershell
nginx.exe -t
nginx.exe -s reload
Get-ChildItem C:\nginx-file-ui\icons -Recurse -Filter *.png | Select-Object -First 1 -ExpandProperty FullName
Invoke-WebRequest 'http://127.0.0.1:8080/icons/<relative-path-to-a-generated.png>' -Method Head
```

Windows 的真实 EXE/MSI 提取及 Task Scheduler 验证必须在 Windows 上执行；它们未在当前 Linux 环境中完成。

### 升级

升级 Linux 部署时同步替换前端、图标脚本和 systemd 单元，再重新加载单元。保留 Nginx 的 `/icons/` 只读位置，并确保 PNG 映射为 `image/png`：

```sh
install -m 0644 index.html styles.css app.js /srv/nginx-file-ui/
install -Dm 0755 scripts/generate-icons-linux.sh /srv/nginx-file-ui/scripts/generate-icons-linux.sh
install -m 0644 deploy/nginx-file-ui-icons.service deploy/nginx-file-ui-icons.timer /etc/systemd/system/
systemctl daemon-reload
systemctl restart nginx-file-ui-icons.timer

# Nginx 配置仍需包含 location /icons/ 及其重新验证响应头：
# add_header Cache-Control "no-cache" always;
# 现有 mime.types 或 types 块需包含：
# image/png png;
nginx -t
systemctl reload nginx
```

Windows 升级时从可信发布源替换 `index.html`、`styles.css`、`app.js` 和 `generate-icons-windows.ps1`，保持上述脚本目录 ACL；固定任务路径未变时无需重新注册。

### 独立配置

将完整的 `nginx.conf.example` 安装为主配置，例如 `/etc/nginx/nginx-file-ui.conf`：

```sh
nginx -t -c /etc/nginx/nginx-file-ui.conf
nginx -c /etc/nginx/nginx-file-ui.conf
```

主进程运行后，后续配置变更使用 `nginx -s reload -c /etc/nginx/nginx-file-ui.conf`。也可使用服务管理器启动和重载，但需先将其配置为使用该文件。

### 合并到现有 Nginx

只把示例中的 `server { ... }` 块复制到现有 `http { ... }` 内，不要嵌套示例的 `http` 块。确保现有 Nginx 的 `http` 具有等效的 HTML、CSS、JavaScript 和 PNG MIME 映射（PNG 必须返回 `image/png`，通常由 `mime.types` 提供），然后运行：

```sh
nginx -t
nginx -s reload
```

也可使用对应的服务重载命令。部署后打开 `http://server:8080/`。

`/api` 仅允许只读的 `GET`/`HEAD` 请求；`/srv/share` 应仅包含可信内容并以只读方式提供。除非运维人员另行限制，Nginx 会跟随其中的符号链接。

验证目录接口：

```sh
curl -i http://127.0.0.1:8080/api/
```

响应应为 JSON 数组；条目包含 `name`、`type`、`mtime`，文件条目还包含 `size`。

## 测试

```sh
node --test test.mjs
```

如需显示各个子测试，可运行 `node --test --test-isolation=none test.mjs`。项目没有构建步骤和第三方依赖。

## 排查

- **模块 MIME 错误：** 保留示例配置中的内联 MIME 类型，确保 `app.js` 返回 `application/javascript`。
- **哨兵文件存在：** 共享目录中的 `__autoindex_only__` 会抑制 JSON 列表，必须保持不存在；共享文件名为 `index.html` 不受影响。
- **403：** 检查 Nginx 工作进程对 `/srv/share` 及其父目录的读取和执行权限。
- **无效 JSON：** 通常是 `/api` 配置错误，或响应被其他规则/代理拦截并替换。
- **缺少图标命令：** Linux 上安装 `icoutils` 和 `msitools` 后运行 `command -v wrestool icotool msiinfo`；包名和可用性以当前发行版为准。
- **没有真实图标：** 没有图标、MSI 图标流不受支持或提取失败时，生成器会记录跳过项，前端显示字母回退图标；查看 `journalctl -u nginx-file-ui-icons.service`。
- **权限或写入失败：** 确认服务账号可读取和遍历 `/srv/share`，并可写入 `/srv/nginx-file-ui/icons`；用上面的 `runuser` 命令复现。
- **刷新或缓存：** 定时器每分钟检查源文件，源文件更新时间未改变时会跳过。`Cache-Control: no-cache` 会让成功和错误的 `/icons/` 响应在复用前重新验证；定时器完成后，普通重新加载页面即会重新验证图标。若仍异常，检查定时器结果和 Nginx 响应头。
