# Git Safety in a Shared Multi-Repo `devvm`

Normally, `devvm` mounts a single Git repository at the VM root and protects that repository's `.git/hooks`, `.git/config`, and `.git/attributes` from host-side code execution.

When you use **one shared `devvm`** mounted on a parent folder (`~/agent-workspace/`) containing multiple repositories, `devvm` cannot automatically know about every nested `<repo>/.git` directory. This document covers how this toolkit closes that gap.

---

## 1. Prefer `add-clone` Over `add-worktree`

`./bin/sandbox-repo` supports two ways to add a repo to `~/agent-workspace/`:

- **`add-clone` (Recommended):** Creates a full independent Git clone inside `~/agent-workspace/<repo>`.
  - The agent has zero access to your host repository's `.git/` directory.
  - Even if a compromised agent rewrites `.git/config` or `.git/hooks` inside the clone, your primary host repository is untouched.
- **`add-worktree`:** Lighter on disk, but `.git` is a pointer file referencing the main host repo's `.git/worktrees/<name>` directory. Because the host repo lives outside `~/agent-workspace/`, the VM cannot traverse to it, which can also cause `git` operations inside the VM to fail unless the parent `.git` dir is mounted (which you do **not** want).

**Recommendation:** Use `add-clone` for all agent work.

---

## 2. Pulling Agent Changes Safely Back to Your Host Repo

Never run `git` commands directly inside an untrusted clone on your macOS host without disabling hooks. Instead, fetch from your **trusted host repo**:

```bash
# From your trusted host repo (e.g. ~/Documents/repositories/my-api):
git -c core.hooksPath=/dev/null fetch ~/agent-workspace/my-api HEAD:agent/feature-branch

# Review the diff on the host before merging
git diff main..agent/feature-branch
```

Because `git fetch` only transfers Git objects (commits, trees, blobs) and never executes hooks from the remote repository, your macOS host cannot be compromised by a tampered `.git/hooks` or `.git/config` inside `~/agent-workspace/my-api`.

---

## 3. Additional Hardening Applied by This Toolkit

- `sandbox-repo add-clone` automatically sets `core.hooksPath=/dev/null` on every workspace clone.
- `sandbox-audit` checks every repo in `~/agent-workspace/` to verify `core.hooksPath` is still `/dev/null` and flags any plaintext `.env` files.
- `templates/varlock/pre-commit` can be installed in your **host** repositories to block `.env` files and run `varlock scan` before pushing.
