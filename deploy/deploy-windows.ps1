#requires -Version 5.1
#requires -RunAsAdministrator
[CmdletBinding()]
param(
    [string]$RepositoryUrl,

    [string]$BundleRoot,

    [Parameter(Mandatory = $true)]
    [ValidateNotNullOrEmpty()]
    [string]$SoftwareRoot,

    [string]$Branch = 'main',
    [string]$SourceRoot = 'C:\ProgramData\nginx-file-ui\src',
    [string]$AppRoot = 'C:\nginx-file-ui',
    [string]$ListenAddress = '0.0.0.0',
    [ValidateRange(1, 65535)]
    [int]$ListenPort = 8080,
    [string]$ServerName = '_',
    [string]$NginxRoot = 'C:\nginx',
    [string]$NginxVersion = '1.31.3',
    [string]$NginxZipUrl = 'https://nginx.org/download/nginx-1.31.3.zip',
    [string]$NginxSha256 = '934a8fedd91646a4d7c51079ac9b71397d1caf7a6aeb81ccfd361250c04ace2c'
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2

function Assert-LastExitCode {
    param([string]$Operation)
    if ($LASTEXITCODE -ne 0) {
        throw "$Operation failed with exit code $LASTEXITCODE."
    }
}

function Resolve-LocalPath {
    param(
        [string]$Name,
        [string]$Value,
        [switch]$RejectDriveRoot
    )

    if ($Value.StartsWith('\\')) {
        throw "$Name must be a local fixed-drive path, not a UNC path."
    }
    if (-not [IO.Path]::IsPathRooted($Value)) {
        throw "$Name must be an absolute path."
    }
    $full = [IO.Path]::GetFullPath($Value).TrimEnd('\')
    $driveRoot = [IO.Path]::GetPathRoot($full).TrimEnd('\')
    if ($RejectDriveRoot -and $full.Equals($driveRoot, [StringComparison]::OrdinalIgnoreCase)) {
        throw "$Name must not be a drive root."
    }
    if ($full.IndexOfAny([char[]]@("`r", "`n", '"', '$')) -ge 0) {
        throw "$Name contains unsupported characters."
    }
    return $full
}

function Test-PathOverlap {
    param([string]$First, [string]$Second)
    $firstPrefix = $First.TrimEnd('\') + '\'
    $secondPrefix = $Second.TrimEnd('\') + '\'
    return (
        $First.Equals($Second, [StringComparison]::OrdinalIgnoreCase) -or
        $firstPrefix.StartsWith($secondPrefix, [StringComparison]::OrdinalIgnoreCase) -or
        $secondPrefix.StartsWith($firstPrefix, [StringComparison]::OrdinalIgnoreCase)
    )
}

function ConvertTo-NginxPath {
    param([string]$Path)
    return $Path.Replace('\', '/')
}

function Copy-Atomic {
    param([string]$Source, [string]$Destination)
    $directory = Split-Path -Parent $Destination
    [void](New-Item -ItemType Directory -Path $directory -Force)
    $temporary = Join-Path $directory ('.deploy-{0}' -f [Guid]::NewGuid().ToString('N'))
    try {
        Copy-Item -LiteralPath $Source -Destination $temporary -Force
        if ([IO.File]::Exists($Destination)) {
            $replacementBackup = Join-Path $directory ('.deploy-backup-{0}' -f [Guid]::NewGuid().ToString('N'))
            [IO.File]::Replace($temporary, $Destination, $replacementBackup)
            Remove-Item -LiteralPath $replacementBackup -Force -ErrorAction SilentlyContinue
        } else {
            [IO.File]::Move($temporary, $Destination)
        }
    } finally {
        Remove-Item -LiteralPath $temporary -Force -ErrorAction SilentlyContinue
    }
}

$offline = -not $RepositoryUrl
if ($offline -and -not $BundleRoot) {
    $BundleRoot = $PSScriptRoot
}
if (-not $offline -and $BundleRoot) {
    throw 'RepositoryUrl and BundleRoot are mutually exclusive.'
}
if (-not $offline) {
    if ($RepositoryUrl -match '^https?://[^/@]+@') {
        throw 'RepositoryUrl must not contain credentials.'
    }
    if ($RepositoryUrl.StartsWith('-') -or $RepositoryUrl.IndexOfAny([char[]]@("`r", "`n")) -ge 0) {
        throw 'RepositoryUrl contains unsupported characters.'
    }
    if ($Branch.StartsWith('-') -or $Branch.IndexOfAny([char[]]@("`r", "`n")) -ge 0) {
        throw 'Branch contains unsupported characters.'
    }
}
if ($ListenAddress -notmatch '^[0-9.]+$') {
    throw 'ListenAddress must be an IPv4 address.'
}
if ($ServerName -notmatch '^[A-Za-z0-9._*-]+$') {
    throw 'ServerName contains unsupported characters.'
}

$SoftwareRoot = Resolve-LocalPath -Name 'SoftwareRoot' -Value $SoftwareRoot -RejectDriveRoot
$SourceRoot = Resolve-LocalPath -Name 'SourceRoot' -Value $SourceRoot -RejectDriveRoot
$AppRoot = Resolve-LocalPath -Name 'AppRoot' -Value $AppRoot -RejectDriveRoot
$NginxRoot = Resolve-LocalPath -Name 'NginxRoot' -Value $NginxRoot -RejectDriveRoot
$BundleRoot = if ($offline) {
    Resolve-LocalPath -Name 'BundleRoot' -Value $BundleRoot -RejectDriveRoot
} else {
    $null
}
$IconRoot = Join-Path $AppRoot 'icons'
$LogRoot = Join-Path $env:ProgramData 'nginx-file-ui'

foreach ($pair in @(
    @($SoftwareRoot, $SourceRoot, 'SoftwareRoot overlaps SourceRoot.'),
    @($SoftwareRoot, $AppRoot, 'SoftwareRoot overlaps AppRoot.'),
    @($SoftwareRoot, $NginxRoot, 'SoftwareRoot overlaps NginxRoot.'),
    @($SoftwareRoot, $LogRoot, 'SoftwareRoot overlaps the deployment log directory.'),
    @($SourceRoot, $AppRoot, 'SourceRoot overlaps AppRoot.'),
    @($SourceRoot, $NginxRoot, 'SourceRoot overlaps NginxRoot.')
)) {
    if (Test-PathOverlap -First $pair[0] -Second $pair[1]) {
        throw $pair[2]
    }
}
if ($offline) {
    foreach ($pair in @(
        @($SoftwareRoot, $BundleRoot, 'SoftwareRoot overlaps BundleRoot.'),
        @($AppRoot, $BundleRoot, 'AppRoot overlaps BundleRoot.'),
        @($NginxRoot, $BundleRoot, 'NginxRoot overlaps BundleRoot.')
    )) {
        if (Test-PathOverlap -First $pair[0] -Second $pair[1]) {
            throw $pair[2]
        }
    }
}

[void](New-Item -ItemType Directory -Path $SoftwareRoot -Force)
$reparsePoints = @(Get-ChildItem -LiteralPath $SoftwareRoot -Force -Recurse -ErrorAction Stop |
    Where-Object { ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 })
if (((Get-Item -LiteralPath $SoftwareRoot).Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or
    $reparsePoints.Count -gt 0) {
    throw 'SoftwareRoot must not contain reparse points.'
}

if ($offline) {
    # Git-free offline mode: verify every payload before using any of it.
    $bundleReparsePoints = @(Get-ChildItem -LiteralPath $BundleRoot -Force -Recurse -ErrorAction Stop |
        Where-Object { ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 })
    if (((Get-Item -LiteralPath $BundleRoot).Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or
        $bundleReparsePoints.Count -gt 0) {
        throw 'BundleRoot must not contain reparse points.'
    }
    $supportedManifestFormatVersion = 1
    $manifestPath = Join-Path $BundleRoot 'manifest.json'
    if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
        throw "Offline bundle manifest is missing: $manifestPath"
    }
    $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
    if ($manifest.formatVersion -ne $supportedManifestFormatVersion) {
        throw "Unsupported manifest formatVersion: $($manifest.formatVersion)"
    }

    $nginxRelativePath = "packages/nginx-$NginxVersion.zip"
    $requiredBundlePaths = @(
        'deploy-windows.ps1',
        'WINDOWS-OFFLINE-DEPLOYMENT.md',
        'app/index.html',
        'app/styles.css',
        'app/app.js',
        'app/generate-icons-windows.ps1',
        $nginxRelativePath
    )
    $manifestFiles = @($manifest.files)
    if ($manifestFiles.Count -ne $requiredBundlePaths.Count) {
        throw 'Offline bundle manifest has missing or unexpected file entries.'
    }

    $verifiedFiles = @{}
    $bundlePrefix = $BundleRoot.TrimEnd('\') + '\'
    foreach ($entry in $manifestFiles) {
        $relativePath = [string]$entry.path
        $segments = @($relativePath.Split('/'))
        if (-not $relativePath -or $relativePath.Contains('\') -or
            [IO.Path]::IsPathRooted($relativePath) -or $relativePath.Contains(':') -or
            $segments -contains '.' -or $segments -contains '..' -or $segments -contains '') {
            throw "Unsafe offline bundle path: $relativePath"
        }
        if ($verifiedFiles.ContainsKey($relativePath)) {
            throw "Duplicate offline bundle path: $relativePath"
        }
        $fullPath = [IO.Path]::GetFullPath(
            (Join-Path $BundleRoot $relativePath.Replace('/', '\'))
        )
        if (-not $fullPath.StartsWith($bundlePrefix, [StringComparison]::OrdinalIgnoreCase) -or
            -not (Test-Path -LiteralPath $fullPath -PathType Leaf)) {
            throw "Offline bundle file is missing or outside BundleRoot: $relativePath"
        }
        $expectedHash = [string]$entry.sha256
        if ($expectedHash -notmatch '^[0-9a-fA-F]{64}$') {
            throw "Invalid SHA-256 in manifest for $relativePath."
        }
        $actualHash = (Get-FileHash -LiteralPath $fullPath -Algorithm SHA256).Hash
        if (-not $actualHash.Equals($expectedHash, [StringComparison]::OrdinalIgnoreCase)) {
            throw "Offline bundle SHA-256 mismatch: $relativePath"
        }
        $verifiedFiles[$relativePath] = $fullPath
    }
    foreach ($requiredPath in $requiredBundlePaths) {
        if (-not $verifiedFiles.ContainsKey($requiredPath)) {
            throw "Offline bundle manifest is missing required file: $requiredPath"
        }
    }
    if ([string]$manifest.nginx.version -ne $NginxVersion -or
        [string]$manifest.nginx.path -ne $nginxRelativePath -or
        [string]$manifest.nginx.url -ne $NginxZipUrl -or
        -not ([string]$manifest.nginx.sha256).Equals($NginxSha256, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Offline bundle Nginx metadata does not match the pinned deployment values.'
    }

    $payloadRoot = Join-Path $BundleRoot 'app'
    $iconGeneratorSource = Join-Path $payloadRoot 'generate-icons-windows.ps1'
    $embeddedNginxZip = $verifiedFiles[$nginxRelativePath]
    $embeddedNginxHash = (Get-FileHash -LiteralPath $embeddedNginxZip -Algorithm SHA256).Hash
    if (-not $embeddedNginxHash.Equals($NginxSha256, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Embedded official Nginx ZIP does not match the pinned SHA-256.'
    }
} else {
$gitCommand = Get-Command git.exe -ErrorAction SilentlyContinue
if (-not $gitCommand) {
    $winget = Get-Command winget.exe -ErrorAction SilentlyContinue
    if (-not $winget) {
        throw 'Git is required. Install Git for Windows or make winget.exe available, then rerun.'
    }
    & $winget.Source install --id Git.Git --exact --source winget --silent --accept-package-agreements --accept-source-agreements
    Assert-LastExitCode 'Git installation'
    $gitCommand = Get-Command git.exe -ErrorAction SilentlyContinue
    if (-not $gitCommand) {
        $gitCandidate = Join-Path $env:ProgramFiles 'Git\cmd\git.exe'
        if (Test-Path -LiteralPath $gitCandidate) {
            $gitCommand = Get-Item -LiteralPath $gitCandidate
        }
    }
    if (-not $gitCommand) {
        throw 'Git was installed but git.exe could not be found.'
    }
}
$gitExe = if ($gitCommand -is [IO.FileInfo]) { $gitCommand.FullName } else { $gitCommand.Source }

if ((Test-Path -LiteralPath $SourceRoot) -and -not (Test-Path -LiteralPath (Join-Path $SourceRoot '.git'))) {
    throw "SourceRoot exists but is not a Git checkout: $SourceRoot"
}
if (Test-Path -LiteralPath (Join-Path $SourceRoot '.git')) {
    $dirty = & $gitExe -C $SourceRoot status --porcelain
    Assert-LastExitCode 'Git status'
    if ($dirty) {
        throw "Deployment checkout has local changes: $SourceRoot"
    }
    $origin = & $gitExe -C $SourceRoot remote get-url origin
    Assert-LastExitCode 'Git origin lookup'
    if ($origin.Trim() -ne $RepositoryUrl) {
        throw 'Deployment checkout origin does not match RepositoryUrl.'
    }
    & $gitExe -C $SourceRoot fetch --prune origin $Branch
    Assert-LastExitCode 'Git fetch'
    & $gitExe -C $SourceRoot checkout -B $Branch "origin/$Branch"
    Assert-LastExitCode 'Git checkout'
    & $gitExe -C $SourceRoot reset --hard "origin/$Branch"
    Assert-LastExitCode 'Git reset'
} else {
    [void](New-Item -ItemType Directory -Path (Split-Path -Parent $SourceRoot) -Force)
    & $gitExe clone --branch $Branch --single-branch $RepositoryUrl $SourceRoot
    Assert-LastExitCode 'Git clone'
}

foreach ($relative in @('index.html', 'styles.css', 'app.js', 'scripts\generate-icons-windows.ps1')) {
    if (-not (Test-Path -LiteralPath (Join-Path $SourceRoot $relative))) {
        throw "Repository is missing required file: $relative"
    }
}
$payloadRoot = $SourceRoot
$iconGeneratorSource = Join-Path $SourceRoot 'scripts\generate-icons-windows.ps1'
}

$nginxInstalled = $false
$nginxExe = Join-Path $NginxRoot 'nginx.exe'
if (-not (Test-Path -LiteralPath $nginxExe)) {
    $nginxCommand = Get-Command nginx.exe -ErrorAction SilentlyContinue
    if ($nginxCommand) {
        $nginxExe = $nginxCommand.Source
        $NginxRoot = Resolve-LocalPath -Name 'Detected NginxRoot' -Value (Split-Path -Parent $nginxExe) -RejectDriveRoot
        if (Test-PathOverlap -First $SoftwareRoot -Second $NginxRoot) {
            throw 'SoftwareRoot overlaps the detected NginxRoot.'
        }
    } else {
        if (-not $NginxZipUrl.StartsWith('https://nginx.org/')) {
            throw 'NginxZipUrl must use HTTPS on nginx.org.'
        }
        if ((Test-Path -LiteralPath $NginxRoot) -and
            @(Get-ChildItem -LiteralPath $NginxRoot -Force).Count -gt 0) {
            throw "NginxRoot is not empty and does not contain nginx.exe: $NginxRoot"
        }
        $downloadRoot = Join-Path ([IO.Path]::GetTempPath()) ('nginx-file-ui-{0}' -f [Guid]::NewGuid().ToString('N'))
        $zipPath = Join-Path $downloadRoot 'nginx.zip'
        $extractRoot = Join-Path $downloadRoot 'extract'
        try {
            [void](New-Item -ItemType Directory -Path $extractRoot -Force)
            if ($offline) {
                Copy-Item -LiteralPath $embeddedNginxZip -Destination $zipPath -Force
            } else {
                Invoke-WebRequest -Uri $NginxZipUrl -OutFile $zipPath -UseBasicParsing
            }
            $actualHash = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash
            if (-not $actualHash.Equals($NginxSha256, [StringComparison]::OrdinalIgnoreCase)) {
                throw "Nginx ZIP SHA-256 mismatch: expected $NginxSha256, got $actualHash."
            }
            Expand-Archive -LiteralPath $zipPath -DestinationPath $extractRoot -Force
            $distribution = Join-Path $extractRoot "nginx-$NginxVersion"
            if (-not (Test-Path -LiteralPath (Join-Path $distribution 'nginx.exe'))) {
                throw 'Verified Nginx ZIP does not contain the expected distribution directory.'
            }
            [void](New-Item -ItemType Directory -Path $NginxRoot -Force)
            Get-ChildItem -LiteralPath $distribution -Force |
                Copy-Item -Destination $NginxRoot -Recurse -Force
            $nginxInstalled = $true
        } finally {
            Remove-Item -LiteralPath $downloadRoot -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}

[void](New-Item -ItemType Directory -Path $AppRoot, $IconRoot, (Join-Path $AppRoot 'scripts'), $LogRoot -Force)
Copy-Atomic -Source (Join-Path $payloadRoot 'index.html') -Destination (Join-Path $AppRoot 'index.html')
Copy-Atomic -Source (Join-Path $payloadRoot 'styles.css') -Destination (Join-Path $AppRoot 'styles.css')
Copy-Atomic -Source (Join-Path $payloadRoot 'app.js') -Destination (Join-Path $AppRoot 'app.js')
Copy-Atomic `
    -Source $iconGeneratorSource `
    -Destination (Join-Path $AppRoot 'scripts\generate-icons-windows.ps1')

& icacls.exe $AppRoot /inheritance:r
Assert-LastExitCode 'AppRoot ACL inheritance removal'
& icacls.exe $AppRoot /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' '*S-1-5-19:(OI)(CI)RX' /T
Assert-LastExitCode 'AppRoot ACL grant'
& icacls.exe $IconRoot /grant:r '*S-1-5-19:(OI)(CI)M' /T
Assert-LastExitCode 'IconRoot ACL grant'
& icacls.exe $LogRoot /grant:r '*S-1-5-19:(OI)(CI)M' /T
Assert-LastExitCode 'LogRoot ACL grant'
& icacls.exe $SoftwareRoot /grant '*S-1-5-19:(OI)(CI)RX' /T
Assert-LastExitCode 'SoftwareRoot read ACL grant'

$configPath = Join-Path $NginxRoot 'conf\nginx.conf'
$confD = Join-Path $NginxRoot 'conf\conf.d'
[void](New-Item -ItemType Directory -Path $confD -Force)
$managedMainConfig = @'
worker_processes 1;
events { worker_connections 1024; }
http {
    include mime.types;
    default_type application/octet-stream;
    sendfile on;
    include conf.d/*.conf;
}
'@
$legacyBrokenMainConfig = @'
worker_processes 1;
events { worker_connections 1024; }
http {
    include conf/mime.types;
    default_type application/octet-stream;
    sendfile on;
    include conf/conf.d/*.conf;
}
'@
$previousMainConfig = $null
if ($nginxInstalled) {
    if (Test-Path -LiteralPath $configPath) {
        $previousMainConfig = Get-Content -LiteralPath $configPath -Raw
    }
    [IO.File]::WriteAllText($configPath, $managedMainConfig, [Text.UTF8Encoding]::new($false))
} else {
    if (-not (Test-Path -LiteralPath $configPath)) {
        throw "Existing Nginx has no configuration file: $configPath"
    }
    $mainConfig = Get-Content -LiteralPath $configPath -Raw
    $normalizedMainConfig = $mainConfig.Replace("`r`n", "`n").Replace("`r", "`n").Trim()
    $normalizedLegacyConfig = $legacyBrokenMainConfig.Replace("`r`n", "`n").Replace("`r", "`n").Trim()
    if ([String]::Equals($normalizedMainConfig, $normalizedLegacyConfig, [StringComparison]::Ordinal)) {
        $previousMainConfig = $mainConfig
        [IO.File]::WriteAllText($configPath, $managedMainConfig, [Text.UTF8Encoding]::new($false))
    } elseif ($mainConfig -notmatch '(?m)^\s*include\s+conf\.d/\*\.conf\s*;') {
        throw "Existing Nginx must include this line inside http { }: include conf.d/*.conf;"
    }
}

$appNginx = ConvertTo-NginxPath $AppRoot
$iconNginx = ConvertTo-NginxPath $IconRoot
$softwareNginx = ConvertTo-NginxPath $SoftwareRoot
$site = @"
# nginx-file-ui managed site
server {
    listen ${ListenAddress}:${ListenPort};
    server_name $ServerName;
    root "$appNginx";
    index index.html;
    charset utf-8;

    add_header Content-Security-Policy "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'" always;
    add_header Referrer-Policy "no-referrer" always;
    add_header X-Frame-Options "DENY" always;
    add_header X-Content-Type-Options "nosniff" always;

    location = / { try_files /index.html =404; }
    location ~ ^/(index\.html|styles\.css|app\.js)$ { try_files `$uri =404; }
    location /icons/ {
        alias "$iconNginx/";
        add_header Cache-Control "no-cache" always;
        add_header X-Content-Type-Options "nosniff" always;
        limit_except GET HEAD { deny all; }
    }
    location /api/ {
        alias "$softwareNginx/";
        index __autoindex_only__;
        autoindex on;
        autoindex_format json;
        types {}
        default_type application/octet-stream;
        add_header Content-Disposition "attachment" always;
        add_header Content-Security-Policy "sandbox" always;
        add_header X-Content-Type-Options "nosniff" always;
        client_max_body_size 1k;
        limit_except GET HEAD { deny all; }
    }
    location / { return 404; }
}
"@

$sitePath = Join-Path $confD 'nginx-file-ui.conf'
$candidate = Join-Path $confD ('.nginx-file-ui-{0}.conf' -f [Guid]::NewGuid().ToString('N'))
$backup = $sitePath + '.backup'
[IO.File]::WriteAllText($candidate, $site, [Text.UTF8Encoding]::new($false))
if (Test-Path -LiteralPath $sitePath) {
    Copy-Item -LiteralPath $sitePath -Destination $backup -Force
}
Copy-Item -LiteralPath $candidate -Destination $sitePath -Force
Remove-Item -LiteralPath $candidate -Force

try {
    & $nginxExe -p ($NginxRoot + '\') '-t' '-c' 'conf/nginx.conf'
    Assert-LastExitCode 'Nginx configuration test'
} catch {
    if (Test-Path -LiteralPath $backup) {
        Move-Item -LiteralPath $backup -Destination $sitePath -Force
    } else {
        Remove-Item -LiteralPath $sitePath -Force -ErrorAction SilentlyContinue
    }
    if ($null -ne $previousMainConfig) {
        [IO.File]::WriteAllText($configPath, $previousMainConfig, [Text.UTF8Encoding]::new($false))
    }
    throw
}
Remove-Item -LiteralPath $backup -Force -ErrorAction SilentlyContinue

$powerShellExe = 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe'
$iconScript = Join-Path $AppRoot 'scripts\generate-icons-windows.ps1'
$iconArguments = '-NoProfile -ExecutionPolicy Bypass -File "{0}" -SoftwareRoot "{1}" -IconRoot "{2}"' -f
    $iconScript, $SoftwareRoot, $IconRoot
$iconAction = New-ScheduledTaskAction -Execute $powerShellExe -Argument $iconArguments
$iconTrigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 1)
$iconSettings = New-ScheduledTaskSettingsSet `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 5) `
    -MultipleInstances IgnoreNew
$iconPrincipal = New-ScheduledTaskPrincipal `
    -UserId 'S-1-5-19' `
    -LogonType ServiceAccount `
    -RunLevel Limited
Register-ScheduledTask `
    -TaskName 'nginx-file-ui package icons' `
    -Action $iconAction `
    -Trigger $iconTrigger `
    -Settings $iconSettings `
    -Principal $iconPrincipal `
    -Force | Out-Null
$previousIconRun = (Get-ScheduledTaskInfo -TaskName 'nginx-file-ui package icons').LastRunTime

if ($nginxInstalled) {
    $nginxAction = New-ScheduledTaskAction `
        -Execute $nginxExe `
        -Argument ('-p "{0}\" -c conf/nginx.conf' -f $NginxRoot)
    $nginxTrigger = New-ScheduledTaskTrigger -AtStartup
    $nginxPrincipal = New-ScheduledTaskPrincipal `
        -UserId 'NT AUTHORITY\SYSTEM' `
        -LogonType ServiceAccount `
        -RunLevel Highest
    Register-ScheduledTask `
        -TaskName 'nginx-file-ui nginx' `
        -Action $nginxAction `
        -Trigger $nginxTrigger `
        -Principal $nginxPrincipal `
        -Force | Out-Null
}

if (Get-Process nginx -ErrorAction SilentlyContinue) {
    & $nginxExe -p ($NginxRoot + '\') '-s' 'reload' '-c' 'conf/nginx.conf'
    Assert-LastExitCode 'Nginx reload'
} elseif ($nginxInstalled) {
    Start-ScheduledTask -TaskName 'nginx-file-ui nginx'
} else {
    Start-Process -FilePath $nginxExe -ArgumentList @('-p', ($NginxRoot + '\'), '-c', 'conf/nginx.conf') -WorkingDirectory $NginxRoot
}

Start-ScheduledTask -TaskName 'nginx-file-ui package icons'
$iconDeadline = (Get-Date).AddMinutes(6)
do {
    Start-Sleep -Seconds 1
    $iconInfo = Get-ScheduledTaskInfo -TaskName 'nginx-file-ui package icons'
    $iconState = (Get-ScheduledTask -TaskName 'nginx-file-ui package icons').State
    if ((Get-Date) -ge $iconDeadline) {
        throw 'Icon task wait timeout.'
    }
} while ($iconInfo.LastRunTime -le $previousIconRun -or $iconState -eq 'Running')
if ($iconInfo.LastTaskResult -ne 0) {
    throw "Icon task failed with result $($iconInfo.LastTaskResult); inspect $LogRoot\icon-generator.log."
}
$deploymentSource = if ($offline) { "offline bundle $BundleRoot" } else { "$RepositoryUrl ($Branch)" }
Write-Host "nginx-file-ui deployed from $deploymentSource"
Write-Host "Software directory: $SoftwareRoot"
Write-Host "Open: http://${ListenAddress}:$ListenPort/"
