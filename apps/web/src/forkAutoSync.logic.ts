const RELEASE_VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const ANSI_ESCAPE_PATTERN =
  /\u001b(?:\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\[[0-9;?]*[ -/]*[@-~])/g;
const MARKER_PATTERN = /@@FORK_SYNC_([A-Z_]+):(.*?)@@/g;

export type ForkSyncResultStatus =
  | "ok"
  | "busy"
  | "conflict"
  | "dirty"
  | "wrong-branch"
  | "tag-missing"
  | "build-failed"
  | "error";

export interface ForkSyncResult {
  readonly status: ForkSyncResultStatus;
  readonly tag: string | null;
  readonly reason: string | null;
  readonly oldBase: string | null;
  readonly stoppedAt: string | null;
  readonly files: ReadonlyArray<string>;
}

export function normalizeReleaseVersion(version: string | null | undefined): string | null {
  const trimmed = version?.trim() ?? "";
  if (trimmed.length === 0) return null;
  const normalized = trimmed.startsWith("v") ? trimmed.slice(1) : trimmed;
  return RELEASE_VERSION_PATTERN.test(normalized) ? normalized : null;
}

export function shouldAutoSyncCustomFrontend(input: {
  readonly isProd: boolean;
  readonly isCustomFrontend: boolean;
  readonly builtBaseVersion: string | null | undefined;
  readonly desktopVersion: string | null | undefined;
  readonly repoDir: string | null | undefined;
}): {
  readonly targetVersion: string;
  readonly targetTag: string;
  readonly repoDir: string;
} | null {
  if (!input.isProd || !input.isCustomFrontend) return null;
  const repoDir = input.repoDir?.trim() ?? "";
  if (repoDir.length === 0) return null;
  const built = normalizeReleaseVersion(input.builtBaseVersion);
  const desktop = normalizeReleaseVersion(input.desktopVersion);
  if (built === null || desktop === null || built === desktop) return null;
  return { targetVersion: desktop, targetTag: `v${desktop}`, repoDir };
}

export function stripAnsi(text: string): string {
  return text.replace(ANSI_ESCAPE_PATTERN, "").replaceAll("\r", "");
}

function isForkSyncResultStatus(value: string): value is ForkSyncResultStatus {
  return (
    value === "ok" ||
    value === "busy" ||
    value === "conflict" ||
    value === "dirty" ||
    value === "wrong-branch" ||
    value === "tag-missing" ||
    value === "build-failed" ||
    value === "error"
  );
}

export function parseForkSyncOutput(rawOutput: string, nonce: string): ForkSyncResult | null {
  const plain = stripAnsi(rawOutput);
  const endMarker = `@@FORK_SYNC_END:${nonce}@@`;
  const endIndex = plain.indexOf(endMarker);
  if (endIndex === -1) return null;

  const section = plain.slice(0, endIndex);
  let status: ForkSyncResultStatus = "error";
  let tag: string | null = null;
  let reason: string | null = null;
  let oldBase: string | null = null;
  let stoppedAt: string | null = null;
  const files: string[] = [];

  for (const match of section.matchAll(MARKER_PATTERN)) {
    const key = match[1];
    const value = match[2]?.trim() ?? "";
    if (!value) continue;
    switch (key) {
      case "STATUS":
        if (isForkSyncResultStatus(value)) status = value;
        break;
      case "TAG":
        tag = value;
        break;
      case "REASON":
        reason = value;
        break;
      case "OLD_BASE":
        oldBase = value;
        break;
      case "STOPPED":
        stoppedAt = value;
        break;
      case "FILE":
        if (!files.includes(value)) files.push(value);
        break;
    }
  }

  return { status, tag, reason, oldBase, stoppedAt, files };
}

export function buildForkSyncCommand(targetTag: string, nonce: string): string {
  return (
    [
      "pwsh",
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      "scripts/fork-sync-frontend.ps1",
      "-TargetTag",
      targetTag,
      "-Nonce",
      nonce,
    ].join(" ") + "\r"
  );
}

export function buildConflictResolutionPrompt(input: {
  readonly targetTag: string;
  readonly oldBase: string | null;
  readonly stoppedAt: string | null;
  readonly files: ReadonlyArray<string>;
}): string {
  const rebaseCmd = input.oldBase
    ? `git rebase --onto ${input.targetTag} ${input.oldBase}`
    : `git rebase ${input.targetTag}`;
  const lines = [
    `Update my T3 Code fork on branch \`fork-nightly\` to match the installed desktop version \`${input.targetTag}\`, following "Keep your fork up to date" in docs/user/custom-frontends.md and the fork rules in FORK.md.`,
    "",
    `The automatic rebase (\`${rebaseCmd}\`) hit merge conflicts and was aborted cleanly so the working tree is untouched.`,
  ];
  if (input.stoppedAt) {
    lines.push(`Stopped at commit: \`${input.stoppedAt}\``);
  }
  if (input.files.length > 0) {
    lines.push("Conflicting files:", ...input.files.map((file) => `- \`${file}\``));
  }
  lines.push(
    "",
    `Please run \`${rebaseCmd}\`, resolve the conflicts while keeping the fork's behavior intact, run \`vp i\` if dependencies changed, verify with \`vp run check\` on the touched files, push \`fork-nightly\` to \`origin\` with \`git push --force-with-lease origin fork-nightly\`, and run \`vp build\` in \`apps/web\` so the desktop app reloads. Report what conflicts you resolved.`,
  );
  return lines.join("\n");
}

export function normalizeFsPathForMatch(value: string): string {
  return value.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
}
