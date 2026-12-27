# Changelog

All notable changes to this project will be documented in this file.

## [2.6.0] - 2026-12-27

- Empty sections now show a placeholder row when expanded instead of a blank area: **Local** shows `No local branches`, **Remote** shows `No remote branches`, **Remotes** shows `No remotes`, **Stash** shows `No stashes`, **Worktree** shows `No worktrees`, **Hooks** shows `No hooks`, and **Tags** shows `No tags`. The placeholder appears only after a section has been loaded and found empty (sections that have not been loaded yet stay empty), is inert (no actions are offered for it), and is hidden while filtering or searching.
- Tree status icons (current branch, active repository, folders containing the current branch, the upstream cloud, current tag, and active hooks in green; missing-upstream, stale-remote, prunable/locked-worktree, and enabled-but-inactive hook warnings in yellow; disabled hooks in grey) are now rendered from fixed-colour light/dark SVGs instead of coloured theme icons, so their semantic colour survives row selection — VS Code recolours codicons to the selection foreground, which previously washed the colour out on the selected row.

## [2.5.2] - 2026-12-24

- Fixed **Publish Branch**, **Publish Current Branch**, and **Push Branch Changes** failing with `Remote 'origin' was not found` when the repository's remote is not named `origin`: publishing now resolves the target remote from the configured upstream first, then `origin` if present, then `gitBranchesPanel.remoteHosting.preferredRemote` if configured, then the repository's sole configured remote. (Review fix: `origin` now deliberately outranks the preferred remote for publishing, so a preferred remote set for hosted-URL generation — e.g. `upstream` in a fork workflow — does not redirect publishes away from `origin`.)
- When a repository has multiple remotes and none of them is `origin` (and no preferred remote is configured), publishing now prompts to choose the remote instead of failing with a hardcoded `origin` error.
- When a repository has no git remote configured at all, publishing now checks prerequisites up front: it shows a modal **Add Remote…** prompt, runs the add-remote flow inline, and then continues publishing in the same invocation, instead of ending at the dead-end `Remote 'origin' was not found` error or relying on clicking a notification action.
- The **Add Remote…** prompts now prefill sensible defaults: `origin` (or `upstream` when `origin` is already taken) for the remote name and, for the first remote when a GitHub session is available, `https://github.com/<login>/<repository folder>.git` for the fetch URL, so the common case only needs confirming instead of typing.
- Publishing a branch with no commits yet (for example `main` in a freshly initialized repository) now stops before pushing, reports that an initial commit must be created first, and offers an **Open Source Control** action that focuses the Source Control view, instead of surfacing a raw `src refspec` push failure.
- Improved the missing-remote error for branches whose configured upstream remote no longer exists, now suggesting how to re-add the remote or update the upstream configuration.

## [2.5.1] - 2026-12-24

- Made the Hooks section always visible: it is no longer hidden when the repository has no configured local or shared hooks, so it now renders empty (collapsed) like the other sections instead of disappearing until a hook is added; it can still be hidden explicitly via `gitBranchesPanel.sections.hooks.visible` (default `true`).
- Show Unborn Current Branch in Fresh Repositories.

## [2.5.0] - 2026-12-15

- Added opt-in checkout hooks under `gitBranchesPanel.checkout.*`: choose one before-checkout action (`fetchSelectedBranch`, `fetchAllBranches`, `fetchAllAndPruneBranches`, `pullSelectedBranch`, or `fetchAllAndPruneBranchesAndPullSelectedBranch` to fetch all remotes with pruning and then pull the selected branch; default `none`) and optionally prune local branches with missing upstreams after a successful checkout (default off), with a confirmation prompt before anything is deleted and protected/current branches always skipped.
- Before-checkout fetch failures warn and checkout still proceeds (offline-friendly), while pull failures abort the checkout; hooks run for this extension's branch checkout (command, context/inline menu, and double-click) and do not affect built-in VS Code Git checkout, tag checkout, or new-branch creation.

## [2.4.6] - 2026-10-04

- Fixed authenticated **Push All Tags** so it no longer falls back to a blind `git` child-process path that bypasses VS Code's Git credentials/askpass environment.
- Fixed authenticated remote tag discovery to use the public VS Code Git repository API (`getRemoteRefs`) instead of unsupported internal object nesting, restoring reliable remote-tag state for protected/authenticated remotes.
- Hardened the shared auth-aware raw Git fallback so every migrated network fallback now uses VS Code Git's resolved executable path and injected environment when the public repository helper is unavailable.
- Audited the related fallback call sites affected by the same issue, including remote tag listing, tag push/delete flows, fetch compatibility paths, no-verify remote branch delete, and branch push compatibility fallbacks.

## [2.4.5] - 2026-10-04

- Fixed auth-sensitive Git network operations such as fetch, pull, push, remote branch deletion, remote tag push/delete, and remote tag discovery so they now run through VS Code's built-in Git backend instead of a blind `git` child-process path, inheriting VS Code's resolved Git executable and credential/askpass environment.
- Preserved the existing current-branch and non-current branch sync semantics, including temporary-worktree flows, while moving only the networked Git steps onto the auth-aware backend.
- Improved auth/network failure reporting for migrated network commands by recognizing credential-prompt, authentication, SSH, connectivity, TLS/SSL, and repository-access failures and surfacing clearer user-facing messages.
- Added focused auth-backend coverage to verify built-in Git backend selection, raw-runner fallback behavior, and auth/network error classification.

## [2.4.4] - 2026-08-03

- Restored the `▶` current-branch marker for active local branches whose tracked upstream is gone, so recreated or stale-tracking branches still show clearly as checked out.
- On startup, the visible Branches tree now auto-expands the current branch's repository/section/folder path so the checked-out branch is immediately in view.

## [2.4.3] - 2026-08-03

- Refined branch ancestry wording so exact evidence continues to show **Created from**, while weaker reconstructed ancestry now shows **Inferred base** with matching status text such as `Base status: ref missing`.
- Restricted **Update from Source Branch** to branches with an exact known source branch, hiding it for inferred or ambiguous ancestry to avoid misleading merge suggestions.
- Added a repository-level **Fetch All (Prune) and Prune Missing Upstreams** cleanup shortcut both in the top toolbar and on grouped repository rows, with all-repositories behavior preserved for the grouped top-bar action.
- Fixed source-tracked branch hover and right-click actions so branches with exact known sources keep the normal branch menu/actions instead of only showing **Update from Source Branch**.
- Added `F2` as a shortcut to rename the selected local branch in both Branches tree views.

## [2.4.2] - 2026-08-03

- Fixed recreated local branches that are checked out from their own same-name remote-tracking ref so they no longer show misleading source metadata such as `Created from: origin/<branch>` and instead fall back to better preserved hints like `github-pr-base-branch` when available.

## [2.4.1] - 2026-08-03

- Stopped showing self-referential **Created from** metadata (for example, `main` showing **Created from: main**) when compatible Git config hints point a branch back at itself.
- Hardened source-branch detection for repositories and branches that were not originally created through this extension by preferring direct branch-creation reflog hints from Git CLI workflows such as `git branch` and `git checkout -b`, while still keeping valid fallback hints such as `github-pr-base-branch` and `vscode-merge-base` working for real source branches.

## [2.4.0] - 2026-08-01

- Fixed the source-branch hover/tooltip and right-click context-menu regression so current branches with a recorded source ref and available source commits now consistently show the source status and expose **Update from Source Branch** without hiding the rest of the normal branch actions.
- **Update from Source Branch** now also appears on right-click for selected local branches that have a recorded source ref with pending source commits, not just on the currently checked-out branch.
- Refined detached-tag UX so checking out a tag marks only the tag as current; local branches that merely point at the same commit are no longer shown as active.
- Fixed source-ref storage for branches created from tags so they now record `refs/tags/<tag>` instead of a mistaken `refs/heads/<tag>`, and normalize legacy configs written by the older behavior.
- When a recorded source ref no longer exists locally, the extension now falls back to compatible Git config hints such as `github-pr-base-branch` and `vscode-merge-base` when they resolve to a valid ref.
- Removed the per-branch reflog source-discovery fallback in `getBranches()`, eliminating the O(branches × reflog) refresh cost while still honoring explicit source-tracking config and compatible Git config hints.
- Cached remote-tag detection between refreshes and invalidate it after tag or remote mutations, avoiding repeated `git ls-remote --tags` scans when multiple repositories are open.
- Fixed the multi-repository source-update context so **Update from Source Branch** follows the active repository for global context and only appears on current-branch rows whose context actually carries `:sourceUpdate`.
- Auto-refresh now unreferences its periodic timer so background refresh scheduling does not keep the extension host or test process alive on shutdown.
- Current branch/tag/worktree labels now use the normal tree font with a `▶` marker instead of mathematical bold Unicode glyphs so active refs stay cleaner and easier to spot.

## [2.3.0] - 2026-07-27

- Stash names now display the human-readable stash message (e.g., "Initial commit") instead of internal Git ref identifiers like `@0`, with a readable fallback to `stash@{n}` when no custom message exists
- Added `stashRef` property to `BranchInfo` type to store the Git stash ref alongside the display name, ensuring all stash commands (apply, pop, drop, rename, compare) use the correct identifier for Git operations
- Enhanced `getBranchNodeLabel()` to derive readable stash labels by stripping automatic "WIP on X:" prefixes from messages while preserving custom stash messages as-is
- Added branch source tracking so branches created from another ref now remember their canonical source ref and show both the source branch and source status in the tooltip.
- Added a current-branch-only **Update from Source Branch** context-menu action that merges the recorded source branch into the current branch when new source commits are available.
- Revalidated recorded source refs before merging so remote-tracking sources refresh first and missing or already up-to-date sources do not offer a stale update action.

## [2.2.0] - 2026-07-01

- Current tags now sort to the top of the Tags section when they are checked out in detached HEAD state, and their tree icon turns green to show that checkout state clearly.
- Branch checkout now surfaces a recovery prompt when local changes would be overwritten, offering to create a new branch with the current changes, discard the changes and retry the checkout, or cancel.

## [2.1.2] - 2026-06-11

- Updated the `Push Branch Changes` icon to use VS Code's native `repo-push` product icon, matching the push action shown in the Graph panel.
- Reordered inline toolbar buttons: `New Branch From Selected` moved after sync/pull/push for a more logical action sequence.

## [2.1.1] - 2026-06-10

- Added inline `Pull Branch Changes` and `Push Branch Changes` buttons for tracked local branches: pull stays visible for tracked branches because it fetches remote state before pulling, while push only appears when the branch has outgoing commits.

## [2.1.0] - 2026-06-10

- Added ordered `toolbar.singleRepository.quickActions` and `toolbar.multiRepository.quickActions` settings so the Branches/SCM title-bar buttons can be reordered or hidden per mode while the older `toolbar.show*` booleans remain as compatibility fallbacks
- Fixed the adaptive multi-repository pull toolbar slot so the default `pullAllRepositoriesChanges` action now becomes the active repository's **Pull All Branch Changes** command outside grouped mode instead of disappearing
- New-branch creation and “create branch from selected ref” flows now reveal the freshly created branch in the visible tree view, clearing active filters when needed so the result is immediately visible
- Replaced the old inline sync badges with custom blue/green tree-row sync icons for tracked local branches, including a combined diverged icon when a branch is both ahead and behind
- Added right-side sync counts such as `↓2`, `↑1`, and `↓2 ↑1` for tracked local branches so incoming/outgoing changes stay visible without crowding the branch label
- Added window-progress coverage for refresh/fetch/clean and multi-repository bulk actions so longer toolbar operations now surface a consistent in-editor progress indicator while they run
- Expanded presentation coverage for the new sync icon and description layout while keeping the existing tooltip sync wording and branch action behavior intact

## [2.0.0] - 2026-06-09

- Added **Compare with Upstream** for tracked local branches so you can open a file-level comparison against the branch's configured upstream without leaving the tree
- Added **Compare Two Refs...** to compare any two branches, remote branches, tags, or stashes from the active repository through the extension UI
- Added **Show Branch Commits** and **Show Ref History** quick-pick workflows with commit actions such as opening changed files, copying commit SHAs, and opening commit details
- Added **Open Changed Files for Ref** to jump straight to the latest commit's changed files for branches, remote branches, and tags
- Added a new Git history helper module for ref history, commit details, and commit file-change discovery to keep compare/history logic testable and reusable
- Added compare/history actions to branch quick actions, branch context menus, tag context menus, and the repository-level advanced actions quick pick
- Added `gitBranchesPanel.history.maxCommits` and `gitBranchesPanel.history.includeMerges` settings to control history quick-pick size and merge visibility
- Expanded automated coverage with command, manifest, and Git-backed history tests for compare-with-upstream, arbitrary ref comparison, commit browsing, and changed-file views
- Added remote-host integration commands to open a branch on its remote, open a compare page, create a pull request, copy a branch URL, and copy a compare URL directly from branch items
- Added provider-aware hosted URL generation for GitHub, GitLab, Bitbucket, and Azure DevOps using remote URL parsing instead of provider-specific authentication
- Added `gitBranchesPanel.remoteHosting.preferredRemote`, `gitBranchesPanel.remoteHosting.compareBase`, and `gitBranchesPanel.remoteHosting.customProviders` settings to control how hosted URLs are resolved and customized
- Added hosted-URL actions to branch context menus and the **More Branch Actions...** quick pick for local, current, publishable, and live remote branches
- Added remote metadata helpers for fetch/push URL discovery and remote default-branch resolution to support compare and pull-request links
- Expanded automated coverage for hosted URL parsing, command behavior, manifest contributions, and Git-backed remote metadata helpers
- Added **Find Ref...** to search branches, remote branches, tags, stashes, worktrees, and optionally hooks across the workspace from one command
- Added query parsing for search and filters, including prefixes such as `local:`, `remote:`, `tag:`, `stash:`, `worktree:`, `hook:`, and `state:`
- Added in-view filtering commands: **Set Filter...**, **Clear Filter**, **Toggle Show Only Pinned**, and **Show Needs Attention**
- Added filter-aware tree rendering that preserves only matching branches while auto-expanding repository, section, and folder ancestors around matches
- Added a filter banner in the tree view message area, including a no-results hint when the active filter hides every ref
- Added toolbar search and clear-filter buttons for faster navigation when working in large repositories
- Added search configuration settings for hook inclusion, result limits, and whether the extension should auto-load collapsed sections before searching or filtering
- Expanded automated coverage with pure search/filter unit tests plus command, view, and manifest coverage for the new search and filtering workflows
- Added full multi-repository support so the tree can now show and manage more than one Git repository in the same VS Code workspace
- Added repository containers that automatically appear when multiple repositories are open, while preserving the old flat section layout when only one repository is present
- Added `gitBranchesPanel.multiRepository.mode` with `auto`, `alwaysGroupByRepository`, and `singleActiveRepository` options to control how repositories are displayed
- Added `gitBranchesPanel.multiRepository.followActiveEditor` so the active repository can follow the file you are currently editing
- Added **Select Active Repository** and **Focus Repository from Active Editor** commands for explicit repository switching in multi-repository workspaces
- Made current-branch banner, toolbar actions, and command routing repository-aware so item actions and no-item actions target the correct repository
- Qualified tree identities by repository to prevent section and folder collisions across repositories with matching branch-folder paths
- Added richer repository-row hover actions so grouped repository nodes can create a branch, sync or publish their current branch, fetch/prune that repository directly from the row, and open a repo-scoped **More Actions** picker
- Changed grouped multi-repository toolbar behavior so repo-specific quick actions move onto repository rows while the top toolbar exposes all-repositories operations such as sync, pull, fetch, fetch-prune, and an all-repositories-only **More Actions** picker
- Limited the explicit **Select Active Repository** UI to non-grouped multi-repo workflows such as `singleActiveRepository`, since grouped mode no longer depends on a dedicated selection button
- Expanded automated coverage for multi-repository loading, provider behavior, manifest contributions, and repo-aware view messaging
- Added per-section visibility settings under `gitBranchesPanel.sections.*.visible` so Local, Remote, Remotes, Stash, Worktree, Hooks, and Tags can each be shown or hidden independently
- Changed the dedicated **Remotes** section to start hidden by default through `gitBranchesPanel.sections.remotes.visible = false`, while keeping the older `gitBranchesPanel.showRemotesSection` setting as a deprecated compatibility alias
- Added a dedicated **Remotes** section that lists configured remotes separately from remote-tracking branches so fetch/push URLs are manageable directly from the tree
- Added remote management commands to add, fetch, fetch with prune, rename, update fetch/push URLs, open a remote homepage, copy fetch/push URLs, and remove remotes without leaving VS Code
- Added `gitBranchesPanel.showRemotesSection` as the original Remotes visibility toggle; it is now deprecated in favor of `gitBranchesPanel.sections.remotes.visible`
- Added per-remote inline and context actions, plus a repository-level **Add remote…** advanced action for discoverability even when the section is hidden or empty
- Added richer remote metadata loading from `git remote -v`, including default-remote detection and provider labeling when hosted URLs are recognized
- Expanded automated coverage with command, tree presentation, manifest, and Git-backed remote mutation tests for the new remote management workflows
- Added worktree maintenance commands to prune stale worktree metadata, lock and unlock linked worktrees, copy worktree refs, and open worktrees directly in a terminal
- Added worktree state-aware menu visibility so locked and prunable worktrees expose the right maintenance actions while rename/remove stay hidden until the worktree is in a safe state
- Added worktree icon and context updates for locked and prunable worktrees, while preserving detached and current-worktree cues already shown in descriptions and tooltips
- Added repository-level and Worktree-section prune entry points so stale worktree metadata can be cleaned up even when you are not interacting with a specific worktree row
- Expanded automated coverage with command, manifest, tree-presentation, and Git-backed worktree maintenance tests for prune/lock/unlock/ref-copy/terminal workflows
- Added guided **Create Tag...** flows that choose the target ref, tag type, name, annotation message, and optional immediate push target instead of only creating lightweight tags from one input box
- Added `gitBranchesPanel.tags.defaultType`, `gitBranchesPanel.tags.pushAfterCreate`, and `gitBranchesPanel.tags.requireMessageForAnnotated` so release-focused tag workflows can be tuned without leaving the extension settings UI
- Added support for annotated tags, signed annotated tags, single-tag pushes, remote tag deletion, tag-vs-current comparisons, tag detail views, and copying a tag's peeled target SHA
- Added on-demand tag metadata loading so **Show Tag Details** can surface the tag type, target SHA, author metadata, annotation message, and signature state
- Added advanced branch operations for **Rebase Current onto Selected**, **Rebase Selected onto Current**, **Squash Merge into Current**, **Reset Current to Selected...**, **Force Push with Lease**, and **Advanced Branch Operations...**
- Moved the advanced branch commands directly into **More Branch Actions...** by default, and added opt-in `branchContextMenu.show*` settings for surfacing each one back in the first-level branch context menu when preferred
- Added codicon labels to the repository-level **More Actions** quick pick so entries such as compare, add remote, prune, fetch, and refresh are easier to scan visually
- Added safety checks for advanced branch operations, including in-progress Git operation detection, dirty-working-tree prompts, reset mode selection, and optional post-rewrite force-push flows with lease protection
- Reused the existing temporary-worktree sync pattern for non-current branch rebases so rewritten branches can be updated without disturbing the user's active checkout
- Refreshed inline sync cues so incoming divergence uses blue markers and outgoing divergence uses green markers directly in branch labels
- Expanded automated coverage with command, manifest, tree-loader, presentation, and Git-backed tests for section visibility, richer tag workflows, advanced branch operations, and the new sync label presentation

## [1.7.0] - 2026-06-08

- Added a **Hooks** section that appears only when the current repository has configured local `.git/hooks` scripts or shared hooks via `core.hooksPath`
- Added hook state indicators plus **Enable Hook**, **Disable Hook**, and **Edit Hook** actions so configured hooks can be managed directly from the tree
- Added **Enable All Hooks** and **Disable All Hooks** inline actions on the **Hooks** section header for one-click bulk hook toggling
- Made the Hooks section bulk actions conditional, so **Enable All Hooks** only appears when something is disabled and **Disable All Hooks** only appears when something is enabled, and double-clicking a hook now opens **Edit Hook**
- Added hook detection and coverage for local-vs-shared hook discovery, section visibility, hover/context-menu contributions, and hook command behavior
- Added **Rename Worktree...** to linked worktree context menus so you can rename a specific worktree in place without removing and recreating it
- Added a `renameWorktree` Git helper backed by `git worktree move`, plus command/test coverage for successful linked-worktree moves
- Kept the rename action unavailable for the current worktree, matching Git's own limitations around moving the actively open worktree

## [1.6.0] - 2026-06-08

- Added `gitBranchesPanel.branchContextMenu.primaryActions` so branch right-click actions can be reordered or hidden from settings, while **More Branch Actions...** still remains the full fallback picker
- Renamed **Stash Silently** to **Stash all changes silently** while keeping the existing `gitBranchesPanel.stashSilently` command id for backward compatibility
- Moved the default stash shortcut out of the Branches view toolbar and into the built-in **Changes** view title bar through the stable `scm/title` menu contribution point
- Added three optional stash commands/buttons, disabled by default: **Stash staged changes silently**, **Stash all changes**, and **Stash staged changes**
- Added optional-message prompts for the non-silent stash commands and SCM-aware repository resolution so stash buttons target the correct Git repository in multi-repository workspaces
- Added inline hover actions for the **Local**, **Remote**, **Stash**, **Worktree**, and **Tags** section headers, including **Sync All Branches**, **Pull All Branch Changes**, **Apply Latest Stash**, and section-level tag/worktree creation shortcuts
- Added inline hover actions on individual worktree items for **Open Worktree** and **Open Worktree in New Window**
- Added inline hover actions on individual tag items for **Checkout Tag** and **Delete Tag**
- Added inline hover actions on individual stash items for **Pop Stash**, **Apply Stash**, and **Drop Stash**
- Added matching section context-menu entries where that improved discoverability for the new hover actions
- Changed `gitBranchesPanel.showCurrentBranchInfo` to default to `false`, so the current-branch banner starts hidden unless you opt back in
- Documented the stable-API limitation that prevents custom buttons from being placed directly inside the built-in Commit button row, so the implementation uses the Changes view title bar instead
- Removed the duplicate current-branch indicator from the VS Code status bar so the extension no longer repeats VS Code's built-in branch label
- Deprecated `gitBranchesPanel.showStatusBarBranchAction`; the setting now has no effect because the extension no longer contributes a status bar action

## [1.5.0] - 2026-06-07

- Local branches whose tracked upstream no longer exists are now shown with a warning color so they are visually distinct from healthy branches
- Added **Prune Local Branches with Missing Upstream** command to the Local section context menu
- Improved the branch tooltip to clearly separate "no upstream configured" from "tracked upstream was deleted" states
- Added inline buttons next to branch names for checkout, create new branch from selected and checkout, and delete
- Inline buttons adapt to branch type — sync/publish, checkout, create-new-branch, and delete appear where appropriate
- Added `missingUpstreamBranch` context value for finer-grained inline button control on branches with deleted upstreams
- Added context menu actions to create a worktree directly from a local branch or a detached worktree from a tag without first checking out that ref
- Added a branch context menu action to cherry-pick the selected branch into the currently checked out branch
- Added a Stash section action to pop the latest stash in one click
- Added `gitBranchesPanel.protectedBranchNames` with default safeguards for `main`, `master`, and `develop`, and enforced it across single-branch and bulk delete flows
- Added `gitBranchesPanel.newBranchPrefixes` with default `feature`, `bugfix`, and `hotfix` entries to prefill new branch names from common folder prefixes
- Added inline pin/unpin buttons for branches, stashes, and worktrees, and keep pinned items sorted to the top of their section
- Added a spinning inline branch-action indicator while sync or publish operations are in progress
- Fixed inline checkout, create-branch, and delete buttons so publishable branches and missing-upstream branches get the same quick-action coverage as regular local branches

## [1.4.1] - 2026-06-06

- Classified remote-branch delete failures so local `pre-push` hook blocks, stale remote-tracking refs, remote-side rejections, and generic auth/network problems no longer collapse into one generic error path
- Added **Retry Without Hook…** for remote branch deletes blocked by a local `pre-push` hook, using `git push --no-verify` only after an explicit modal confirmation
- Marked remote-tracking refs whose remote is no longer configured as stale in the tree, disabled normal remote delete for them, and added **Remove Stale Tracking Ref** cleanup
- Prevented stale remote-tracking refs from being included in descendant remote-folder deletes, reporting them as skipped cleanup candidates instead
- Hardened remote ref parsing so symbolic refs such as `origin/HEAD` are never treated as deletable remote branches

## [1.4.0] - 2026-06-06

- Branch creation now quietly sanitizes entered names into valid Git branch names instead of warning on spaces or passing invalid names through to Git, while rejecting inputs that sanitize to nothing instead of silently creating a generic fallback branch
- Added `gitBranchesPanel.normalizeNewBranchNames` to optionally apply extra lowercase kebab-case normalization on top of the default sanitization, stripping special characters other than `-` while preserving `/` folder separators
- Applied normalization only to branch creation flows (`New Branch`, `New Branch from Selected`, and `New Branch from Selected and Checkout`), leaving rename and tag naming behavior unchanged
- Added cleanup for common invalid Git ref patterns such as spaces, duplicate separators, invalid punctuation, leading/trailing dashes, and `.lock` suffixes during branch creation

## [1.3.0] - 2026-06-06

- Added scope-aware folder context menus for Local, Remote, and Tags groups
- Added bulk local-folder actions to sync or delete all descendant branches while automatically skipping the current branch during bulk deletes
- Added bulk remote-folder and tag-folder delete actions for descendant branches and tags
- Added a `...` toolbar button with advanced repository actions, including pruning local branches whose tracked upstream no longer exists
- Fixed folder identity collisions across sections by making folder tree items section-aware end-to-end
- Refreshed the marketplace icon with a cleaner high-resolution PNG for sharper rendering in the Extensions UI
- Added settings to show or hide each toolbar quick action independently
- Added a setting to hide the status bar sync/publish action for the current branch
- Added separate publish actions for local branches that do not yet track a live upstream
- Added a local-folder action to push descendant branches while publishing unpublished ones
- Added a `Settings` toolbar quick action that opens this extension's settings directly
- Added a `More Branch Actions...` context action that opens an iconized Quick Pick for branch commands

## [1.2.0] - 2026-06-05

- Improved first-load performance by loading the Local section first instead of eagerly loading every section at startup
- Added lazy loading for Remote, Stash, Worktree, and Tags so section contents are loaded only when expanded
- Changed the default tree expansion state so Local starts expanded while other sections and folders start collapsed
- Reduced unnecessary refresh work by targeting only already loaded sections during auto-refresh events
- Removed the duplicate initial refresh path so the tree does less work during activation

## [1.1.0] - 2026-06-05

- Added a local-branch context menu action to create a tag on the selected branch
- Added `gitBranchesPanel.showCurrentBranchInfo` to hide or show the current-branch summary above the tree view
- Added a Tags section context menu action to push all local tags to a remote
- Split toolbar fetching into `Fetch All` and `Fetch All (Prune)` actions
- Added a Stash section between Remote and Tags
- Added stash context actions to apply, pop, and drop stashes
- Added a `Stash Silently` toolbar action for tracked and untracked files
- Added a Worktree section between Stash and Tags with common worktree actions
- Prioritized incoming/outgoing sync badges so they stay visible for long branch names
- Added a branch context action to compare any local or remote branch with the currently checked out branch

## [1.0.0] - 2026-06-05

- Added local, remote, and tags sections to the tree view
- Added folder-first ordering inside grouped tree sections
- Added automatic refresh after syncing a branch
- Added remote branch context actions for checkout, copy, and delete
- Added tag context actions for checkout, copy, and delete

## [0.0.1] - 2026-06-05

- Initial open-source repository setup for `Git Branches Panel`
- Tree view for local branches with folder grouping
- Sync badges for ahead/behind branch state
- Sync current or non-current branches with their upstream
- Merge a selected branch into the current branch
- Quick actions for fetch, refresh, branch creation, checkout, rename, copy, and delete
