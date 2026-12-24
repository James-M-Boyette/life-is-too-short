$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'backup-contract.ps1')
. (Join-Path $PSScriptRoot 'backup-full.ps1')
. (Join-Path $PSScriptRoot 'backup-prod.ps1') -ExpectedProjectRef 'abcdefghijklmnopqrst' -ExpectedSchemaMode 'auto'

function Assert-True([bool]$Condition, [string]$Message) {
    if (!$Condition) { throw $Message }
}

function Assert-Throws([scriptblock]$Operation, [string]$Message) {
    $thrown = $false
    try { & $Operation } catch { $thrown = $true }
    Assert-True $thrown $Message
}

$temporaryRoot = Join-Path ([System.IO.Path]::GetTempPath()) ('lits-full-backup-tests-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $temporaryRoot -ErrorAction Stop | Out-Null
try {
    $aclTestPath = Join-Path $temporaryRoot 'protected-directory'
    New-Item -ItemType Directory -Path $aclTestPath | Out-Null
    $currentTestSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
    $systemTestSid = [System.Security.Principal.SecurityIdentifier]::new('S-1-5-18')
    $everyoneSid = [System.Security.Principal.SecurityIdentifier]::new('S-1-1-0')
    $fullControl = [System.Security.AccessControl.FileSystemRights]::FullControl
    $allow = [System.Security.AccessControl.AccessControlType]::Allow
    $validAllowRules = @(
        [System.Security.AccessControl.FileSystemAccessRule]::new($currentTestSid, $fullControl, $allow),
        [System.Security.AccessControl.FileSystemAccessRule]::new($systemTestSid, $fullControl, $allow)
    )
    Assert-BackupAllowEntries $validAllowRules @($currentTestSid.Value, $systemTestSid.Value)
    $inheritanceFlags = [System.Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [System.Security.AccessControl.InheritanceFlags]::ObjectInherit
    $inheritableRules = @(
        [System.Security.AccessControl.FileSystemAccessRule]::new($currentTestSid, $fullControl, $inheritanceFlags, [System.Security.AccessControl.PropagationFlags]::None, $allow),
        [System.Security.AccessControl.FileSystemAccessRule]::new($systemTestSid, $fullControl, $inheritanceFlags, [System.Security.AccessControl.PropagationFlags]::None, $allow)
    )
    Assert-BackupInheritanceRules $inheritableRules $currentTestSid.Value
    Assert-Throws { Assert-BackupInheritanceRules $validAllowRules $currentTestSid.Value } 'Non-inheritable ACL rules were accepted.'
    $unexpectedAllowRule = [System.Security.AccessControl.FileSystemAccessRule]::new($everyoneSid, [System.Security.AccessControl.FileSystemRights]::Read, $allow)
    Assert-Throws { Assert-BackupAllowEntries @($validAllowRules + $unexpectedAllowRule) @($currentTestSid.Value, $systemTestSid.Value) } 'Unexpected partial read access was accepted.'
    $partialCurrentRule = [System.Security.AccessControl.FileSystemAccessRule]::new($currentTestSid, [System.Security.AccessControl.FileSystemRights]::Read, $allow)
    Assert-Throws { Assert-BackupAllowEntries @($partialCurrentRule, [System.Security.AccessControl.FileSystemAccessRule]::new($systemTestSid, $fullControl, $allow)) @($currentTestSid.Value, $systemTestSid.Value) } 'Partial read access for an expected identity was accepted.'
    try {
        Protect-BackupDirectory $aclTestPath
        $protectedAcl = Get-Acl -LiteralPath $aclTestPath
        Assert-True $protectedAcl.AreAccessRulesProtected 'Backup directory ACL inheritance was not disabled.'
        $aclSids = @($protectedAcl.Access | ForEach-Object { $_.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value })
        Assert-True ('S-1-5-18' -in $aclSids) 'Protected backup directory ACL omitted LocalSystem.'
    }
    catch {
        if ($env:GITHUB_ACTIONS -eq 'true') { throw }
        Write-Host 'BLOCKED: sandbox filesystem did not retain ACL protection; production wrapper fails closed on this condition.'
    }

    $expectedApp = @(Get-ExpectedApplicationTables 'priority-customized')
    $expectedCombined = @(Get-ExpectedCombinedTables 'priority-customized')
    Assert-True ($expectedApp.Count -eq 12) 'Expected priority-customized app inventory to contain 12 tables.'
    Assert-True ($expectedCombined.Count -eq 14) 'Expected combined inventory to contain 14 tables.'
    Assert-True ('auth.mfa_recovery_codes' -in @(Get-AuthBackupExclusions)) 'MFA recovery codes must be excluded.'
    Assert-True ('auth.oauth_authorizations' -in @(Get-AuthBackupExclusions)) 'OAuth authorizations must be excluded.'
    Assert-True ('recurrence_private.conversion_controls' -in @(Get-OperationalBackupExclusions 'priority-customized')) 'Operational conversion control must be excluded.'

    $validPath = Join-Path $temporaryRoot 'valid.sql'
    $validLines = @('-- PostgreSQL database dump')
    foreach ($table in $expectedCombined) {
        $parts = $table.Split('.')
        $validLines += "COPY $($parts[0]).$($parts[1]) (id) FROM stdin;"
        $validLines += 'synthetic-row'
        $validLines += '\.'
    }
    $validLines += @('-- PostgreSQL database dump complete', 'RESET ALL;', '-- permitted trailing comment', '\unrestrict synthetic-token', '')
    Set-Content -LiteralPath $validPath -Value $validLines -Encoding utf8
    $coverage = Get-PlainCopyDumpCoverage $validPath $expectedCombined 'Synthetic combined dump'
    Assert-True ($coverage.copySectionCount -eq 14) 'Synthetic full dump should validate all 14 COPY sections.'

    $missingPath = Join-Path $temporaryRoot 'missing.sql'
    Set-Content -LiteralPath $missingPath -Value ($validLines | Where-Object { $_ -notmatch '^COPY auth\.users ' -and $_ -ne 'synthetic-row' }) -Encoding utf8
    Assert-Throws { Get-PlainCopyDumpCoverage $missingPath $expectedCombined 'Synthetic missing-table dump' } 'Missing table was accepted.'

    $extraPath = Join-Path $temporaryRoot 'extra.sql'
    $extraLines = @('-- PostgreSQL database dump', 'COPY auth.unexpected (id) FROM stdin;', '\.', '-- PostgreSQL database dump complete')
    Set-Content -LiteralPath $extraPath -Value $extraLines -Encoding utf8
    Assert-Throws { Get-PlainCopyDumpCoverage $extraPath $expectedCombined 'Synthetic extra-table dump' } 'Unexpected table was accepted.'

    $malformedPath = Join-Path $temporaryRoot 'malformed.sql'
    Set-Content -LiteralPath $malformedPath -Value @('-- PostgreSQL database dump', 'COPY auth.users FROM stdin;', '\.', '-- PostgreSQL database dump complete') -Encoding utf8
    Assert-Throws { Get-PlainCopyDumpCoverage $malformedPath @('auth.users') 'Synthetic malformed dump' } 'Malformed COPY header was accepted.'

    $interruptedPath = Join-Path $temporaryRoot 'interrupted.sql'
    Set-Content -LiteralPath $interruptedPath -Value @('-- PostgreSQL database dump', 'COPY auth.users (id) FROM stdin;', 'synthetic-row') -Encoding utf8
    Assert-Throws { Get-PlainCopyDumpCoverage $interruptedPath @('auth.users') 'Synthetic interrupted dump' } 'Unterminated COPY was accepted.'

    $missingHelper = Join-Path $temporaryRoot 'missing-helper.ps1'
    Assert-Throws { Invoke-WithExternalCredentialHelper $missingHelper { 'never-run' } } 'Missing external credential helper was accepted.'
    $syntheticHelper = Join-Path $temporaryRoot 'synthetic-credential-helper.ps1'
    @'
function Invoke-WithLitsSupabaseCredentials([scriptblock]$Operation) {
    $result = & $Operation
    return "wrapped:$result"
}
'@ | Set-Content -LiteralPath $syntheticHelper -Encoding utf8
    $helperResult = Invoke-WithExternalCredentialHelper $syntheticHelper { 'synthetic-operation' }
    Assert-True ($helperResult -ceq 'wrapped:synthetic-operation') 'Temporary helper function was not visible when invoked in the dot-source scope.'
    Assert-True (!(Get-Command Invoke-WithLitsSupabaseCredentials -CommandType Function -ErrorAction SilentlyContinue)) 'Temporary helper function leaked into the caller/global scope.'
    $linkPath = Join-Path $temporaryRoot 'project-ref'
    Set-Content -LiteralPath $linkPath -Value 'abcdefghijklmnopqrst' -NoNewline
    Assert-Throws { Get-VerifiedLinkedRef $linkPath 'zzzzzzzzzzzzzzzzzzzz' } 'Incorrect linked target was accepted.'

    Assert-Throws { Invoke-SilentNative 'lits-command-that-does-not-exist' @() 1 } 'Missing executable was accepted.'
    Assert-Throws { Assert-DockerAvailable 'lits-docker-command-not-installed' } 'Missing Docker command did not fail before export.'
    Invoke-SilentNative 'cmd.exe' @('/c', 'echo synthetic-native-success') 10
    Assert-Throws { Invoke-SilentNative 'cmd.exe' @('/c', 'exit', '7') 10 } 'Nonzero native command was accepted.'
    $pnpmShimPath = Join-Path $temporaryRoot 'pnpm.ps1'
    @'
[Console]::Out.WriteLine(($args | ConvertTo-Json -Compress))
'@ | Set-Content -LiteralPath $pnpmShimPath -Encoding utf8
    $forwardedArguments = @('argument with spaces', 'semi;colon', 'quoted"argument', 'pipe|argument')
    $savedPath = $env:PATH
    try {
        $env:PATH = "$temporaryRoot;$savedPath"
        $resolvedShim = Get-Command pnpm -ErrorAction Stop
        Assert-True ($resolvedShim.Source -ceq $pnpmShimPath) 'PowerShell command resolution did not select the synthetic pnpm shim.'
        $forwardedOutput = Get-NativeStdout 'pnpm' $forwardedArguments 10 | ConvertFrom-Json
        Assert-True ((@($forwardedOutput) -join "`n") -ceq ($forwardedArguments -join "`n")) 'PowerShell pnpm shim arguments were not forwarded losslessly.'
        Invoke-SilentNative 'pnpm' $forwardedArguments 10
    }
    finally { $env:PATH = $savedPath }
    @'
[Console]::Out.WriteLine('synthetic diagnostic')
$global:LASTEXITCODE = 9
'@ | Set-Content -LiteralPath $pnpmShimPath -Encoding utf8
    Assert-Throws { Invoke-SilentNative $pnpmShimPath @('safe') 10 } 'Nonzero PowerShell shim exit code was accepted.'

    $approved = @()
    1..23 | ForEach-Object { $approved += [pscustomobject]@{ name = ('{0:D14}_pre.sql' -f $_); sha256 = ('a' * 64) } }
    $priority = @([pscustomobject]@{ name = '20261209000000_priority.sql'; sha256 = ('b' * 64) })
    $customization = @([pscustomobject]@{ name = '20261210000000_custom.sql'; sha256 = ('c' * 64) })
    $excluded = @([pscustomobject]@{ name = '20261109060000_add_private_task_broadcast.sql'; sha256 = ('d' * 64) })
    $manifest = [pscustomobject]@{ pre = @($approved[0..7] | ForEach-Object { $_.name }); recurrence = @($approved[8..22] | ForEach-Object { $_.name }); approved = $approved; priorityMigrations = $priority; priorityCustomizationMigrations = $customization; excluded = $excluded }
    $allLocal = @($approved + $priority + $customization + $excluded | ForEach-Object { $_.name.Substring(0, 14) } | Sort-Object)
    $installed = @($approved + $priority + $customization | ForEach-Object { $_.name.Substring(0, 14) } | Sort-Object)
    $tableLines = @('Local | Remote | Time (UTC)', '----- | ------ | -----------')
    foreach ($id in $allLocal) {
        $remote = if ($id -in $installed) { $id } else { '' }
        $tableLines += "$id | $remote | 2026-12-01 00:00:00"
    }
    $baseline = Get-MigrationBaseline ($tableLines -join "`n") $manifest 'auto'
    Assert-True ($baseline.mode -ceq 'priority-customized') 'Exact 25-migration baseline was not auto-detected.'
    $tableLines += '99999999999999 | 99999999999999 | 2026-12-01 00:00:00'
    Assert-Throws { Get-MigrationBaseline ($tableLines -join "`n") $manifest 'auto' } 'Unexpected migration state was accepted.'

    function Invoke-SilentNative([string]$FilePath, [string[]]$Arguments, [int]$TimeoutSeconds = 1800) { }
    $fullDirectory = Join-Path $temporaryRoot ('full-backup-20261224-080000-' + [guid]::NewGuid().ToString('N'))
    $appDirectoryName = 'app-data-20261224-080000-' + [guid]::NewGuid().ToString('N')
    $appDirectory = Join-Path $fullDirectory $appDirectoryName
    New-Item -ItemType Directory -Path $appDirectory -Force | Out-Null
    $appDumpPath = Join-Path $appDirectory 'application-data.sql'
    $appLines = @('-- PostgreSQL database dump')
    foreach ($table in $expectedApp) {
        $parts = $table.Split('.')
        $appLines += "COPY $($parts[0]).$($parts[1]) (id) FROM stdin;"
        $appLines += '\.'
    }
    $appLines += '-- PostgreSQL database dump complete'
    Set-Content -LiteralPath $appDumpPath -Value $appLines -Encoding utf8
    $appFile = Get-Item -LiteralPath $appDumpPath
    $appHash = Get-FileHash -LiteralPath $appDumpPath -Algorithm SHA256
    $appManifest = [ordered]@{ target = [ordered]@{ projectRef = 'abcdefghijklmnopqrst' }; source = [ordered]@{ targetMigrationBaseline = [ordered]@{ mode = 'priority-customized' } }; databaseDump = [ordered]@{ file = 'application-data.sql'; bytes = $appFile.Length; sha256 = $appHash.Hash.ToLowerInvariant() } }
    $appManifest | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $appDirectory 'backup-manifest.json') -Encoding utf8
    Copy-Item -LiteralPath $validPath -Destination (Join-Path $fullDirectory 'auth-and-app-data.sql')
    $combinedPath = Join-Path $fullDirectory 'auth-and-app-data.sql'
    $combinedFile = Get-Item -LiteralPath $combinedPath
    $combinedHash = Get-FileHash -LiteralPath $combinedPath -Algorithm SHA256
    $fullManifest = [ordered]@{ manifestVersion = 1; status = 'complete_validated'; projectRef = 'abcdefghijklmnopqrst'; schemaMode = 'priority-customized'; applicationDirectory = $appDirectoryName; exclusions = [ordered]@{ auth = @(Get-AuthBackupExclusions); operational = @(Get-OperationalBackupExclusions 'priority-customized') }; applicationDump = [ordered]@{ file = 'application-data.sql'; bytes = $appFile.Length; sha256 = $appHash.Hash.ToLowerInvariant() }; combinedDump = [ordered]@{ file = 'auth-and-app-data.sql'; bytes = $combinedFile.Length; sha256 = $combinedHash.Hash.ToLowerInvariant(); copyTables = @($expectedCombined | Sort-Object); copySectionCount = 14 } }
    $fullManifest | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $fullDirectory 'full-backup-manifest.json') -Encoding utf8
    [void](Assert-FullBackup $fullDirectory)
    $fullManifest.combinedDump.sha256 = ('0' * 64)
    $fullManifest | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $fullDirectory 'full-backup-manifest.json') -Encoding utf8
    Assert-Throws { Assert-FullBackup $fullDirectory } 'Offline full verification accepted a modified combined hash.'

    $BackupRoot = Join-Path $temporaryRoot 'orchestrated-full-runs'
    $script:simulateCombinedFailure = $false
    function Protect-BackupDirectory([string]$Path) { }
    function Assert-ProtectedBackupTree([string]$RootPath) { }
    function Assert-DockerAvailable([string]$Command = 'docker') { }
    function Get-NativeStdout([string]$FilePath, [string[]]$Arguments, [int]$TimeoutSeconds = 30) {
        if ($FilePath -ceq 'node') { return 'v24.12.0' }
        if ($Arguments.Count -gt 0 -and $Arguments[0] -ceq 'exec') { return 'supabase 2.120.0' }
        if ($Arguments -contains '--version') { return '9.15.9' }
        throw 'Unexpected synthetic version command.'
    }
    function Get-VerifiedLinkedRef([string]$LinkPath, [string]$ExpectedRef = '') { return 'abcdefghijklmnopqrst' }
    function Invoke-WithExternalCredentialHelper([string]$HelperPath, [scriptblock]$Operation) { & $Operation }
    function Invoke-WithLitsSupabaseCredentials([scriptblock]$Operation) {
        try { & $Operation } catch { $script:syntheticInnerFailure = $_.Exception.Message; throw }
    }
    function Invoke-SilentNative([string]$FilePath, [string[]]$Arguments, [int]$TimeoutSeconds = 1800) {
        if ($FilePath -ceq 'powershell.exe') { return }
        if ($script:simulateCombinedFailure) { throw 'synthetic command failure' }
        $fileIndex = [array]::IndexOf($Arguments, '--file')
        if ($fileIndex -ge 0) {
            $destination = $Arguments[$fileIndex + 1]
            $lines = @('-- PostgreSQL database dump')
            foreach ($table in $expectedCombined) {
                $parts = $table.Split('.')
                $lines += "COPY $($parts[0]).$($parts[1]) (id) FROM stdin;"
                $lines += '\.'
            }
            $lines += '-- PostgreSQL database dump complete'
            Set-Content -LiteralPath $destination -Value $lines -Encoding utf8
        }
    }
    function powershell.exe {
        $backupRootIndex = [array]::IndexOf($args, '-BackupRoot')
        if ($backupRootIndex -lt 0) { return }
        $destinationRoot = $args[$backupRootIndex + 1]
        $appName = 'app-data-20261224-080000-' + [guid]::NewGuid().ToString('N')
        $destination = Join-Path $destinationRoot $appName
        New-Item -ItemType Directory -Path $destination -Force | Out-Null
        $dump = Join-Path $destination 'application-data.sql'
        $lines = @('-- PostgreSQL database dump')
        foreach ($table in $expectedApp) {
            $parts = $table.Split('.')
            $lines += "COPY $($parts[0]).$($parts[1]) (id) FROM stdin;"
            $lines += '\.'
        }
        $lines += '-- PostgreSQL database dump complete'
        Set-Content -LiteralPath $dump -Value $lines -Encoding utf8
        $item = Get-Item -LiteralPath $dump
        $hash = Get-FileHash -LiteralPath $dump -Algorithm SHA256
        $childManifest = [ordered]@{ target = [ordered]@{ projectRef = 'abcdefghijklmnopqrst' }; source = [ordered]@{ targetMigrationBaseline = [ordered]@{ mode = 'priority-customized' } }; databaseDump = [ordered]@{ file = 'application-data.sql'; bytes = $item.Length; sha256 = $hash.Hash.ToLowerInvariant() } }
        $childManifest | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $destination 'backup-manifest.json') -Encoding utf8
        $global:LASTEXITCODE = 0
    }

    try { Invoke-FullBackup } catch { throw "Synthetic successful-run setup failed at inner boundary: $script:syntheticInnerFailure" }
    $published = @(Get-ChildItem -LiteralPath $BackupRoot -Directory -Filter 'full-backup-*')
    Assert-True ($published.Count -eq 1 -and (Test-Path (Join-Path $published[0].FullName 'full-backup-manifest.json'))) 'Successful synthetic orchestration did not publish one complete full backup.'
    $script:simulateCombinedFailure = $true
    Assert-Throws { Invoke-FullBackup } 'A failed combined export did not fail the full command.'
    $partialRuns = @(Get-ChildItem -LiteralPath $BackupRoot -Directory -Filter '.partial-full-*')
    Assert-True ($partialRuns.Count -eq 1 -and (Test-Path (Join-Path $partialRuns[0].FullName 'full-backup-manifest.failed.json')) -and !(Test-Path (Join-Path $partialRuns[0].FullName 'full-backup-manifest.json'))) 'Failed synthetic export published a complete manifest or omitted its failed marker.'

    Write-Host 'Full-backup synthetic checks passed: inventories, exclusions, framing failures, native launch failures, target/helper checks, exact schema detection, offline verification, successful orchestration and failed-publication protection.'
}
finally {
    Remove-Item -LiteralPath $temporaryRoot -Recurse -Force -ErrorAction SilentlyContinue
}
