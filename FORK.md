# Personal Fork (`RectangularObject/t3code`)

This is a personal fork of [pingdotgg/t3code](https://github.com/pingdotgg/t3code) that tracks upstream `v*-nightly.*` releases on the `fork-nightly` branch while carrying personal features and tweaks.

## Active fork features

- **Expanded activity log (`apps/web`)**: An opt-in Settings → Activity switch, stored per browser in `localStorage` (no contracts change), that shows the work log like a terminal CLI. Every thought renders in full and starts expanded. Every tool call gets its own one-line row that expands on click. Finished turns stay open until the user collapses their "Worked for X" row, except turns whose work is still deferred on the server. The switch has no effect in Zen. The preference lives in `apps/web/src/forkVerboseActivity.ts` and the settings row in `apps/web/src/components/settings/ForkActivitySettings.tsx`. The row derivation (`verboseActivity` and `collapsedRunIds` in `MessagesTimeline.logic.ts`) and the row rendering hook into upstream files.
- **Custom frontend post-update auto-sync (`apps/web` + `scripts/fork-sync-frontend.ps1`)**: Runs the fork's `apps/web/dist` inside the official T3 Code (Nightly) desktop app via **Custom Frontend** (zero polling). `apps/web/vite/forkMeta.ts` bakes the upstream base tag and repo path into the bundle; on relaunch after an official desktop update, `apps/web/src/components/desktop/ForkAutoSyncCoordinator.tsx` detects `desktopUpdateState.currentVersion !== VITE_FORK_BASE_VERSION` and runs `scripts/fork-sync-frontend.ps1` in a hidden local terminal to fetch that exact tag, rebase `fork-nightly`, force-push `fork-nightly` to `origin` (`--force-with-lease`, non-fatal if push fails), install deps if manifests changed, and run `vp build` in `apps/web` (Electron then auto-reloads the window). On rebase conflicts it aborts cleanly and offers a one-click **Resolve with agent** toast action.
- **Pi model variants (`apps/web`)**: The chat model picker folds Pi's `explabs/*-fast` models and Fireworks' speed, routing and `*-fast-latest` routers into their base model, with native Speed and Routing controls. Only the picker sees base slugs: drafts, threads and the wire always carry the real Pi slug, and Settings keeps listing every slug. The last variant used per model is remembered in `localStorage`. Grouping lives in `apps/web/src/forkPiModelVariants.ts`; `apps/web/src/components/chat/useForkPiModelVariants.ts` hooks it into `ComposerControlsBar.tsx` and `ModelPickerContent.tsx`.
- **Legacy Windows NSIS nightly workflow (`.github/workflows/fork-nightly-windows.yml`)**: Kept in the repo for reference (disabled on GitHub Actions) now that the fork runs via official T3 Code Nightly + Custom Frontend.

## Branch & sync model

- `main`: untouched mirror of `upstream/main` (`pingdotgg/t3code`).
- `fork-nightly` (default branch): a clean, linear patch stack rebased on top of the installed upstream `v*-nightly.*` tag.
- Target surface: `apps/web` Custom Frontend running inside the official Windows x64 T3 Code (Nightly) desktop app. Mobile, macOS, Linux, and custom desktop installer builds are out of scope.

## Guidelines for agents working in this fork

- **Minimize rebase conflicts**: Put fork logic in dedicated, self-contained files with minimal touchpoints in upstream's frequently edited files.
- **Do not edit `apps/web/src/i18n/translations/*.json`** for fork-only UI strings: English never reads `en.json` at runtime (`apps/web/src/i18n/messages.ts` falls back directly to the `msg(...)` string), and editing those 10 JSON catalogs causes conflicts on nearly every upstream rebase.
- **Keep wire compatibility with upstream**: Avoid changing `packages/contracts` or the server orchestration protocol unless strictly necessary so the official mobile app, `app.t3.codes`, and the headless `t3` background service keep working seamlessly.
- **Keep the patch stack clean**: Organize custom work into clean, atomic commits on `fork-nightly` (and update the list above when adding or removing fork features). Do not open PRs against `pingdotgg/t3code` unless explicitly asked.
