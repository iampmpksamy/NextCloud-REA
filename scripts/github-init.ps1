<#
.SYNOPSIS
  Idempotent GitHub initialization script for pmpksamy/NextCloud-REA and Project #2.
.DESCRIPTION
  Run once authenticated with `gh auth login` as `pmpksamy` (scopes: repo, project, read:org).
  Creates/reuses Milestones M01..M12, Labels, assigns Issues #1..#19, configures Project #2 fields,
  creates idempotent child roadmap issues under M02..M12, and updates the Wiki.
#>
param(
  [string]$Owner = "pmpksamy",
  [string]$Repo = "NextCloud-REA",
  [int]$ProjectNumber = 2,
  [switch]$CheckOnly
)

$ErrorActionPreference = "Stop"
$FullRepo = "$Owner/$Repo"

Write-Host "Checking GitHub CLI authentication..."
$login = gh api user --jq ".login"
$perms = gh api "repos/$FullRepo" --jq ".permissions | {admin, maintain, push}" | ConvertFrom-Json
Write-Host "Authenticated user: $login | Repo permissions: admin=$($perms.admin), push=$($perms.push)"

if (-not $perms.push -and -not $perms.admin) {
  Write-Error "Authenticated GitHub account '$login' lacks push/admin permissions on $FullRepo. Run 'gh auth login' as '$Owner' first."
}

if ($CheckOnly) {
  Write-Host "CheckOnly succeeded with write access."
  exit 0
}

# 1. Create Milestones M01..M12 idempotently
$milestonesSpec = @(
  @{ title = "M01 — Foundation and reference engineering"; desc = "Target v0.1.0: Reference inventory, architecture, monorepo, Angular/NestJS WebDAV foundation, CI & QA" },
  @{ title = "M02 — Authentication, identity and security"; desc = "Target v0.2.0: Login Flow v2, multi-account, device revocation, MFA, RBAC, workspaces" },
  @{ title = "M03 — Cloud Drive and file management"; desc = "Target v0.3.0: Uploads, chunking, move/copy/rename, sharing, trash & versions" },
  @{ title = "M04 — Windows and Linux native synchronization"; desc = "Target v0.4.0: Tauri 2 + Rust sync worker, SQLite journal, filesystem watcher" },
  @{ title = "M05 — Android, iOS and tablets"; desc = "Target v0.5.0: Capacitor apps, adaptive tablet UI, OS-compliant background sync" },
  @{ title = "M06 — Productivity, Office and media"; desc = "Target v0.6.0: Collabora/ONLYOFFICE, CalDAV, CardDAV, Mail, Notes, Photos, Boards" },
  @{ title = "M07 — Talk and collaboration"; desc = "Target v0.7.0: Messaging, WebRTC voice/video calls, TURN/STUN, notifications" },
  @{ title = "M08 — Personal and business AI assistant"; desc = "Target v0.8.0: Ollama + external AI gateway, permission-aware pgvector RAG, approval gates" },
  @{ title = "M09 — App ecosystem and automation"; desc = "Target v0.9.0: App registry, manifests, scopes, webhooks, workflow automation, MCP" },
  @{ title = "M10 — Self-hosted administration and NAS integration"; desc = "Target v0.10.0: Self-hosted setup wizard, NAS mounts, backups, upgrades & rollback" },
  @{ title = "M11 — Independent server architecture and migration"; desc = "Target v0.11.0: Architecture decision gate for standalone PostgreSQL/blob server & migration" },
  @{ title = "M12 — Production release and distribution"; desc = "Target v1.0.0: Security audit, code signing, store packages, Docker images" }
)

$existingMilestones = gh api "repos/$FullRepo/milestones?state=all&per_page=100" | ConvertFrom-Json
$milestoneMap = @{}
foreach ($m in $existingMilestones) { $milestoneMap[$m.title] = $m.number }

foreach ($spec in $milestonesSpec) {
  if (-not $milestoneMap.ContainsKey($spec.title)) {
    $created = gh api -X POST "repos/$FullRepo/milestones" -f title="$($spec.title)" -f description="$($spec.desc)" | ConvertFrom-Json
    $milestoneMap[$spec.title] = $created.number
    Write-Host "Created milestone #$($created.number): $($spec.title)"
  } else {
    Write-Host "Reusing milestone #$($milestoneMap[$spec.title]): $($spec.title)"
  }
}

# 2. Assign Epics #1..#12 and Tasks #13..#19 using ACTUAL milestone numbers
for ($i = 1; $i -le 12; $i++) {
  $mTitle = $milestonesSpec[$i - 1].title
  $mNum = $milestoneMap[$mTitle]
  gh api -X PATCH "repos/$FullRepo/issues/$i" -F milestone=$mNum | Out-Null
  Write-Host "Assigned epic #$i -> milestone #$mNum ($mTitle)"
}
$m01Num = $milestoneMap[$milestonesSpec[0].title]
for ($i = 13; $i -le 19; $i++) {
  gh api -X PATCH "repos/$FullRepo/issues/$i" -F milestone=$m01Num | Out-Null
  Write-Host "Assigned M01 task #$i -> milestone #$m01Num"
}

# 3. Create standard labels idempotently
$labels = @(
  @{ name = "type:task"; color = "1d76db"; desc = "Engineering development task" },
  @{ name = "type:feature"; color = "0e8a16"; desc = "Product feature" },
  @{ name = "type:bug"; color = "d73a4a"; desc = "Confirmed reproducible defect" },
  @{ name = "type:research"; color = "5319e7"; desc = "Reference research or ADR spike" },
  @{ name = "type:security"; color = "b60205"; desc = "Security control or hardening" },
  @{ name = "type:testing"; color = "fbca04"; desc = "Automated tests or independent QA" },
  @{ name = "type:documentation"; color = "0075ca"; desc = "Architecture and user docs" },
  @{ name = "platform:web"; color = "c5def5"; desc = "Web and PWA client" },
  @{ name = "platform:windows"; color = "c5def5"; desc = "Windows native client" },
  @{ name = "platform:linux"; color = "c5def5"; desc = "Linux native client" },
  @{ name = "platform:android"; color = "c5def5"; desc = "Android client" },
  @{ name = "platform:ios"; color = "c5def5"; desc = "iOS/iPadOS client" },
  @{ name = "platform:tablet"; color = "c5def5"; desc = "Tablet adaptive layout" },
  @{ name = "platform:server"; color = "c5def5"; desc = "API gateway and infrastructure" },
  @{ name = "P0"; color = "b60205"; desc = "Critical / Data loss / Unusable" },
  @{ name = "P1"; color = "d93f0b"; desc = "High / Core functionality broken" },
  @{ name = "P2"; color = "fbca04"; desc = "Normal priority" },
  @{ name = "P3"; color = "0e8a16"; desc = "Low / Cosmetic" }
)
$existingLabels = (gh label list -R $FullRepo --limit 200 --json name | ConvertFrom-Json).name
foreach ($l in $labels) {
  if ($existingLabels -contains $l.name) {
    gh label edit $l.name -R $FullRepo --color $l.color --description $l.desc | Out-Null
  } else {
    gh label create $l.name -R $FullRepo --color $l.color --description $l.desc | Out-Null
  }
}

# 4. Expand M02..M12 epics into idempotent child issues
$allIssues = gh issue list -R $FullRepo --state all --limit 500 --json number,title | ConvertFrom-Json
$existingTitles = @{}
foreach ($iss in $allIssues) { $existingTitles[$iss.title] = $iss.number }

$childSpecs = @(
  @{ m = 2; title = "[M02.01][TASK] Full Login Flow v2 multi-account token vault"; body = "Parent epic: #2`nAcceptance: Multi-account session switching and app password revocation verified." },
  @{ m = 2; title = "[M02.02][TASK] Personal and business workspaces with RBAC"; body = "Parent epic: #2`nAcceptance: Two-user and cross-workspace isolation tests pass." },
  @{ m = 3; title = "[M03.01][TASK] WebDAV upload, chunking and resumable transfer"; body = "Parent epic: #3`nAcceptance: Checksum-verified upload and resume against staging Nextcloud." },
  @{ m = 3; title = "[M03.02][TASK] Rename, move, copy, trash and OCS sharing"; body = "Parent epic: #3`nAcceptance: File mutation, version recovery, and share permission tests pass." },
  @{ m = 4; title = "[M04.01][TASK] Tauri 2 desktop shell and Rust SQLite sync engine"; body = "Parent epic: #4`nAcceptance: Bidirectional sync + conflict preservation verified on Windows and Linux." },
  @{ m = 5; title = "[M05.01][TASK] Capacitor Android and iOS adaptive clients"; body = "Parent epic: #5`nAcceptance: Phone/tablet layouts, secure storage, and OS-compliant background tasks." },
  @{ m = 6; title = "[M06.01][TASK] Office, CalDAV, CardDAV and media integrations"; body = "Parent epic: #6`nAcceptance: Capability-gated Office/DAV adapters save real user data." },
  @{ m = 7; title = "[M07.01][TASK] Cloud Talk messaging and WebRTC calling"; body = "Parent epic: #7`nAcceptance: Two accounts exchange messages and audio/video calls over LAN/WAN." },
  @{ m = 8; title = "[M08.01][TASK] Multi-provider AI gateway (Ollama + pgvector ACL RAG)"; body = "Parent epic: #8`nAcceptance: Permission-filtered citations and approval-gated write tools tested." },
  @{ m = 9; title = "[M09.01][TASK] Signed app manifests, workflows and restricted MCP"; body = "Parent epic: #9`nAcceptance: Untrusted manifests rejected and permission scopes enforced." },
  @{ m = 10; title = "[M10.01][TASK] Self-hosted installer wizard, backup and rollback"; body = "Parent epic: #10`nAcceptance: Clean deployment, backup restore, and upgrade rollback tested." },
  @{ m = 11; title = "[M11.01][TASK] Independent storage architecture gate and migration spike"; body = "Parent epic: #11`nAcceptance: Formal ADR evaluation and non-destructive migration integrity verification." },
  @{ m = 12; title = "[M12.01][TASK] Production security audit, signing and release checklist"; body = "Parent epic: #12`nAcceptance: Zero open P0/P1 bugs and signed multi-platform release artifacts." }
)

foreach ($cs in $childSpecs) {
  if (-not $existingTitles.ContainsKey($cs.title)) {
    $mTitle = $milestonesSpec[$cs.m - 1].title
    $mNum = $milestoneMap[$mTitle]
    $url = gh issue create -R $FullRepo --title $cs.title --body $cs.body --label "type:task" --milestone $mTitle
    Write-Host "Created child issue: $url"
  }
}

# 5. Add issues to GitHub Project #2 and configure fields
Write-Host "Configuring GitHub Project #$ProjectNumber..."
$projFields = gh project field-list $ProjectNumber --owner $Owner --format json | ConvertFrom-Json
$existingFieldNames = $projFields.fields.name

$neededFields = @(
  @{ name = "Milestone"; type = "TEXT" },
  @{ name = "Priority"; type = "SINGLE_SELECT"; opts = "P0,P1,P2,P3" },
  @{ name = "Issue type"; type = "SINGLE_SELECT"; opts = "Task,Feature,Bug,Research,Security,Testing,Documentation" },
  @{ name = "Platform"; type = "SINGLE_SELECT"; opts = "Web,Windows,Linux,Android,iOS,Tablet,Server" },
  @{ name = "Module"; type = "SINGLE_SELECT"; opts = "auth,files,sync,talk,office,ai,admin,apps,security,foundation" },
  @{ name = "Target release"; type = "TEXT" }
)
foreach ($f in $neededFields) {
  if ($existingFieldNames -notcontains $f.name) {
    if ($f.type -eq "SINGLE_SELECT") {
      gh project field-create $ProjectNumber --owner $Owner --name $f.name --data-type SINGLE_SELECT --single-select-options $f.opts | Out-Null
    } else {
      gh project field-create $ProjectNumber --owner $Owner --name $f.name --data-type TEXT | Out-Null
    }
  }
}

$updatedIssues = gh issue list -R $FullRepo --state all --limit 500 --json url | ConvertFrom-Json
foreach ($iss in $updatedIssues) {
  gh project item-add $ProjectNumber --owner $Owner --url $iss.url 2>$null | Out-Null
}
gh project link $ProjectNumber --owner $Owner --repo $FullRepo 2>$null | Out-Null

Write-Host "Note: gh project CLI cannot create custom views via API; configure Status single-select options (Backlog, Ready, In Progress, Testing, Bug Fix, Review, Blocked, Done) and the 7 Project Views (Master Roadmap, Development Board, Tasks, Bug Tracker, Platform Matrix, Testing and QA, Release Tracker) in the GitHub Project #2 web UI."
Write-Host "Done."
