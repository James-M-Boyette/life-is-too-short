[CmdletBinding()]
param(
    [Parameter(Mandatory = $true, ParameterSetName = 'Export')]
    [ValidatePattern('^[a-z0-9]{20}$')]
    [string]$ExpectedProjectRef,

    [Parameter(Mandatory = $true, ParameterSetName = 'Validate')]
    [string]$ValidateDumpPath,

    [Parameter(Mandatory = $true, ParameterSetName = 'Verify')]
    [string]$VerifyBackupDirectory,

    [string]$BackupRoot = 'D:\Coding - Code Files\+_DATA_BACKUPS\LifeIsTooShort'
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Get-CheckedMigrationManifest {
    $migrationDirectory = Join-Path $PSScriptRoot '..\supabase\migrations'
    $migrations = @(Get-ChildItem -LiteralPath $migrationDirectory -Filter '*.sql' -File |
        Where-Object { $_.Name -ne '20261109060000_add_private_task_broadcast.sql' } |
        Sort-Object Name)

    if ($migrations.Count -lt 2) {
        throw 'The checked-in migration manifest is unavailable.'
    }

    $rows = foreach ($migration in $migrations) {
        $hash = (Get-FileHash -LiteralPath $migration.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
        [pscustomobject]@{
            name = $migration.Name
            sha256 = $hash
        }
    }

    $canonical = ($rows | ForEach-Object { "$($_.name):$($_.sha256)" }) -join "`n"
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($canonical)
    $sha256 = [System.Security.Cryptography.SHA256]::Create()
    try {
        $manifestHash = ([BitConverter]::ToString($sha256.ComputeHash($bytes))).Replace('-', '').ToLowerInvariant()
    }
    finally {
        $sha256.Dispose()
    }

    return [pscustomobject]@{
        files = @($rows)
        sha256 = $manifestHash
    }
}

function Get-DataDumpCoverage([string]$Path) {
    $tables = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal)
    $completed = $false
    $reader = [System.IO.StreamReader]::new($Path)

    try {
        while (($line = $reader.ReadLine()) -ne $null) {
            if ($line -match '^COPY\s+"?([A-Za-z0-9_]+)"?\."?([A-Za-z0-9_]+)"?\s*\(') {
                [void]$tables.Add("$($Matches[1]).$($Matches[2])")
            }

            if ($line -match '^--\s+PostgreSQL database dump complete\s*$') {
                $completed = $true
            }
        }
    }
    finally {
        $reader.Dispose()
    }

    return [pscustomobject]@{
        tables = @($tables | Sort-Object)
        completed = $completed
    }
}

function Assert-DataDumpCoverage($Coverage) {
    $baseTables = @(
        'public.projects',
        'public.tasks',
        'project_hierarchy_private.account_guards'
    )
    $recurrenceTables = @(
        'public.recurring_series',
        'public.recurring_rule_versions',
        'recurrence_private.action_receipts',
        'recurrence_private.completion_restart_origins',
        'recurrence_private.generation_progress',
        'recurrence_private.reconciliation_budgets',
        'recurrence_private.reconciliation_turns'
    )
    $allowedTables = @($baseTables + $recurrenceTables | Sort-Object -Unique)
    $foundTables = @($Coverage.tables)

    if (!$Coverage.completed) {
        throw 'The data export is missing PostgreSQL completion evidence.'
    }

    $missingBase = @($baseTables | Where-Object { $_ -notin $foundTables })
    if ($missingBase.Count -gt 0) {
        throw "The data export is missing required application tables: $($missingBase -join ', ')."
    }

    $foundRecurrence = @($recurrenceTables | Where-Object { $_ -in $foundTables })
    if ($foundRecurrence.Count -gt 0 -and $foundRecurrence.Count -ne $recurrenceTables.Count) {
        $missingRecurrence = @($recurrenceTables | Where-Object { $_ -notin $foundTables })
        throw "The recurrence schema is partial; missing: $($missingRecurrence -join ', ')."
    }

    $unexpected = @($foundTables | Where-Object { $_ -notin $allowedTables })
    if ($unexpected.Count -gt 0) {
        throw "The backup table allowlist needs review for: $($unexpected -join ', ')."
    }

    return [pscustomobject]@{
        mode = if ($foundRecurrence.Count -eq $recurrenceTables.Count) { 'recurrence-enabled' } else { 'pre-recurrence' }
        tables = $foundTables
        emptyTablesIncluded = $true
        emptyTableEvidence = 'COPY section headers are validated, including zero-row tables.'
    }
}

function Get-RepositoryVersion {
    $version = & git -C (Join-Path $PSScriptRoot '..') rev-parse HEAD 2>$null
    if ($LASTEXITCODE -ne 0 -or $version -notmatch '^[a-f0-9]{40}$') {
        throw 'A clean source commit could not be identified for the backup manifest.'
    }

    return $version.Trim()
}

if ($PSCmdlet.ParameterSetName -eq 'Verify') {
    $manifestPath = Join-Path $VerifyBackupDirectory 'backup-manifest.json'
    if (!(Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
        throw 'A completed backup manifest is required.'
    }

    $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
    if (($manifest.manifestVersion -ne 1) -or ($manifest.status -cne 'complete_validated') -or ($manifest.databaseDump.file -cne 'application-data.sql')) {
        throw 'The manifest is incomplete, failed, unsupported, or names an unexpected dump file.'
    }

    $dumpPath = Join-Path $VerifyBackupDirectory $manifest.databaseDump.file
    if (!(Test-Path -LiteralPath $dumpPath -PathType Leaf)) {
        throw 'The manifest dump file is missing.'
    }

    $dumpInfo = Get-Item -LiteralPath $dumpPath
    $dumpHash = (Get-FileHash -LiteralPath $dumpPath -Algorithm SHA256).Hash.ToLowerInvariant()
    if (($dumpInfo.Length -ne [long]$manifest.databaseDump.bytes) -or ($dumpHash -cne [string]$manifest.databaseDump.sha256)) {
        throw 'The dump size or SHA-256 does not match its manifest.'
    }

    $coverage = Get-DataDumpCoverage $dumpPath
    $schemaCoverage = Assert-DataDumpCoverage $coverage
    $expectedTables = @($manifest.schemaCoverage.tables | Sort-Object)
    $actualTables = @($schemaCoverage.tables | Sort-Object)
    if (($manifest.databaseDump.postgresCompletionMarker -ne $true) -or ($manifest.schemaCoverage.mode -cne $schemaCoverage.mode) -or (($expectedTables -join ',') -cne ($actualTables -join ','))) {
        throw 'The dump no longer matches the manifest schema/completion evidence.'
    }

    Write-Host 'Backup verification passed: manifest, size, SHA-256, table coverage, and completion marker.'
    return
}

if ($PSCmdlet.ParameterSetName -eq 'Validate') {
    if (!(Test-Path -LiteralPath $ValidateDumpPath -PathType Leaf)) {
        throw 'The requested synthetic dump file does not exist.'
    }

    $coverage = Get-DataDumpCoverage (Resolve-Path -LiteralPath $ValidateDumpPath).Path
    $schemaCoverage = Assert-DataDumpCoverage $coverage
    $schemaCoverage | ConvertTo-Json -Depth 5
    return
}

$repositoryRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$linkedProjectRefPath = Join-Path $repositoryRoot 'supabase\.temp\project-ref'

if (!(Test-Path -LiteralPath $linkedProjectRefPath -PathType Leaf)) {
    throw 'No Supabase project link exists. Link the intended project, then restart and verify this command.'
}

$linkedProjectRef = (Get-Content -LiteralPath $linkedProjectRefPath -Raw).Trim()
if ($linkedProjectRef -cne $ExpectedProjectRef) {
    throw 'The linked project does not match -ExpectedProjectRef; no export was started.'
}

if ([Console]::IsInputRedirected) {
    throw 'Interactive target confirmation is required; no export was started.'
}

$typedProjectRef = Read-Host "Verify the Supabase Dashboard project ref, then type $ExpectedProjectRef to confirm"
if ($typedProjectRef -cne $ExpectedProjectRef) {
    throw 'Target confirmation did not match; no export was started.'
}

$migrationManifest = Get-CheckedMigrationManifest
$sourceCommit = Get-RepositoryVersion
$timestamp = [DateTimeOffset]::UtcNow.ToString('yyyyMMdd-HHmmss')
$uniqueId = [guid]::NewGuid().ToString('N')
$partialDirectory = Join-Path $BackupRoot ".partial-$timestamp-$uniqueId"
$completedDirectory = Join-Path $BackupRoot "app-data-$timestamp-$uniqueId"
$partialFile = Join-Path $partialDirectory 'application-data.sql'

New-Item -ItemType Directory -Path $partialDirectory -ErrorAction Stop | Out-Null

try {
    $cliVersion = (& pnpm exec supabase --version 2>&1 | Out-String).Trim()
    if ($LASTEXITCODE -ne 0 -or $cliVersion -notmatch '^2\.120\.0(?:\s|$)') {
        throw 'The locked Supabase CLI 2.120.0 could not be verified; no dump was attempted.'
    }

    $linkedProjectRef = (Get-Content -LiteralPath $linkedProjectRefPath -Raw).Trim()
    if ($linkedProjectRef -cne $ExpectedProjectRef) {
        throw 'The linked project changed after confirmation; no export was started.'
    }

    $dumpOutput = & pnpm exec supabase db dump `
        --linked `
        --data-only `
        --schema 'public,project_hierarchy_private,recurrence_private' `
        --use-copy `
        --file $partialFile 2>&1
    $dumpExitCode = $LASTEXITCODE
    if ($dumpExitCode -ne 0) {
        throw 'Supabase data export failed. The output remains marked partial and must not be restored.'
    }

    $linkedProjectRef = (Get-Content -LiteralPath $linkedProjectRefPath -Raw).Trim()
    if ($linkedProjectRef -cne $ExpectedProjectRef) {
        throw 'The linked project changed during export; the artifact is retained as partial and must not be restored.'
    }

    if (!(Test-Path -LiteralPath $partialFile -PathType Leaf) -or (Get-Item -LiteralPath $partialFile).Length -le 0) {
        throw 'The data export is missing or empty.'
    }

    $coverage = Get-DataDumpCoverage $partialFile
    $schemaCoverage = Assert-DataDumpCoverage $coverage
    $fileInfo = Get-Item -LiteralPath $partialFile
    $dumpHash = (Get-FileHash -LiteralPath $partialFile -Algorithm SHA256).Hash.ToLowerInvariant()
    $manifest = [ordered]@{
        manifestVersion = 1
        status = 'complete_validated'
        createdAtUtc = [DateTimeOffset]::UtcNow.ToString('o')
        target = [ordered]@{
            projectRef = $ExpectedProjectRef
            linkedRefMatched = $true
            interactiveConfirmationMatched = $true
        }
        source = [ordered]@{
            commit = $sourceCommit
            migrationManifestSha256 = $migrationManifest.sha256
            migrations = $migrationManifest.files
            supabaseCliVersion = $cliVersion
        }
        schemaCoverage = $schemaCoverage
        databaseDump = [ordered]@{
            file = 'application-data.sql'
            format = 'plain SQL, data-only, COPY'
            bytes = $fileInfo.Length
            sha256 = $dumpHash
            postgresCompletionMarker = $true
        }
        excludedManagedState = @('auth', 'storage objects and file bytes', 'project settings', 'Cron jobs and secrets')
        validation = [ordered]@{
            targetPreflight = 'passed'
            exportExitCode = 0
            requiredTables = 'passed'
            schemaModeComplete = 'passed'
            unexpectedTables = 'none'
            fileNonEmpty = 'passed'
            completionMarker = 'passed'
            sha256 = 'recorded'
            restoreRehearsal = 'not performed by this command'
        }
    }

    $manifestPath = Join-Path $partialDirectory 'backup-manifest.json'
    $manifest | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $manifestPath -Encoding UTF8
    Move-Item -LiteralPath $partialDirectory -Destination $completedDirectory -ErrorAction Stop

    Write-Host "Validated application data backup created: $completedDirectory"
    Get-Item -LiteralPath (Join-Path $completedDirectory 'application-data.sql') |
        Select-Object Name, Length, LastWriteTimeUtc
    Write-Host 'The manifest records hashes and schema coverage; it does not encrypt the dump.'
}
catch {
    $failureManifest = [ordered]@{
        manifestVersion = 1
        status = 'failed_or_partial'
        createdAtUtc = [DateTimeOffset]::UtcNow.ToString('o')
        targetPreflightMatched = $true
        error = $_.Exception.Message
        restorePermitted = $false
    }

    $failureManifest | ConvertTo-Json -Depth 5 | Set-Content `
        -LiteralPath (Join-Path $partialDirectory 'backup-manifest.failed.json') -Encoding UTF8
    throw
}
