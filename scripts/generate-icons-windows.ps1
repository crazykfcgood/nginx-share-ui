#requires -Version 5.1
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$SoftwareRoot,

    [Parameter(Mandatory = $true)]
    [string]$IconRoot
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$hadFailure = $false
$logPath = Join-Path $env:ProgramData 'nginx-file-ui\icon-generator.log'
$logDir = Split-Path -Parent $logPath
$MaxLogBytes = 5MB
try {
    [void](New-Item -ItemType Directory -Path $logDir -Force)
} catch {
    $hadFailure = $true
    Write-Error -Message ("Failed to create icon generator log directory '{0}': {1}" -f $logDir, $_.Exception.Message) -ErrorAction Continue
}

function Rotate-Log {
    if ((Test-Path -LiteralPath $logPath) -and
        (Get-Item -LiteralPath $logPath).Length -ge $MaxLogBytes) {
        Remove-Item -LiteralPath (Join-Path $logDir 'icon-generator.log.1') -Force -ErrorAction SilentlyContinue
        Move-Item -LiteralPath $logPath -Destination (Join-Path $logDir 'icon-generator.log.1') -Force
    }
}

function Report-Failure {
    param([string]$Message)

    $script:hadFailure = $true
    $message = '{0:o} {1}' -f [DateTime]::UtcNow, $Message
    try {
        Rotate-Log
        Add-Content -LiteralPath $logPath -Value $message -Encoding UTF8 -ErrorAction Stop
    } catch {
        Write-Error -Message ("Failed to persist icon generator error to '{0}': {1}. Original error: {2}" -f $logPath, $_.Exception.Message, $Message) -ErrorAction Continue
    }
    Write-Error -Message $Message -ErrorAction Continue
}

$sourceRoot = (Resolve-Path -LiteralPath $SoftwareRoot).ProviderPath
[void](New-Item -ItemType Directory -Path $IconRoot -Force)
$iconRoot = (Resolve-Path -LiteralPath $IconRoot).ProviderPath

$enumerationErrors = @()
$packages = @(Get-ChildItem -LiteralPath $sourceRoot -File -Recurse -ErrorAction SilentlyContinue -ErrorVariable +enumerationErrors |
    Where-Object { $_.Extension -ieq '.exe' -or $_.Extension -ieq '.msi' }
)
foreach ($enumerationError in $enumerationErrors) {
    Report-Failure ("Failed to enumerate software under '{0}': {1}" -f $sourceRoot, $enumerationError.Exception.Message)
}

foreach ($package in $packages) {
    $target = $null
    $refreshNeeded = $false
    $tempPng = $null
    $tempStreamFile = $null
    $icon = $null
    $bitmap = $null
    $installer = $null
    $database = $null
    $propertyView = $null
    $propertyRecord = $null
    $iconView = $null
    $iconParameters = $null
    $iconRecord = $null

    try {
        $relative = $package.FullName.Substring($sourceRoot.Length).TrimStart(
            [char[]]@([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar)
        )
        $target = Join-Path -Path $iconRoot -ChildPath ($relative + '.png')
        $sourceState = Get-Item -LiteralPath $package.FullName
        $sourceLength = $sourceState.Length
        $sourceLastWriteTimeUtc = $sourceState.LastWriteTimeUtc

        if ((Test-Path -LiteralPath $target) -and
            (Get-Item -LiteralPath $target).LastWriteTimeUtc -ge $sourceLastWriteTimeUtc) {
            continue
        }
        $refreshNeeded = $true

        $targetDir = Split-Path -Parent $target
        [void](New-Item -ItemType Directory -Path $targetDir -Force)
        $tempPng = Join-Path $targetDir ('.icon-{0}.png' -f [Guid]::NewGuid().ToString('N'))

        if ($package.Extension -ieq '.exe') {
            $icon = [System.Drawing.Icon]::ExtractAssociatedIcon($package.FullName)
            if (-not $icon) {
                throw 'The executable has no associated icon.'
            }
        } else {
            $installer = New-Object -ComObject WindowsInstaller.Installer
            $database = $installer.OpenDatabase($package.FullName, 0)
            $propertyView = $database.OpenView(
                "SELECT ``Value`` FROM ``Property`` WHERE ``Property`` = 'ARPPRODUCTICON'"
            )
            $propertyView.Execute()
            $propertyRecord = $propertyView.Fetch()
            if (-not $propertyRecord) {
                throw 'The MSI has no ARPPRODUCTICON property.'
            }

            $iconName = $propertyRecord.StringData(1)
            $iconView = $database.OpenView(
                "SELECT ``Data`` FROM ``Icon`` WHERE ``Name`` = ?"
            )
            $iconParameters = $installer.CreateRecord(1)
            $iconParameters.StringData(1) = $iconName
            $iconView.Execute($iconParameters)
            $iconRecord = $iconView.Fetch()
            if (-not $iconRecord) {
                throw "The MSI Icon table has no '$iconName' stream."
            }

            $stream = $iconRecord.ReadStream(1, $iconRecord.DataSize(1), 1)
            $bytes = [Array]::CreateInstance([byte], $stream.Length)
            for ($i = 0; $i -lt $stream.Length; $i++) {
                $bytes[$i] = [byte][char]$stream[$i]
            }

            if ($bytes.Length -ge 4 -and
                $bytes[0] -eq 0x00 -and $bytes[1] -eq 0x00 -and
                $bytes[2] -eq 0x01 -and $bytes[3] -eq 0x00) {
                $tempStreamFile = Join-Path $targetDir ('.icon-{0}.ico' -f [Guid]::NewGuid().ToString('N'))
                [IO.File]::WriteAllBytes($tempStreamFile, $bytes)
                $icon = [System.Drawing.Icon]::new($tempStreamFile)
            } elseif ($bytes.Length -ge 2 -and
                $bytes[0] -eq 0x4D -and $bytes[1] -eq 0x5A) {
                $tempStreamFile = Join-Path $targetDir ('.icon-{0}.exe' -f [Guid]::NewGuid().ToString('N'))
                [IO.File]::WriteAllBytes($tempStreamFile, $bytes)
                $icon = [System.Drawing.Icon]::ExtractAssociatedIcon($tempStreamFile)
                if (-not $icon) {
                    throw 'The MSI PE icon stream has no associated icon.'
                }
            } else {
                throw 'Unsupported MSI Icon.Data stream format.'
            }
        }

        $bitmap = $icon.ToBitmap()
        $bitmap.Save($tempPng, [System.Drawing.Imaging.ImageFormat]::Png)
        [IO.File]::SetLastWriteTimeUtc($tempPng, $sourceLastWriteTimeUtc)

        $currentSource = Get-Item -LiteralPath $package.FullName
        if ($currentSource.Length -ne $sourceLength -or
            $currentSource.LastWriteTimeUtc -ne $sourceLastWriteTimeUtc) {
            throw 'Source changed during icon extraction.'
        }

        if ([IO.File]::Exists($target)) {
            [IO.File]::Replace($tempPng, $target, $null)
        } else {
            [IO.File]::Move($tempPng, $target)
        }
    } catch {
        $packageError = $_
        if ($refreshNeeded -and $target) {
            try {
                if ([IO.File]::Exists($target)) {
                    Remove-Item -LiteralPath $target -Force -ErrorAction Stop
                }
            } catch {
                Report-Failure ("Failed to invalidate stale icon '{0}': {1}" -f $target, $_.Exception.Message)
            }
        }
        Report-Failure ("Failed to extract icon from '{0}': {1}" -f $package.FullName, $packageError.Exception.Message)
    } finally {
        if ($bitmap) {
            try { $bitmap.Dispose() } catch {}
        }
        if ($icon) {
            try { $icon.Dispose() } catch {}
        }
        foreach ($view in @($iconView, $propertyView)) {
            if ($view) {
                try { $view.Close() } catch {}
            }
        }
        foreach ($comObject in @($iconRecord, $iconParameters, $iconView, $propertyRecord, $propertyView, $database, $installer)) {
            if ($comObject -and [Runtime.InteropServices.Marshal]::IsComObject($comObject)) {
                try { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($comObject) } catch {}
            }
        }
        foreach ($temporaryFile in @($tempPng, $tempStreamFile)) {
            if ($temporaryFile) {
                Remove-Item -LiteralPath $temporaryFile -Force -ErrorAction SilentlyContinue
            }
        }
    }
}

if ($hadFailure) {
    exit 1
}
