import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  terminalOutputText,
  type TerminalBufferState,
} from "@t3tools/client-runtime/state/terminal";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult, Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef } from "react";

import { environmentCatalog } from "../../connection/catalog";
import {
  buildConflictResolutionPrompt,
  buildForkSyncCommand,
  normalizeFsPathForMatch,
  parseForkSyncOutput,
  shouldAutoSyncCustomFrontend,
  type ForkSyncResult,
} from "../../forkAutoSync.logic";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useDesktopUpdateState } from "../../state/desktopUpdate";
import { readProjects, useProjects } from "../../state/entities";
import { localEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { terminalEnvironment } from "../../state/terminal";
import { useAtomCommand } from "../../state/use-atom-command";
import { toastManager } from "../ui/toast";
import { stackedThreadToast } from "../ui/toastHelpers";

const FORK_SYNC_THREAD_ID = "__fork_frontend_sync__" as ThreadId;
const FORK_SYNC_TERMINAL_ID = "fork-sync";
const ATTEMPT_STORAGE_KEY = "t3code:fork-auto-sync-attempt:v1";
const RUNNING_LEASE_MS = 10 * 60_000;
const SYNC_TIMEOUT_MS = 10 * 60_000;

const syncEnvironmentReadyAtom = Atom.family((environmentId: EnvironmentId | null) =>
  Atom.make((get) => {
    if (environmentId === null) return false;
    const connection = AsyncResult.getOrElse(
      get(environmentCatalog.stateAtom(environmentId)),
      () => null,
    );
    if (connection?.phase !== "connected") return false;
    if (get(environmentCatalog.sessionGenerationAtom(environmentId)) === 0) return false;
    return get(terminalEnvironment.open.permissionAtom(environmentId));
  }).pipe(Atom.withLabel(`fork-auto-sync-ready:${environmentId ?? "none"}`)),
);

interface StoredSyncAttempt {
  readonly targetTag: string;
  readonly state: "running" | "settled";
  readonly timestamp: number;
}

function readStoredAttempt(): StoredSyncAttempt | null {
  try {
    const raw = window.localStorage.getItem(ATTEMPT_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "targetTag" in parsed &&
      "state" in parsed &&
      "timestamp" in parsed &&
      typeof parsed.targetTag === "string" &&
      (parsed.state === "running" || parsed.state === "settled") &&
      typeof parsed.timestamp === "number"
    ) {
      return {
        targetTag: parsed.targetTag,
        state: parsed.state,
        timestamp: parsed.timestamp,
      };
    }
  } catch {
    // Ignore unreadable storage.
  }
  return null;
}

function writeStoredAttempt(attempt: StoredSyncAttempt | null): void {
  try {
    if (attempt === null) {
      window.localStorage.removeItem(ATTEMPT_STORAGE_KEY);
    } else {
      window.localStorage.setItem(ATTEMPT_STORAGE_KEY, JSON.stringify(attempt));
    }
  } catch {
    // Ignore storage write failures.
  }
}

function shouldSkipAutomaticAttempt(targetTag: string): boolean {
  const existing = readStoredAttempt();
  if (!existing || existing.targetTag !== targetTag) return false;
  if (existing.state === "settled") return true;
  return Date.now() - existing.timestamp < RUNNING_LEASE_MS;
}

function createNonce(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function ForkAutoSyncCoordinator() {
  const gt = useGT();
  const updateState = useDesktopUpdateState();
  const localEnvironmentId = useAtomValue(localEnvironmentIdAtom);
  const projects = useProjects();
  const handleNewThread = useNewThreadHandler();
  const openTerminal = useAtomCommand(terminalEnvironment.open, { reportFailure: false });
  const writeTerminal = useAtomCommand(terminalEnvironment.write, { reportFailure: false });
  const closeTerminal = useAtomCommand(terminalEnvironment.close, { reportFailure: false });
  const activeRunRef = useRef<{ readonly cancel: () => void } | null>(null);
  const toastIdRef = useRef<ReturnType<typeof toastManager.add> | null>(null);

  const isCustomFrontend = window.desktopBridge?.isCustomFrontend?.() === true;
  const target = shouldAutoSyncCustomFrontend({
    isProd: import.meta.env.PROD,
    isCustomFrontend,
    builtBaseVersion: import.meta.env.VITE_FORK_BASE_VERSION,
    desktopVersion: updateState?.currentVersion,
    repoDir: import.meta.env.VITE_FORK_REPO_DIR,
  });
  const targetTag = target?.targetTag ?? null;
  const targetRepoDir = target?.repoDir ?? null;
  const syncEnvironmentId =
    localEnvironmentId ??
    (targetRepoDir === null
      ? null
      : (projects.find(
          (project) =>
            normalizeFsPathForMatch(project.workspaceRoot) ===
            normalizeFsPathForMatch(targetRepoDir),
        )?.environmentId ?? null));
  const syncEnvironmentReady = useAtomValue(syncEnvironmentReadyAtom(syncEnvironmentId));

  const showOrUpdateToast = useEffectEvent((options: ReturnType<typeof stackedThreadToast>) => {
    if (toastIdRef.current !== null) {
      toastManager.update(toastIdRef.current, options);
      return;
    }
    const id = toastManager.add({
      ...options,
      onClose: () => {
        if (toastIdRef.current === id) toastIdRef.current = null;
      },
    });
    toastIdRef.current = id;
  });

  const openConflictThread = useEffectEvent(
    (environmentId: EnvironmentId, repoDir: string, result: ForkSyncResult, tag: string) => {
      const prompt = buildConflictResolutionPrompt({
        targetTag: tag,
        oldBase: result.oldBase,
        stoppedAt: result.stoppedAt,
        files: result.files,
      });
      const normalizedRepoDir = normalizeFsPathForMatch(repoDir);
      const matchingProject = readProjects().find(
        (project) =>
          project.environmentId === environmentId &&
          normalizeFsPathForMatch(project.workspaceRoot) === normalizedRepoDir,
      );
      if (matchingProject) {
        if (toastIdRef.current !== null) {
          toastManager.close(toastIdRef.current);
          toastIdRef.current = null;
        }
        void handleNewThread(scopeProjectRef(matchingProject.environmentId, matchingProject.id), {
          prompt,
        });
        return;
      }
      void navigator.clipboard?.writeText(prompt).catch(() => {});
      showOrUpdateToast(
        stackedThreadToast({
          type: "info",
          title: gt`Copied conflict resolution prompt`,
          description: gt`Open ${repoDir} in T3 Code and paste the prompt to resolve.`,
          timeout: 8_000,
          data: { hideCopyButton: true },
        }),
      );
    },
  );

  const runSync = useEffectEvent(
    (environmentId: EnvironmentId, syncTag: string, syncRepoDir: string, manualRetry: boolean) => {
      const startRun = (isRetry: boolean) => {
        if (!isRetry && shouldSkipAutomaticAttempt(syncTag)) return;

        activeRunRef.current?.cancel();
        writeStoredAttempt({
          targetTag: syncTag,
          state: "running",
          timestamp: Date.now(),
        });

        let disposed = false;
        let finished = false;
        let unsubscribe: (() => void) | null = null;
        let timeoutId: ReturnType<typeof setTimeout> | null = null;

        const cleanup = () => {
          if (unsubscribe) {
            unsubscribe();
            unsubscribe = null;
          }
          if (timeoutId !== null) {
            clearTimeout(timeoutId);
            timeoutId = null;
          }
        };

        const finish = (
          result: ForkSyncResult | { readonly status: "timeout"; readonly reason: string },
        ) => {
          if (finished || disposed) return;
          finished = true;
          cleanup();
          activeRunRef.current = null;

          void closeTerminal({
            environmentId,
            input: {
              threadId: FORK_SYNC_THREAD_ID,
              terminalId: FORK_SYNC_TERMINAL_ID,
              deleteHistory: true,
            },
          });

          if (result.status === "busy") {
            if (toastIdRef.current !== null) {
              toastManager.close(toastIdRef.current);
              toastIdRef.current = null;
            }
            return;
          }

          writeStoredAttempt({
            targetTag: syncTag,
            state: "settled",
            timestamp: Date.now(),
          });

          if (result.status === "ok") {
            showOrUpdateToast(
              stackedThreadToast({
                type: result.reason ? "warning" : "success",
                title: gt`Custom frontend updated to ${syncTag}`,
                description: result.reason ?? gt`Reloading window…`,
                timeout: 6_000,
                actionProps: {
                  children: gt`Reload now`,
                  onClick: () => window.location.reload(),
                },
                data: { hideCopyButton: true },
              }),
            );
            return;
          }

          const retry = () => {
            writeStoredAttempt(null);
            startRun(true);
          };
          const restoreBundled = window.desktopBridge?.restoreBundledFrontend;

          if (result.status === "conflict") {
            const filesSummary =
              result.files.length > 0 ? result.files.join(", ") : gt`one or more tracked files`;
            showOrUpdateToast(
              stackedThreadToast({
                type: "warning",
                title: gt`Custom frontend rebase conflict (${syncTag})`,
                description: filesSummary,
                timeout: 0,
                actionProps: {
                  children: gt`Resolve with agent`,
                  onClick: () => openConflictThread(environmentId, syncRepoDir, result, syncTag),
                },
                data: {
                  hideCopyButton: true,
                  secondaryActionProps: {
                    children: gt`Retry`,
                    onClick: retry,
                  },
                },
              }),
            );
            return;
          }

          showOrUpdateToast(
            stackedThreadToast({
              type: "error",
              title: gt`Custom frontend sync failed (${syncTag})`,
              description: result.reason ?? gt`Failed to rebase and rebuild apps/web.`,
              timeout: 0,
              actionProps: {
                children: gt`Retry`,
                onClick: retry,
              },
              data: {
                hideCopyButton: true,
                ...(restoreBundled
                  ? {
                      secondaryActionProps: {
                        children: gt`Use bundled frontend`,
                        onClick: () => void restoreBundled(),
                      },
                    }
                  : {}),
              },
            }),
          );
        };

        activeRunRef.current = {
          cancel: () => {
            disposed = true;
            cleanup();
          },
        };

        showOrUpdateToast(
          stackedThreadToast({
            type: "loading",
            title: gt`Updating custom frontend to ${syncTag}`,
            description: gt`Rebasing fork and rebuilding apps/web…`,
            timeout: 0,
            data: { hideCopyButton: true },
          }),
        );

        const nonce = createNonce();
        const command = buildForkSyncCommand(syncTag, nonce);

        void (async () => {
          await closeTerminal({
            environmentId,
            input: {
              threadId: FORK_SYNC_THREAD_ID,
              terminalId: FORK_SYNC_TERMINAL_ID,
              deleteHistory: true,
            },
          });
          if (disposed) return;

          const openResult = await openTerminal({
            environmentId,
            input: {
              threadId: FORK_SYNC_THREAD_ID,
              terminalId: FORK_SYNC_TERMINAL_ID,
              cwd: syncRepoDir,
              cols: 240,
              rows: 30,
            },
          });
          if (disposed) return;

          if (openResult._tag === "Failure") {
            const failure = squashAtomCommandFailure(openResult);
            const detail =
              failure instanceof Error && failure.message.trim().length > 0
                ? failure.message.trim()
                : null;
            finish({
              status: "error",
              tag: syncTag,
              reason:
                detail !== null
                  ? gt`Could not open local terminal: ${detail}`
                  : gt`Could not open local terminal to run scripts/fork-sync-frontend.ps1.`,
              oldBase: null,
              stoppedAt: null,
              files: [],
            });
            return;
          }

          const observeAtom = terminalEnvironment.observe({
            environmentId,
            input: {
              threadId: FORK_SYNC_THREAD_ID,
              terminalId: FORK_SYNC_TERMINAL_ID,
            },
          });

          let commandSent = false;
          const sendCommand = () => {
            if (commandSent || disposed || finished) return;
            commandSent = true;
            void writeTerminal({
              environmentId,
              input: {
                threadId: FORK_SYNC_THREAD_ID,
                terminalId: FORK_SYNC_TERMINAL_ID,
                data: command,
              },
            });
          };

          const inspect = (result: AsyncResult.AsyncResult<TerminalBufferState, unknown>) => {
            if (disposed || finished) return;
            const buffer = AsyncResult.getOrElse(result, () => null);
            if (!buffer) return;
            if (buffer.status === "running" && !commandSent) {
              sendCommand();
            }
            const parsed = parseForkSyncOutput(terminalOutputText(buffer.output), nonce);
            if (parsed !== null) {
              finish(parsed);
              return;
            }
            if (commandSent && (buffer.status === "exited" || buffer.status === "error")) {
              finish({
                status: "error",
                tag: syncTag,
                reason: buffer.error ?? gt`Sync terminal exited before finishing.`,
                oldBase: null,
                stoppedAt: null,
                files: [],
              });
            }
          };

          unsubscribe = appAtomRegistry.subscribe(observeAtom, inspect);
          inspect(appAtomRegistry.get(observeAtom));
          // Fallback in case the PTY is already live before an observe status update fires.
          globalThis.setTimeout(sendCommand, 300);

          timeoutId = globalThis.setTimeout(() => {
            finish({
              status: "timeout",
              reason: gt`Timed out waiting for custom frontend sync to finish.`,
            });
          }, SYNC_TIMEOUT_MS);
        })();
      };

      startRun(manualRetry);
    },
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- launches a one-shot local rebase/build when the desktop app version advances past the custom frontend build
  useEffect(() => {
    if (
      syncEnvironmentId === null ||
      !syncEnvironmentReady ||
      targetTag === null ||
      targetRepoDir === null
    ) {
      return;
    }
    runSync(syncEnvironmentId, targetTag, targetRepoDir, false);
  }, [syncEnvironmentId, syncEnvironmentReady, targetTag, targetRepoDir]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tears down any active terminal observer and toast when the coordinator unmounts
  useEffect(
    () => () => {
      activeRunRef.current?.cancel();
      if (toastIdRef.current !== null) {
        toastManager.close(toastIdRef.current);
        toastIdRef.current = null;
      }
    },
    [],
  );

  return null;
}
