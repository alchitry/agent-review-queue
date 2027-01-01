# Agent Review Queue (RustRover / JetBrains Plugin)

Review code produced by remote AI coding agents directly in **RustRover** (and other JetBrains IDEs with `Git4Idea`) **without clogging up GitHub** with draft PRs, branch sprawl, or unnecessary CI runs.

Instead of pushing normal branches (`refs/heads/*`), remote agents push to custom Git refs under `refs/review/*`. GitHub stores those commits silently—no branch UI clutter, no PR notifications, no branch-push CI triggers—while this plugin gives you a native review inbox, side-by-side diff preview, and a persistent Git worktree runner right inside your IDE.

## Features

- **Agent Review Tool Window:** Automatically fetches and prunes `refs/review/*` into `refs/remotes/review/*` using your IDE's configured Git executable, SSH keys, and credential helpers.
- **State-Aware, Sortable Queue:** Filter by `ready/`, `approved/`, `merged/`, `rework/`, `wip/`, or all states, and click any column header (`State`, `Ref`, `Updated`, `Subject`) to sort.
- **Native Diff Before Checkout:** Inspect all changed files in JetBrains' native Diff Viewer (`origin/main...<ref>`) before checking out any code or triggering a Cargo reload.
- **Build/Script Change Warnings:** Automatically flags modified build files (`Cargo.toml`, `build.rs`, `.cargo/config.toml`, `Makefile`, `*.sh`, `.github/workflows/*`, etc.) before you run agent code locally.
- **Persistent Review Worktree:** Checks out any review ref into a dedicated worktree (default `../<repo>-review`) so your main checkout, Cargo `target/`, and RustRover index remain untouched. Clicking **Open Window** or **Run Command** automatically checks out the selected ref first if needed.
- **Batch Integration, Merged Detection & One-Click Cleanup:**
  - **Approve:** Move reviewed refs to `refs/review/approved/<slug>` to clear your `Ready` inbox.
  - **Integrate Approved (N)...:** Select approved refs and either copy a ready-to-paste **Integrator Agent Prompt**, **Merge Locally in Worktree** onto a single integration branch (with 1-click push and conflict resolution in RustRover), or **Delete Checked Refs** in bulk after your batch PR merges.
  - **Merged State & Clean Up Merged (N)...:** Refs whose commits have landed in your base branch are automatically detected as `Merged` on fetch (and squash-merged refs can be moved to `refs/review/merged/<slug>` via **Mark Merged**). Click **Clean Up Merged (N)...** to delete all merged remote refs in one push.
  - **Needs Rework:** Move refs to `refs/review/rework/<slug>` with optional notes typed in the non-blocking **Rework Notes** box (stored as a lightweight review commit) and copy a rework prompt for the agent.
  - **Promote to Branch:** Push a single reviewed ref to a normal `refs/heads/<branch>` and optionally clean up the review ref.
  - **Push Worktree Tweaks Back / Discard:** Push local worktree commits back to the same `refs/review/...` ref or delete unwanted remote refs.
- **Desktop Notifications:** Optional IDE balloon notifications when new or updated `ready/*` refs arrive during background polling.

## Remote Agent Convention

Drop this snippet into your repository's `AGENTS.md` (or agent instructions) so remote agents publish straight into your review queue:

```markdown
## Publishing Work for Desktop Review
When your task is ready for human desktop review, do NOT open a PR or push to `refs/heads/*`.
Instead:
1. Run all local checks/tests and commit your changes.
2. Include these trailers at the end of your tip commit message:
   - `Agent: <agent-name>`
   - `Checks-Passed: <commands you ran>`
   - `Manual-Test: <short instructions for what to verify on desktop>`
3. Push to a custom review ref:
   `git push -f origin HEAD:refs/review/ready/<short-task-slug>`
   (Use `refs/review/wip/<slug>` while work is still in progress.)
```

## Installing & Automatic Updates

### Option 1: Install & Auto-Update from GitHub (Recommended)

Every push to `main` publishes the latest plugin ZIP and `updatePlugins.xml` to [GitHub Releases](https://github.com/alchitry/agent-review-queue/releases/latest).

1. In RustRover (or any JetBrains IDE), open **Settings → Plugins → ⚙️ → Manage Plugin Repositories...**
2. Click **+** and add:
   ```text
   https://github.com/alchitry/agent-review-queue/releases/latest/download/updatePlugins.xml
   ```
3. Click **OK**, switch to the **Marketplace** tab, search for **Agent Review Queue**, and click **Install** (or **Update** if already installed).
4. Restart RustRover and open the **Agent Review** tool window at the bottom. Future releases will show up automatically in RustRover's normal plugin updates.

### Option 2: Build from Source

Requires **JDK 21**.

```bash
# Build installable plugin ZIP (build/distributions/agent-review-queue-*.zip)
./gradlew buildPlugin

# Run unit tests
./gradlew test

# Launch a sandboxed RustRover instance with the plugin loaded
./gradlew runIde
```

To install a locally built ZIP:
1. Open **Settings → Plugins → ⚙️ → Install Plugin from Disk...**
2. Select `build/distributions/agent-review-queue-<version>.zip`.
3. Restart RustRover and open the **Agent Review** tool window at the bottom.

## Settings

Configure per-project options under **Settings → Tools → Agent Review Queue**:

| Setting | Default | Description |
| :--- | :--- | :--- |
| Remote name | `origin` | Git remote hosting custom review refs |
| Ref prefix | `refs/review/` | Custom Git ref namespace |
| Diff base ref | `origin/main` | Base ref for diff previews (auto-falls back to `origin/master`, `main`, `master`, `HEAD`) |
| Worktree directory | *(empty)* | Custom path, or leave empty for `../<repo-name>-review` |
| Quick run/test command | `cargo test` | Default command executed inside the review worktree |
| Auto-fetch interval | `60` sec | Background polling cadence (`0` disables auto-polling) |
| Notify on `ready/*` updates | `true` | Show IDE balloon notifications for new/updated ready refs |
| Delete ref after promote | `true` | Automatically remove remote `refs/review/...` after promoting to a branch |

## Mobile / Android Web App (PWA)

A zero-backend, mobile-first Progressive Web App lives in [`web/`](web/) and deploys automatically to GitHub Pages:

- **URL:** `https://alchitry.github.io/agent-review-queue/`
- **Install on Android:** Open the URL in Chrome, tap **⋮ → Add to Home screen → Install** (or tap the in-app **Install** button) to run full-screen with Android Back-button navigation.
- **Public repos work out of the box** in read-only mode (queue filtering, trailer cards, build-file warnings, unified diffs, commit history, and full repository file browsing).
- **Review actions & private repos:** Open **Settings (⚙️)** and paste a GitHub Fine-grained Personal Access Token scoped to **Contents: Read and write** on your chosen repositories. The token stays strictly in your browser's `localStorage` and talks directly to `api.github.com` to support:
  - **Approve** (`refs/review/approved/<slug>`)
  - **Request Rework** with feedback notes (creates the same empty `Rework requested:` / `Rework-Reason:` tip commit as the JetBrains plugin and copies a ready-to-paste Agent Rework Prompt)
  - **Move State** (`ready`, `approved`, `rework`, `wip`, `merged`), **Promote to Branch**, and **Delete / Clean Up Merged Refs**
  - **Batch prompts:** 1-tap **Copy Rework All Prompt** and **Copy Integrate Approved Prompt**

### Developing & Testing the Web App Locally

```bash
# Run web parser & GitHub API unit tests (Node 22+)
node --test web/test/*.test.js

# Serve locally on http://localhost:8080
python3 -m http.server -d web 8080
```

