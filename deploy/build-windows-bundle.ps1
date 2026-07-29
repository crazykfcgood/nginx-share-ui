#requires -Version 5.1
[CmdletBinding()]
param(
    [string]$RepositoryRoot = (Split-Path -Parent $PSScriptRoot),
    [string]$OutputPath,
    [string]$NginxZipPath,
    [string]$NginxVersion = '1.31.3',
    [string]$NginxZipUrl = 'https://nginx.org/download/nginx-1.31.3.zip',
    [string]$NginxSha256 = '934a8fedd91646a4d7c51079ac9b71397d1caf7a6aeb81ccfd361250c04ace2c'
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2

$RepositoryRoot = [IO.Path]::GetFullPath($RepositoryRoot)
if (-not $OutputPath) {
    $OutputPath = Join-Path $RepositoryRoot 'dist\nginx-file-ui-windows-bundle.zip'
}
$OutputPath = [IO.Path]::GetFullPath($OutputPath)
if ([IO.Path]::GetExtension($OutputPath) -ne '.zip') {
    throw 'OutputPath must end in .zip.'
}
if (-not $NginxZipUrl.StartsWith('https://nginx.org/')) {
    throw 'NginxZipUrl must use HTTPS on nginx.org.'
}

$requiredSources = @(
    [pscustomobject]@{ source = 'deploy/deploy-windows.ps1'; destination = 'deploy-windows.ps1' },
    [pscustomobject]@{ source = 'deploy/WINDOWS-OFFLINE-DEPLOYMENT.md'; destination = 'WINDOWS-OFFLINE-DEPLOYMENT.md' },
    [pscustomobject]@{ source = 'index.html'; destination = 'app/index.html' },
    [pscustomobject]@{ source = 'styles.css'; destination = 'app/styles.css' },
    [pscustomobject]@{ source = 'app.js'; destination = 'app/app.js' },
    [pscustomobject]@{ source = 'scripts/generate-icons-windows.ps1'; destination = 'app/generate-icons-windows.ps1' }
)
# Default official package destination: packages/nginx-1.31.3.zip
$nginxRelativePath = "packages/nginx-$NginxVersion.zip"
$temporaryRoot = Join-Path ([IO.Path]::GetTempPath()) ('nginx-file-ui-bundle-{0}' -f [Guid]::NewGuid().ToString('N'))
$stagingRoot = Join-Path $temporaryRoot 'staging'

try {
    [void](New-Item -ItemType Directory -Path $stagingRoot -Force)
    foreach ($mapping in $requiredSources) {
        $source = Join-Path $RepositoryRoot ($mapping.source.Replace('/', '\'))
        if (-not (Test-Path -LiteralPath $source -PathType Leaf)) {
            throw "Required project file is missing: $($mapping.source)"
        }
        $destination = Join-Path $stagingRoot ($mapping.destination.Replace('/', '\'))
        [void](New-Item -ItemType Directory -Path (Split-Path -Parent $destination) -Force)
        Copy-Item -LiteralPath $source -Destination $destination -Force
    }

    if ($NginxZipPath) {
        $officialZip = [IO.Path]::GetFullPath($NginxZipPath)
        if (-not (Test-Path -LiteralPath $officialZip -PathType Leaf)) {
            throw "NginxZipPath does not exist: $officialZip"
        }
    } else {
        $officialZip = Join-Path $temporaryRoot "nginx-$NginxVersion.zip"
        Invoke-WebRequest -Uri $NginxZipUrl -OutFile $officialZip -UseBasicParsing
    }

    $actualNginxHash = (Get-FileHash -LiteralPath $officialZip -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actualNginxHash -ne $NginxSha256.ToLowerInvariant()) {
        throw "Nginx ZIP SHA-256 mismatch: expected $NginxSha256, got $actualNginxHash."
    }
    $stagedNginx = Join-Path $stagingRoot ($nginxRelativePath.Replace('/', '\'))
    [void](New-Item -ItemType Directory -Path (Split-Path -Parent $stagedNginx) -Force)
    Copy-Item -LiteralPath $officialZip -Destination $stagedNginx -Force

    $manifestPaths = @($requiredSources.destination) + @($nginxRelativePath)
    $manifestFiles = @(
        foreach ($relativePath in ($manifestPaths | Sort-Object)) {
            $stagedFile = Join-Path $stagingRoot ($relativePath.Replace('/', '\'))
            [ordered]@{
                path = $relativePath
                sha256 = (Get-FileHash -LiteralPath $stagedFile -Algorithm SHA256).Hash.ToLowerInvariant()
            }
        }
    )
    $manifest = [ordered]@{
        formatVersion = 1
        nginx = [ordered]@{
            version = $NginxVersion
            path = $nginxRelativePath
            url = $NginxZipUrl
            sha256 = $actualNginxHash
        }
        files = $manifestFiles
    }
    $manifestJson = $manifest | ConvertTo-Json -Depth 5
    [IO.File]::WriteAllText(
        (Join-Path $stagingRoot 'manifest.json'),
        $manifestJson,
        [Text.UTF8Encoding]::new($false)
    )

    $outputDirectory = Split-Path -Parent $OutputPath
    [void](New-Item -ItemType Directory -Path $outputDirectory -Force)
    Remove-Item -LiteralPath $OutputPath -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath ($OutputPath + '.sha256') -Force -ErrorAction SilentlyContinue
    Compress-Archive -Path (Join-Path $stagingRoot '*') -DestinationPath $OutputPath -CompressionLevel Optimal

    $bundleHash = (Get-FileHash -LiteralPath $OutputPath -Algorithm SHA256).Hash.ToLowerInvariant()
    $sidecar = '{0}  {1}' -f $bundleHash, (Split-Path -Leaf $OutputPath)
    [IO.File]::WriteAllText(
        ($OutputPath + '.sha256'),
        $sidecar + [Environment]::NewLine,
        [Text.UTF8Encoding]::new($false)
    )
    Write-Host "Created $OutputPath"
    Write-Host "Created $OutputPath.sha256"
} finally {
    Remove-Item -LiteralPath $temporaryRoot -Recurse -Force -ErrorAction SilentlyContinue
}
