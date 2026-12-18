param(
  [string]$TargetTag = "",
  [string]$Nonce = "",
  [switch]$SkipPush
)

$ErrorActionPreference = "Stop"

function Emit-Marker {
  param(
    [string]$Key,
    [string]$Value
  )
  $clean = ($Value -replace "[\r\n]+", " ").Trim()
  Write-Output ("@@FORK_SYNC_" + $Key + ":" + $clean + "@@")
}

function Finish-Sync {
  param(
    [string]$Status,
    [int]$ExitCode,
    [string]$Reason = ""
  )
  Emit-Marker "STATUS" $Status
  if ($Reason) {
    Emit-Marker "REASON" $Reason
  }
  if ($Nonce) {
    Emit-Marker "END" $Nonce
  } else {
    Emit-Marker "END" "manual"
  }
  exit $ExitCode
}

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$lockPath = Join-Path $repoRoot ".git\fork-sync-frontend.lock"
$acquiredLock = $false

try {
  Set-Location $repoRoot

  if ([string]::IsNullOrWhiteSpace($TargetTag)) {
    $candidates = @(
      (Join-Path $env:LOCALAPPDATA "Programs\t3code\T3 Code (Nightly).exe"),
      (Join-Path $env:LOCALAPPDATA "Programs\t3code\T3 Code.exe")
    )
    $exePath = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
    if (-not $exePath) {
      Finish-Sync -Status "error" -ExitCode 2 -Reason "Could not find installed T3 Code desktop executable."
    }
    $installedVersion = (Get-Item $exePath).VersionInfo.FileVersion
    if ([string]::IsNullOrWhiteSpace($installedVersion)) {
      Finish-Sync -Status "error" -ExitCode 2 -Reason "Could not read installed T3 Code version."
    }
    $TargetTag = if ($installedVersion.StartsWith("v")) { $installedVersion } else { "v$installedVersion" }
  } elseif (-not $TargetTag.StartsWith("v")) {
    $TargetTag = "v$TargetTag"
  }

  if ($TargetTag -notmatch '^v\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$') {
    Finish-Sync -Status "error" -ExitCode 2 -Reason "Invalid target tag '$TargetTag'."
  }

  Emit-Marker "TAG" $TargetTag

  if (Test-Path $lockPath) {
    $existingPidText = (Get-Content $lockPath -Raw -ErrorAction SilentlyContinue)
    $existingPid = 0
    if ([int]::TryParse(($existingPidText ?? "").Trim(), [ref]$existingPid)) {
      if (Get-Process -Id $existingPid -ErrorAction SilentlyContinue) {
        Finish-Sync -Status "busy" -ExitCode 3 -Reason "Another custom frontend sync is already running."
      }
    }
    Remove-Item $lockPath -Force -ErrorAction SilentlyContinue
  }

  Set-Content -Path $lockPath -Value $PID -NoNewline
  $acquiredLock = $true

  if ((Test-Path (Join-Path $repoRoot ".git\rebase-merge")) -or (Test-Path (Join-Path $repoRoot ".git\rebase-apply"))) {
    Finish-Sync -Status "dirty" -ExitCode 4 -Reason "A git rebase is already in progress in $repoRoot."
  }

  $branch = (& git rev-parse --abbrev-ref HEAD 2>$null).Trim()
  if ($branch -ne "fork-nightly") {
    Finish-Sync -Status "wrong-branch" -ExitCode 5 -Reason "Expected branch 'fork-nightly', but '$branch' is checked out."
  }

  & git diff --quiet
  $unstagedDirty = $LASTEXITCODE -ne 0
  & git diff --cached --quiet
  $stagedDirty = $LASTEXITCODE -ne 0
  if ($unstagedDirty -or $stagedDirty) {
    Finish-Sync -Status "dirty" -ExitCode 6 -Reason "Uncommitted changes in $repoRoot; commit or stash them first."
  }

  $upstreamUrl = (& git remote get-url upstream 2>$null)
  if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($upstreamUrl)) {
    & git remote add upstream "https://github.com/pingdotgg/t3code.git"
    if ($LASTEXITCODE -ne 0) {
      Finish-Sync -Status "error" -ExitCode 7 -Reason "Failed to add upstream remote."
    }
  }

  Write-Output "Fetching $TargetTag from upstream..."
  & git fetch --force --no-tags upstream "refs/tags/${TargetTag}:refs/tags/${TargetTag}"
  $targetCommit = (& git rev-parse -q --verify "refs/tags/${TargetTag}^{commit}" 2>$null)
  if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($targetCommit)) {
    Finish-Sync -Status "tag-missing" -ExitCode 8 -Reason "Tag $TargetTag could not be fetched from upstream."
  }
  $targetCommit = $targetCommit.Trim()

  $headCommit = (& git rev-parse HEAD).Trim()
  $oldBase = (& git describe --tags --abbrev=0 --match "v*" HEAD 2>$null)
  if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($oldBase)) {
    Finish-Sync -Status "error" -ExitCode 9 -Reason "Could not determine the current upstream base tag of fork-nightly."
  }
  $oldBase = $oldBase.Trim()
  $baseCommit = (& git rev-parse "${oldBase}^{commit}").Trim()
  if ($baseCommit -eq $headCommit) {
    Finish-Sync -Status "error" -ExitCode 9 -Reason "Base tag $oldBase points at HEAD; fetch upstream tags with --force before rebasing."
  }

  $needsInstall = -not (Test-Path (Join-Path $repoRoot "node_modules"))
  $pushWarning = ""

  if ($baseCommit -ne $targetCommit) {
    $depFiles = & git diff --name-only $baseCommit $targetCommit -- pnpm-lock.yaml pnpm-workspace.yaml package.json apps/web/package.json "packages/*/package.json"
    if ($depFiles) {
      $needsInstall = $true
    }

    Write-Output "Rebasing fork-nightly from $oldBase onto $TargetTag..."
    & git rebase --onto $targetCommit $baseCommit
    if ($LASTEXITCODE -ne 0) {
      $conflictedFiles = @(& git diff --name-only --diff-filter=U | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
      $stoppedAt = (& git log -1 --format="%h %s" REBASE_HEAD 2>$null)
      & git rebase --abort 2>$null

      if ($conflictedFiles.Count -gt 0) {
        Emit-Marker "OLD_BASE" $oldBase
        if ($stoppedAt) {
          Emit-Marker "STOPPED" $stoppedAt
        }
        foreach ($file in $conflictedFiles) {
          Emit-Marker "FILE" $file
        }
        Finish-Sync -Status "conflict" -ExitCode 10 -Reason "Rebase onto $TargetTag stopped with conflicts."
      }
      Finish-Sync -Status "error" -ExitCode 10 -Reason "Rebase onto $TargetTag failed."
    }

    if (-not $SkipPush) {
      $originUrl = (& git remote get-url origin 2>$null)
      if ($LASTEXITCODE -eq 0 -and -not [string]::IsNullOrWhiteSpace($originUrl)) {
        Write-Output "Pushing rebased fork-nightly to origin..."
        $prevTerminalPrompt = $env:GIT_TERMINAL_PROMPT
        $prevGcmInteractive = $env:GCM_INTERACTIVE
        $env:GIT_TERMINAL_PROMPT = "0"
        $env:GCM_INTERACTIVE = "never"
        try {
          & git -c credential.interactive=never push --force-with-lease origin fork-nightly
          if ($LASTEXITCODE -ne 0) {
            $pushWarning = "Reloading window... (failed to push fork-nightly to origin; run 'git push --force-with-lease origin fork-nightly' manually)"
            Write-Warning $pushWarning
          }
        } catch {
          $pushWarning = "Reloading window... (failed to push fork-nightly to origin; run 'git push --force-with-lease origin fork-nightly' manually)"
          Write-Warning "$pushWarning ($($_.Exception.Message))"
        } finally {
          if ($null -eq $prevTerminalPrompt) {
            Remove-Item Env:GIT_TERMINAL_PROMPT -ErrorAction SilentlyContinue
          } else {
            $env:GIT_TERMINAL_PROMPT = $prevTerminalPrompt
          }
          if ($null -eq $prevGcmInteractive) {
            Remove-Item Env:GCM_INTERACTIVE -ErrorAction SilentlyContinue
          } else {
            $env:GCM_INTERACTIVE = $prevGcmInteractive
          }
        }
      }
    }
  }

  if ($needsInstall) {
    Write-Output "Installing web workspace dependencies..."
    $vpGlobal = Get-Command vp -ErrorAction SilentlyContinue
    if ($vpGlobal) {
      & $vpGlobal.Source install --filter=. --filter=@t3tools/web...
    } else {
      & pnpm install --filter=. --filter=@t3tools/web...
    }
    if ($LASTEXITCODE -ne 0) {
      Finish-Sync -Status "build-failed" -ExitCode 11 -Reason "Dependency install failed after rebasing onto $TargetTag."
    }
  }

  $vpCmd = (Get-Command vp -ErrorAction SilentlyContinue)?.Source
  if (-not $vpCmd) {
    $localVp = Join-Path $repoRoot "node_modules\.bin\vp.cmd"
    if (Test-Path $localVp) {
      $vpCmd = $localVp
    }
  }
  if (-not $vpCmd) {
    Finish-Sync -Status "build-failed" -ExitCode 11 -Reason "Could not locate vp executable in PATH or node_modules/.bin."
  }

  Write-Output "Building apps/web for $TargetTag..."
  Push-Location (Join-Path $repoRoot "apps\web")
  try {
    & $vpCmd build
    if ($LASTEXITCODE -ne 0) {
      Finish-Sync -Status "build-failed" -ExitCode 11 -Reason "vp build failed in apps/web for $TargetTag."
    }
  } finally {
    Pop-Location
  }

  Finish-Sync -Status "ok" -ExitCode 0 -Reason $pushWarning
} finally {
  if ($acquiredLock -and (Test-Path $lockPath)) {
    Remove-Item $lockPath -Force -ErrorAction SilentlyContinue
  }
}
