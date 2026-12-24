import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { environmentCatalog } from "./connection/catalog";
import { normalizeFsPathForMatch } from "./forkAutoSync.logic";
import { environmentProjects } from "./state/projects";
import { localEnvironmentIdAtom } from "./state/primaryEnvironment";
import { terminalEnvironment } from "./state/terminal";

/** The environment on this computer that holds the fork's checkout, where its scripts can run. */
export const forkEnvironmentIdAtom = Atom.make((get) => {
  const repoDir = import.meta.env.VITE_FORK_REPO_DIR?.trim();
  if (!repoDir) return null;
  return (
    get(localEnvironmentIdAtom) ??
    get(environmentProjects.projectsAtom).find(
      (project) =>
        normalizeFsPathForMatch(project.workspaceRoot) === normalizeFsPathForMatch(repoDir),
    )?.environmentId ??
    null
  );
}).pipe(Atom.withLabel("fork-environment-id"));

export const forkTerminalReadyAtom = Atom.family((environmentId: EnvironmentId | null) =>
  Atom.make((get) => {
    if (environmentId === null) return false;
    const connection = AsyncResult.getOrElse(
      get(environmentCatalog.stateAtom(environmentId)),
      () => null,
    );
    if (connection?.phase !== "connected") return false;
    if (get(environmentCatalog.sessionGenerationAtom(environmentId)) === 0) return false;
    return get(terminalEnvironment.open.permissionAtom(environmentId));
  }).pipe(Atom.withLabel(`fork-terminal-ready:${environmentId ?? "none"}`)),
);
