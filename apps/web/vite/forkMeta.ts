// oxlint-disable effecttsgo/node-builtin-import -- Vite config reads git metadata before an Effect runtime exists.
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";

function resolveForkBaseVersion(repoRoot: string): string {
  try {
    const tag = NodeChildProcess.execFileSync(
      "git",
      ["describe", "--tags", "--abbrev=0", "--match", "v*", "HEAD"],
      { cwd: repoRoot, encoding: "utf8", stdio: "pipe" },
    ).trim();
    return tag.startsWith("v") ? tag.slice(1) : tag;
  } catch {
    return "";
  }
}

export function forkBuildDefines(webDir: string): Record<string, string> {
  const repoRoot = NodePath.resolve(webDir, "../..");
  return {
    "import.meta.env.VITE_FORK_BASE_VERSION": JSON.stringify(resolveForkBaseVersion(repoRoot)),
    "import.meta.env.VITE_FORK_REPO_DIR": JSON.stringify(repoRoot),
  };
}
