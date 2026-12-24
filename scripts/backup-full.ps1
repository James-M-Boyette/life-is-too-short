[CmdletBinding()]
param(
    [Parameter(ParameterSetName = 'Verify', Mandatory = $true)]
    [string]$VerifyDirectory,
    [Parameter(ParameterSetName = 'Create')]
    [string]$BackupRoot = 'D:\Coding - Code Files\+_DATA_BACKUPS\LifeIsTooShort'
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$script:RepositoryRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
. (Join-Path $PSScriptRoot 'backup-contract.ps1')

function Write-Stage([string]$Text) { Write-Host "[backup] $Text" }

function New-NativeProcessStartInfo([string]$FilePath, [string[]]$Arguments) {
    $command = Get-Command -Name $FilePath -ErrorAction Stop | Select-Object -First 1
    if (!$command.Source) { throw "Required native command '$FilePath' did not resolve to a file." }
    $start = [System.Diagnostics.ProcessStartInfo]::new()
    $start.WorkingDirectory = $script:RepositoryRoot
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true

    $extension = [System.IO.Path]::GetExtension([string]$command.Source).ToLowerInvariant()
    if ($extension -in @('.ps1', '.cmd', '.bat')) {
        $payloadJson = ConvertTo-Json -InputObject ([ordered]@{ commandPath = [string]$command.Source; arguments = @($Arguments) }) -Compress -Depth 4
        $payloadBase64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($payloadJson))
        $shimRunner = @"
`$ErrorActionPreference = 'Continue'
`$PSNativeCommandUseErrorActionPreference = `$false
`$payload = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('$payloadBase64')) | ConvertFrom-Json
`$global:LASTEXITCODE = 0
`$processOutput = @()
`$processExitCode = 1
try {
    `$shimArguments = @(`$payload.arguments)
    `$processOutput = @(& `$payload.commandPath @shimArguments 2>`$null)
    if (`$null -eq `$global:LASTEXITCODE) { `$processExitCode = 0 } else { `$processExitCode = [int]`$global:LASTEXITCODE }
}
catch { `$processExitCode = 1 }
foreach (`$line in `$processOutput) { [Console]::Out.WriteLine([string]`$line) }
exit `$processExitCode
"@
        $encodedRunner = [Convert]::ToBase64String([System.Text.Encoding]::Unicode.GetBytes($shimRunner))
        $start.FileName = (Get-Process -Id $PID -ErrorAction Stop).Path
        [void]$start.ArgumentList.Add('-NoProfile')
        [void]$start.ArgumentList.Add('-EncodedCommand')
        [void]$start.ArgumentList.Add($encodedRunner)
        return $start
    }

    $start.FileName = [string]$command.Source
    foreach ($argument in $Arguments) { [void]$start.ArgumentList.Add([string]$argument) }
    return $start
}

function Protect-BackupDirectory([string]$Path) {
    $directory = Get-Item -LiteralPath $Path -ErrorAction Stop
    $acl = Get-Acl -LiteralPath $Path -ErrorAction Stop
    $acl.SetAccessRuleProtection($true, $false)
    $currentSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
    if ($null -eq $currentSid) { throw 'Cannot identify the current Windows account.' }
    $inheritance = [System.Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [System.Security.AccessControl.InheritanceFlags]::ObjectInherit
    $propagation = [System.Security.AccessControl.PropagationFlags]::None
    $allow = [System.Security.AccessControl.AccessControlType]::Allow
    foreach ($sid in @($currentSid, [System.Security.Principal.SecurityIdentifier]::new('S-1-5-18'))) {
        $rule = [System.Security.AccessControl.FileSystemAccessRule]::new($sid, [System.Security.AccessControl.FileSystemRights]::FullControl, $inheritance, $propagation, $allow)
        [void]$acl.AddAccessRule($rule)
    }
    Assert-BackupInheritanceRules @($acl.Access | Where-Object { $_.AccessControlType -eq [System.Security.AccessControl.AccessControlType]::Allow }) $currentSid.Value
    Set-Acl -LiteralPath $directory.FullName -AclObject $acl -ErrorAction Stop
    Assert-ProtectedBackupAcl $directory.FullName $true
}

function Assert-ProtectedBackupAcl([string]$Path, [bool]$RootAcl = $false) {
    $acl = Get-Acl -LiteralPath $Path -ErrorAction Stop
    if ($RootAcl -and !$acl.AreAccessRulesProtected) { throw 'The destination filesystem did not retain the protected root ACL; export stopped.' }
    $currentSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $expectedSids = @($currentSid, 'S-1-5-18')
    Assert-BackupAllowEntries @($acl.Access | Where-Object { $_.AccessControlType -eq [System.Security.AccessControl.AccessControlType]::Allow }) $expectedSids
}

function Assert-BackupAllowEntries([object[]]$AllowRules, [string[]]$ExpectedSids) {
    $grantedSids = [System.Collections.Generic.List[string]]::new()
    foreach ($rule in $AllowRules) {
        try { $sid = $rule.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value }
        catch { throw 'A destination ACL entry could not be verified; export stopped.' }
        if ($sid -notin $ExpectedSids -or $rule.FileSystemRights -ne [System.Security.AccessControl.FileSystemRights]::FullControl) {
            throw 'The destination ACL contains an unexpected or partial allow entry; export stopped.'
        }
        if ($sid -notin $grantedSids) { $grantedSids.Add($sid) }
    }
    if (@($ExpectedSids | Where-Object { $_ -notin $grantedSids }).Count -gt 0) {
        throw 'The destination ACL does not grant FullControl to the current account and SYSTEM; export stopped.'
    }
}

function Assert-BackupInheritanceRules([object[]]$AllowRules, [string]$CurrentSid) {
    $expectedSids = @($CurrentSid, 'S-1-5-18')
    $requiredFlags = [System.Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [System.Security.AccessControl.InheritanceFlags]::ObjectInherit
    foreach ($expectedSid in $expectedSids) {
        $matchingRules = @($AllowRules | Where-Object {
            try { $_.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value -ceq $expectedSid } catch { $false }
        })
        if (!$matchingRules -or !(@($matchingRules | Where-Object { ($_.InheritanceFlags -band $requiredFlags) -eq $requiredFlags }).Count -gt 0)) {
            throw 'The root ACL does not propagate owner/SYSTEM FullControl to files and child directories; export stopped.'
        }
    }
}

function Assert-ProtectedBackupTree([string]$RootPath) {
    Assert-ProtectedBackupAcl $RootPath $true
    foreach ($item in @(Get-ChildItem -LiteralPath $RootPath -Recurse -Force -ErrorAction Stop)) {
        Assert-ProtectedBackupAcl $item.FullName $false
    }
}

function Invoke-SilentNative([string]$FilePath, [string[]]$Arguments, [int]$TimeoutSeconds = 1800) {
    try { $start = New-NativeProcessStartInfo $FilePath $Arguments }
    catch { throw "Required backup command '$FilePath' is unavailable or cannot be launched safely." }
    $process = [System.Diagnostics.Process]::new()
    $process.StartInfo = $start
    try {
        if (!$process.Start()) { throw 'launch failed' }
        $stdoutTask = $process.StandardOutput.ReadToEndAsync()
        $stderrTask = $process.StandardError.ReadToEndAsync()
        if (!$process.WaitForExit($TimeoutSeconds * 1000)) {
            try { $process.Kill($true) } catch { }
            [void]$process.WaitForExit(5000)
            throw 'timed out'
        }
        [void]$stdoutTask.GetAwaiter().GetResult()
        [void]$stderrTask.GetAwaiter().GetResult()
        if ($process.ExitCode -ne 0) { throw "exited with code $($process.ExitCode)" }
    }
    catch {
        throw "Native command failed or timed out: $FilePath. Output was suppressed."
    }
    finally { $process.Dispose() }
}

function Get-NativeStdout([string]$FilePath, [string[]]$Arguments, [int]$TimeoutSeconds = 30) {
    try { $start = New-NativeProcessStartInfo $FilePath $Arguments }
    catch { throw "Required pinned tool '$FilePath' is unavailable or cannot be launched safely." }
    $process = [System.Diagnostics.Process]::new()
    $process.StartInfo = $start
    try {
        if (!$process.Start()) { throw 'launch failed' }
        $stdoutTask = $process.StandardOutput.ReadToEndAsync()
        $stderrTask = $process.StandardError.ReadToEndAsync()
        if (!$process.WaitForExit($TimeoutSeconds * 1000)) {
            try { $process.Kill($true) } catch { }
            throw 'timed out'
        }
        $stdout = $stdoutTask.GetAwaiter().GetResult()
        [void]$stderrTask.GetAwaiter().GetResult()
        if ($process.ExitCode -ne 0) { throw 'nonzero exit' }
        return $stdout.Trim()
    }
    catch { throw "Required tool check failed for $FilePath; native output was suppressed." }
    finally { $process.Dispose() }
}

function Assert-DockerAvailable([string]$Command = 'docker') {
    try { Invoke-SilentNative $Command @('info') 30 }
    catch { throw 'Docker Desktop or its engine is unavailable. Start Docker Desktop and wait until it reports Running; no export was started.' }
}

function Get-LocalSha256([string]$Path) {
    return (Get-FileHash -LiteralPath $Path -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant()
}

function Get-VerifiedLinkedRef([string]$LinkPath, [string]$ExpectedRef = '') {
    if (!(Test-Path -LiteralPath $LinkPath -PathType Leaf)) { throw 'No local Supabase project link exists; no export was started.' }
    $linkedRef = (Get-Content -LiteralPath $LinkPath -Raw).Trim()
    if ($linkedRef -notmatch '^[a-z0-9]{20}$') { throw 'Local linked project reference is malformed; no export was started.' }
    if ($ExpectedRef -and $linkedRef -cne $ExpectedRef) { throw 'The local linked project differs from the confirmed target; export was stopped.' }
    return $linkedRef
}

function Invoke-WithExternalCredentialHelper([string]$HelperPath, [scriptblock]$Operation) {
    if (!(Test-Path -LiteralPath $HelperPath -PathType Leaf)) {
        throw 'The external DPAPI credential helper is missing. Restore %LOCALAPPDATA%\LifeIsTooShort\lits-supabase-dpapi.ps1; no export was started.'
    }
    . $HelperPath
    if (!(Get-Command Invoke-WithLitsSupabaseCredentials -CommandType Function -ErrorAction SilentlyContinue)) {
        throw 'The external DPAPI helper did not provide Invoke-WithLitsSupabaseCredentials; no export was started.'
    }
    Invoke-WithLitsSupabaseCredentials $Operation
}

function Assert-FullBackup([string]$Directory, [bool]$AllowPartial = $false) {
    $resolved = (Resolve-Path -LiteralPath $Directory -ErrorAction Stop).Path
    $leaf = Split-Path -Leaf $resolved
    if ($leaf -notlike 'full-backup-*' -and (!$AllowPartial -or $leaf -notlike '.partial-full-*')) { throw 'Only a completed full-backup-* directory can be verified.' }
    $manifestPath = Join-Path $resolved 'full-backup-manifest.json'
    $manifest = Get-Content -LiteralPath $manifestPath -Raw -ErrorAction Stop | ConvertFrom-Json
    if ($manifest.manifestVersion -ne 1 -or $manifest.status -cne 'complete_validated') { throw 'Full backup manifest is not complete and validated.' }
    $mode = [string]$manifest.schemaMode
    if ($mode -notin @('pre-recurrence', 'recurrence-installed', 'priority-installed', 'priority-customized')) { throw 'Full backup manifest schema mode is unsupported.' }
    if ([string]$manifest.projectRef -notmatch '^[a-z0-9]{20}$') { throw 'Full backup target reference is malformed.' }
    $expectedAuthExclusions = @(Get-AuthBackupExclusions)
    $expectedOperationalExclusions = @(Get-OperationalBackupExclusions $mode)
    if ((@($manifest.exclusions.auth) -join ',') -cne ($expectedAuthExclusions -join ',') -or
        (@($manifest.exclusions.operational) -join ',') -cne ($expectedOperationalExclusions -join ',')) {
        throw 'Full backup exclusion inventory does not match the reviewed central lists.'
    }
    $appName = [string]$manifest.applicationDirectory
    if ($appName -notmatch '^app-data-[0-9]{8}-[0-9]{6}-[a-f0-9]{32}$') { throw 'Application backup directory reference is invalid.' }
    $appDirectory = Join-Path $resolved $appName
    $appManifestPath = Join-Path $appDirectory 'backup-manifest.json'
    $appManifest = Get-Content -LiteralPath $appManifestPath -Raw -ErrorAction Stop | ConvertFrom-Json
    if ($appManifest.target.projectRef -cne $manifest.projectRef -or $appManifest.source.targetMigrationBaseline.mode -cne $mode) { throw 'Application and combined backup targets or schema modes do not match.' }
    if ([string]$manifest.applicationDump.file -cne 'application-data.sql' -or
        [long]$manifest.applicationDump.bytes -ne [long]$appManifest.databaseDump.bytes -or
        [string]$manifest.applicationDump.sha256 -cne [string]$appManifest.databaseDump.sha256) {
        throw 'Application dump metadata does not match its embedded validated manifest.'
    }
    if ($manifest.combinedDump.file -cne 'auth-and-app-data.sql') { throw 'Combined dump file reference is invalid.' }
    $combinedPath = Join-Path $resolved ([string]$manifest.combinedDump.file)
    if (!(Test-Path -LiteralPath $combinedPath -PathType Leaf)) { throw 'Combined dump is missing.' }
    $item = Get-Item -LiteralPath $combinedPath
    if ($item.Length -le 0 -or $item.Length -ne [long]$manifest.combinedDump.bytes -or (Get-LocalSha256 $combinedPath) -cne [string]$manifest.combinedDump.sha256) {
        throw 'Combined dump size or SHA-256 does not match its manifest.'
    }
    $coverage = Get-PlainCopyDumpCoverage $combinedPath @(Get-ExpectedCombinedTables $mode) 'Combined Auth/application dump'
    if ($coverage.copySectionCount -ne [int]$manifest.combinedDump.copySectionCount -or
        (@($coverage.observedTables) -join ',') -cne (@($manifest.combinedDump.copyTables | Sort-Object) -join ',')) {
        throw 'Combined dump COPY inventory does not match its manifest.'
    }

    Invoke-SilentNative 'powershell.exe' @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $script:RepositoryRoot 'scripts\backup-prod.ps1'),
        '-ExpectedProjectRef', [string]$manifest.projectRef, '-ExpectedSchemaMode', $mode,
        '-VerifyBackupDirectory', $appDirectory) 300
}

function Invoke-FullBackup {
    if ($PSVersionTable.PSVersion.Major -lt 7) { throw 'PowerShell 7 or later is required. Start this command with pwsh.' }
    $node = Get-NativeStdout 'node' @('--version')
    if ($node -notmatch '^v24\.') { throw 'Node.js 24 is required; no export was started.' }
    $pnpm = Get-NativeStdout 'pnpm' @('--version')
    if ($pnpm -cne '9.15.9') { throw 'Pinned pnpm 9.15.9 is required; no export was started.' }
    $supabase = Get-NativeStdout 'pnpm' @('exec', 'supabase', '--version')
    if ($supabase -notmatch '(^|\s)2\.120\.0($|\s)') { throw 'Pinned Supabase CLI 2.120.0 is required; no export was started.' }
    Write-Stage 'Checking Docker before export.'
    Assert-DockerAvailable

    $linkPath = Join-Path $script:RepositoryRoot 'supabase\.temp\project-ref'
    $linkedRef = Get-VerifiedLinkedRef $linkPath
    $helperPath = Join-Path $env:LOCALAPPDATA 'LifeIsTooShort\lits-supabase-dpapi.ps1'

    $timestamp = [DateTimeOffset]::UtcNow.ToString('yyyyMMdd-HHmmss')
    $id = [guid]::NewGuid().ToString('N')
    $partial = Join-Path $BackupRoot ".partial-full-$timestamp-$id"
    $completed = Join-Path $BackupRoot "full-backup-$timestamp-$id"
    New-Item -ItemType Directory -Path $BackupRoot -Force -ErrorAction Stop | Out-Null
    if ((Test-Path -LiteralPath $partial) -or (Test-Path -LiteralPath $completed)) { throw 'Unique backup directory collision; no export was started.' }
    New-Item -ItemType Directory -Path $partial -Force:$false -ErrorAction Stop | Out-Null
    Protect-BackupDirectory $partial
    $script:FullBackupStage = 'application export'
    try {
        Write-Stage 'Exporting application data. Verify the Dashboard project and confirm once at the prompt.'
        $appCommand = Join-Path $script:RepositoryRoot 'scripts\backup-prod.ps1'
        Invoke-WithExternalCredentialHelper $helperPath {
            & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $appCommand -ExpectedProjectRef $linkedRef -ExpectedSchemaMode auto -BackupRoot $partial
            if ($LASTEXITCODE -ne 0) { throw 'Application export command failed.' }

            $appDirectories = @(Get-ChildItem -LiteralPath $partial -Directory -Filter 'app-data-*')
            if ($appDirectories.Count -ne 1) { throw 'Application export did not create exactly one validated artifact.' }
            $appManifest = Get-Content -LiteralPath (Join-Path $appDirectories[0].FullName 'backup-manifest.json') -Raw | ConvertFrom-Json
            $mode = [string]$appManifest.source.targetMigrationBaseline.mode
            if ($mode -notin @('pre-recurrence', 'recurrence-installed', 'priority-installed', 'priority-customized')) { throw 'Application export returned an unknown schema mode.' }
            if ((Get-VerifiedLinkedRef $linkPath $linkedRef) -cne $linkedRef) { throw 'The local target link changed during export.' }

            $script:FullBackupStage = 'combined Auth/application export'
            Write-Stage 'Exporting the combined Auth/application snapshot.'
            $schemas = if ($mode -ceq 'pre-recurrence') { 'auth,public,project_hierarchy_private' } else { 'auth,public,project_hierarchy_private,recurrence_private' }
            $combinedPath = Join-Path $partial 'auth-and-app-data.sql'
            $arguments = @('exec', 'supabase', 'db', 'dump', '--linked', '--data-only', '--schema', $schemas, '--use-copy', '--file', $combinedPath, '--workdir', $script:RepositoryRoot)
            foreach ($exclude in @(Get-AuthBackupExclusions) + @(Get-OperationalBackupExclusions $mode)) { $arguments += @('--exclude', $exclude) }
            Invoke-SilentNative 'pnpm' $arguments 1800
            if ((Get-VerifiedLinkedRef $linkPath $linkedRef) -cne $linkedRef) { throw 'The local target link changed during export.' }

            $coverage = Get-PlainCopyDumpCoverage $combinedPath @(Get-ExpectedCombinedTables $mode) 'Combined Auth/application dump'
            $file = Get-Item -LiteralPath $combinedPath
            if ($file.Length -le 0) { throw 'Combined export is empty.' }
            $manifest = [ordered]@{
                manifestVersion = 1
                status = 'complete_validated'
                createdAtUtc = [DateTimeOffset]::UtcNow.ToString('o')
                projectRef = $linkedRef
                schemaMode = $mode
                applicationDirectory = $appDirectories[0].Name
                exclusions = [ordered]@{ auth = @(Get-AuthBackupExclusions); operational = @(Get-OperationalBackupExclusions $mode) }
                applicationDump = [ordered]@{ file = 'application-data.sql'; bytes = [long]$appManifest.databaseDump.bytes; sha256 = [string]$appManifest.databaseDump.sha256 }
                combinedDump = [ordered]@{ file = 'auth-and-app-data.sql'; bytes = [long]$file.Length; sha256 = Get-LocalSha256 $combinedPath; copyTables = @($coverage.observedTables); copySectionCount = $coverage.copySectionCount; completionMarker = $true }
            }
            $manifest | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath (Join-Path $partial 'full-backup-manifest.json') -Encoding UTF8
            Assert-ProtectedBackupTree $partial
            [void](Assert-FullBackup $partial $true)
        }
        Move-Item -LiteralPath $partial -Destination $completed -ErrorAction Stop
        Write-Stage "Validated full backup published: $completed"
    }
    catch {
        $completeManifest = Join-Path $partial 'full-backup-manifest.json'
        if (Test-Path -LiteralPath $completeManifest -PathType Leaf) {
            Remove-Item -LiteralPath $completeManifest -Force -ErrorAction SilentlyContinue
        }
        $failedManifest = [ordered]@{ manifestVersion = 1; status = 'failed_or_partial'; failedStage = $script:FullBackupStage; createdAtUtc = [DateTimeOffset]::UtcNow.ToString('o'); restorePermitted = $false }
        $failedManifest | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $partial 'full-backup-manifest.failed.json') -Encoding UTF8 -ErrorAction SilentlyContinue
        throw "Full backup failed during $script:FullBackupStage. No complete manifest was published; partial files remain in a protected directory for owner review."
    }
}

if ($MyInvocation.InvocationName -ne '.') {
try {
    if ($PSCmdlet.ParameterSetName -eq 'Verify') {
        [void](Assert-FullBackup $VerifyDirectory)
        Write-Stage 'Offline verification passed: app manifest, both dump hashes/sizes, exact combined COPY framing and schema mode.'
    }
    else {
        Invoke-FullBackup
    }
}
catch {
    Write-Error -Message $_.Exception.Message -ErrorAction Continue
    exit 1
}
}
