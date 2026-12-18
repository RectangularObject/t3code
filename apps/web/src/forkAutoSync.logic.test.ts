import { describe, expect, it } from "vite-plus/test";

import {
  buildConflictResolutionPrompt,
  buildForkSyncCommand,
  normalizeFsPathForMatch,
  parseForkSyncOutput,
  shouldAutoSyncCustomFrontend,
  stripAnsi,
} from "./forkAutoSync.logic";

describe("forkAutoSync.logic", () => {
  it("triggers only for mismatched prod custom frontend builds", () => {
    expect(
      shouldAutoSyncCustomFrontend({
        isProd: true,
        isCustomFrontend: true,
        builtBaseVersion: "0.1.17-nightly.20261214.6235",
        desktopVersion: "0.1.17-nightly.20261215.6253",
        repoDir: "D:\\Dev\\TypeScript\\t3code",
      }),
    ).toEqual({
      targetVersion: "0.1.17-nightly.20261215.6253",
      targetTag: "v0.1.17-nightly.20261215.6253",
      repoDir: "D:\\Dev\\TypeScript\\t3code",
    });

    expect(
      shouldAutoSyncCustomFrontend({
        isProd: true,
        isCustomFrontend: true,
        builtBaseVersion: "0.1.17-nightly.20261215.6253",
        desktopVersion: "0.1.17-nightly.20261215.6253",
        repoDir: "D:\\Dev\\TypeScript\\t3code",
      }),
    ).toBeNull();

    expect(
      shouldAutoSyncCustomFrontend({
        isProd: false,
        isCustomFrontend: true,
        builtBaseVersion: "0.1.17-nightly.20261214.6235",
        desktopVersion: "0.1.17-nightly.20261215.6253",
        repoDir: "D:\\Dev\\TypeScript\\t3code",
      }),
    ).toBeNull();

    expect(
      shouldAutoSyncCustomFrontend({
        isProd: true,
        isCustomFrontend: false,
        builtBaseVersion: "0.1.17-nightly.20261214.6235",
        desktopVersion: "0.1.17-nightly.20261215.6253",
        repoDir: "D:\\Dev\\TypeScript\\t3code",
      }),
    ).toBeNull();
  });

  it("parses conflict markers even with ConPTY ANSI sequences", () => {
    const nonce = "abc123";
    const output = [
      "\u001b[2J\u001b[HPS D:\\Dev\\TypeScript\\t3code> " +
        buildForkSyncCommand("v0.1.17-nightly.20261215.6253", nonce),
      "\u001b[36m@@FORK_SYNC_TAG:v0.1.17-nightly.20261215.6253@@\u001b[0m\r\n",
      "@@FORK_SYNC_OLD_BASE:v0.1.17-nightly.20261214.6235@@\r\n",
      "@@FORK_SYNC_STOPPED:20676516c8 feat(web): add opt-in expanded activity log@@\r\n",
      "@@FORK_SYNC_FILE:apps/web/src/components/chat/MessagesTimeline.logic.ts@@\r\n",
      "@@FORK_SYNC_FILE:apps/web/src/components/chat/MessagesTimeline.tsx@@\r\n",
      "@@FORK_SYNC_STATUS:conflict@@\r\n",
      "@@FORK_SYNC_REASON:Rebase onto v0.1.17-nightly.20261215.6253 stopped with conflicts.@@\r\n",
      "@@FORK_SYNC_END:abc123@@\r\n",
    ].join("");

    expect(parseForkSyncOutput(output, "wrong-nonce")).toBeNull();
    expect(parseForkSyncOutput(output, nonce)).toEqual({
      status: "conflict",
      tag: "v0.1.17-nightly.20261215.6253",
      reason: "Rebase onto v0.1.17-nightly.20261215.6253 stopped with conflicts.",
      oldBase: "v0.1.17-nightly.20261214.6235",
      stoppedAt: "20676516c8 feat(web): add opt-in expanded activity log",
      files: [
        "apps/web/src/components/chat/MessagesTimeline.logic.ts",
        "apps/web/src/components/chat/MessagesTimeline.tsx",
      ],
    });
  });

  it("strips OSC and CSI ANSI sequences and normalizes Windows paths", () => {
    expect(stripAnsi("\u001b]0;pwsh\u0007hello \u001b[32mworld\u001b[0m\r\n")).toBe(
      "hello world\n",
    );
    expect(normalizeFsPathForMatch("D:\\Dev\\TypeScript\\t3code\\")).toBe(
      "d:/dev/typescript/t3code",
    );
  });

  it("builds a targeted conflict resolution prompt", () => {
    const prompt = buildConflictResolutionPrompt({
      targetTag: "v0.1.17-nightly.20261215.6253",
      oldBase: "v0.1.17-nightly.20261214.6235",
      stoppedAt: "20676516c8 feat(web): add opt-in expanded activity log",
      files: ["apps/web/src/components/chat/MessagesTimeline.tsx"],
    });
    expect(prompt).toContain(
      "git rebase --onto v0.1.17-nightly.20261215.6253 v0.1.17-nightly.20261214.6235",
    );
    expect(prompt).toContain("apps/web/src/components/chat/MessagesTimeline.tsx");
    expect(prompt).toContain("git push --force-with-lease origin fork-nightly");
    expect(prompt).toContain("vp build");
  });
});
