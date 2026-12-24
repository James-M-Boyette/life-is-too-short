function Get-ExpectedApplicationTables([string]$Mode) {
    $base = @(
        'public.projects',
        'public.tasks',
        'project_hierarchy_private.account_guards'
    )
    $recurrence = @(
        'public.recurring_series',
        'public.recurring_rule_versions',
        'recurrence_private.action_receipts',
        'recurrence_private.completion_restart_origins',
        'recurrence_private.generation_progress',
        'recurrence_private.reconciliation_budgets',
        'recurrence_private.reconciliation_turns'
    )

    switch ($Mode) {
        'pre-recurrence' { return $base }
        'recurrence-installed' { return @($base + $recurrence) }
        'priority-installed' { return @($base + $recurrence + 'public.task_priorities') }
        'priority-customized' { return @($base + $recurrence + 'public.task_priorities' + 'public.task_priority_preferences') }
        default { throw 'Unsupported backup schema mode.' }
    }
}

function Get-ExpectedCombinedTables([string]$Mode) {
    return @('auth.users', 'auth.identities') + @(Get-ExpectedApplicationTables $Mode)
}

function Get-AuthBackupExclusions {
    return @(
        'auth.audit_log_entries',
        'auth.custom_oauth_providers',
        'auth.flow_state',
        'auth.instances',
        'auth.mfa_amr_claims',
        'auth.mfa_challenges',
        'auth.mfa_factors',
        'auth.mfa_recovery_code_sets',
        'auth.mfa_recovery_codes',
        'auth.oauth_authorizations',
        'auth.oauth_client_states',
        'auth.oauth_clients',
        'auth.oauth_consents',
        'auth.one_time_tokens',
        'auth.refresh_tokens',
        'auth.saml_providers',
        'auth.saml_relay_states',
        'auth.schema_migrations',
        'auth.scim_tokens',
        'auth.scim_users',
        'auth.sessions',
        'auth.sso_domains',
        'auth.sso_providers',
        'auth.webauthn_challenges',
        'auth.webauthn_credentials'
    )
}

function Get-OperationalBackupExclusions([string]$Mode) {
    if ($Mode -ceq 'pre-recurrence') { return @() }
    return @('recurrence_private.conversion_controls')
}

function Get-PlainCopyDumpCoverage([string]$Path, [string[]]$ExpectedTables, [string]$Label = 'dump') {
    if (!(Test-Path -LiteralPath $Path -PathType Leaf)) { throw "$Label file is missing." }
    $required = @($ExpectedTables | Sort-Object -Unique)
    if ($required.Count -ne $ExpectedTables.Count -or $required.Count -eq 0) {
        throw "$Label expected table inventory is empty or contains duplicates."
    }

    $found = [System.Collections.Generic.List[string]]::new()
    $completed = $false
    $inCopy = $false
    $dumpHeaderSeen = $false
    $supabasePreambleSeen = $false
    $reader = [System.IO.StreamReader]::new($Path)
    $headerPattern = '^COPY\s+(?:"(?<schemaQuoted>[A-Za-z0-9_]+)"|(?<schemaPlain>[A-Za-z0-9_]+))\.(?:"(?<tableQuoted>[A-Za-z0-9_]+)"|(?<tablePlain>[A-Za-z0-9_]+))\s*\(\s*.+\s*\)\s+FROM\s+stdin;$'
    $footer = '-- PostgreSQL database dump complete'

    try {
        while (($line = $reader.ReadLine()) -ne $null) {
            if (!$dumpHeaderSeen) {
                if ([string]::IsNullOrWhiteSpace($line)) { continue }
                if (!$supabasePreambleSeen) {
                    if ($line -ceq '-- PostgreSQL database dump') {
                        $dumpHeaderSeen = $true
                        continue
                    }
                    if ($line -ceq 'SET session_replication_role = replica;') {
                        $supabasePreambleSeen = $true
                        continue
                    }
                    throw "$Label has an unsupported preamble before the PostgreSQL header."
                }
                if ($line -ceq '--') { continue }
                if ($line -ceq '-- PostgreSQL database dump') {
                    $dumpHeaderSeen = $true
                    continue
                }
                throw "$Label has an unsupported Supabase preamble before the PostgreSQL header."
            }

            if ($inCopy) {
                if ($line -ceq '\.') { $inCopy = $false }
                continue
            }

            if ($completed) {
                if ($line -ceq $footer) { throw "$Label contains a duplicate PostgreSQL completion marker." }
                if ([string]::IsNullOrWhiteSpace($line) -or $line -ceq 'RESET ALL;' -or
                    $line -cmatch '^\s*--' -or $line -cmatch '^\\unrestrict\s+\S+$') { continue }
                throw "$Label has unsupported content after the PostgreSQL completion marker."
            }

            if ($line -match '^\s*COPY\b') {
                if ($line -cnotmatch $headerPattern) { throw "$Label contains a malformed COPY header." }
                $schema = if ($Matches.ContainsKey('schemaQuoted') -and $Matches['schemaQuoted']) { $Matches['schemaQuoted'] } else { $Matches['schemaPlain'] }
                $table = if ($Matches.ContainsKey('tableQuoted') -and $Matches['tableQuoted']) { $Matches['tableQuoted'] } else { $Matches['tablePlain'] }
                $tableName = "$schema.$table"
                if ($tableName -notin $required) { throw "$Label contains an unexpected COPY table." }
                if ($tableName -in $found) { throw "$Label contains a duplicate COPY table section." }
                $found.Add($tableName)
                $inCopy = $true
                continue
            }

            if ($line -ceq $footer) {
                $missingAtFooter = @($required | Where-Object { $_ -notin $found })
                if ($missingAtFooter.Count -gt 0) { throw "$Label completion marker precedes required table sections." }
                $completed = $true
            }
        }
    }
    finally { $reader.Dispose() }

    if (!$dumpHeaderSeen) { throw "$Label PostgreSQL header is missing." }
    if ($inCopy) { throw "$Label ends inside an unterminated COPY section." }
    if (!$completed) { throw "$Label PostgreSQL completion marker is missing." }
    if ($found.Count -ne $required.Count) { throw "$Label does not contain exactly one section for every required table." }

    return [pscustomobject]@{
        observedTables = @($found | Sort-Object)
        copySectionCount = $found.Count
        completionMarkerAfterAllExpectedData = $true
    }
}
