#!/usr/bin/env bash
# Zero-bloat git worktree helper for EasyDatabase (Tauri + Rust + Bun).
# Usage: bun run wt <command> [args]
set -euo pipefail

COMMON_DIR="$(git rev-parse --path-format=absolute --git-common-dir)"
MAIN_WT="$(cd "$COMMON_DIR/.." && pwd)"
CUR_WT="$(git rev-parse --show-toplevel)"
WORKTREES_DIR="$MAIN_WT/.worktrees"
SHARED_TARGET="$MAIN_WT/src-tauri/target"
BUN_VOL_CACHE="$MAIN_WT/.cache/bun"
HOOK_SRC="$MAIN_WT/scripts/git-hooks/post-checkout"
HOOK_DST="$COMMON_DIR/hooks/post-checkout"

usage() {
  cat <<'EOF'
EasyDatabase worktree manager (zero-bloat shared Cargo target + node_modules)

Usage:
  bun run wt setup                   Install local shared Cargo config + git post-checkout hook
  bun run wt new <branch> [base]     Create worktree in .worktrees/<slug> (default base: main)
  bun run wt list                    Show worktrees, disk usage, shared caches, and free space
  bun run wt rm <name-or-path>       Safely remove a worktree (refuses if dirty)
  bun run wt install-deps            Install isolated node_modules via same-volume Bun cache
  bun run wt prune                   Prune stale worktrees, merged branches, and incremental cache
  bun run wt doctor [--fix]          Audit (and optionally fix) duplicate targets / node_modules
EOF
}

slugify() {
  printf '%s' "$1" | tr '/: ' '---' | tr -cd 'A-Za-z0-9._-'
}

ensure_cargo_config() {
  local dir="$1"
  mkdir -p "$dir/.cargo"
  cat > "$dir/.cargo/config.toml" <<EOF
# Local-only Cargo config (gitignored).
# Shares one target directory across the main checkout and all linked git worktrees
# so parallel worktrees do not duplicate 4-10 GB of compiled Rust dependencies.
[build]
target-dir = "$SHARED_TARGET"
EOF
}

cmd_setup() {
  ensure_cargo_config "$MAIN_WT"
  echo "Configured shared Cargo target-dir -> $SHARED_TARGET"

  if [ -f "$HOOK_SRC" ]; then
    chmod +x "$HOOK_SRC"
    cp "$HOOK_SRC" "$HOOK_DST"
    chmod +x "$HOOK_DST"
    echo "Installed git hook -> $HOOK_DST"
  else
    echo "Warning: hook source not found at $HOOK_SRC" >&2
  fi
}

cmd_new() {
  local branch="${1:-}"
  local base="${2:-main}"
  if [ -z "$branch" ]; then
    echo "Error: branch name required." >&2
    usage
    exit 1
  fi

  if [ ! -f "$MAIN_WT/.cargo/config.toml" ] || [ ! -x "$HOOK_DST" ]; then
    cmd_setup
  fi

  local slug
  slug="$(slugify "$branch")"
  local dest="$WORKTREES_DIR/$slug"

  if [ -e "$dest" ]; then
    echo "Error: worktree path already exists: $dest" >&2
    exit 1
  fi

  mkdir -p "$WORKTREES_DIR"
  if git show-ref --verify --quiet "refs/heads/$branch"; then
    git worktree add "$dest" "$branch"
  else
    git worktree add -b "$branch" "$dest" "$base"
  fi

  echo ""
  echo "Worktree ready: $dest"
  echo "  Cargo target : shared ($SHARED_TARGET)"
  if [ -L "$dest/node_modules" ]; then
    echo "  node_modules : symlinked (0 bytes)"
  else
    echo "  node_modules : not symlinked (run 'bun run wt install-deps' inside it)"
  fi
}

cmd_list() {
  echo "=== Git Worktrees ==="
  local wt_path="" wt_branch=""
  while IFS= read -r line; do
    case "$line" in
      worktree\ *)
        wt_path="${line#worktree }"
        wt_branch="(detached)"
        ;;
      branch\ *)
        wt_branch="${line#branch refs/heads/}"
        ;;
      "")
        if [ -n "$wt_path" ]; then
          print_wt_row "$wt_path" "$wt_branch"
          wt_path=""
        fi
        ;;
    esac
  done < <(git worktree list --porcelain && echo "")

  echo ""
  echo "=== Shared Caches & Disk ==="
  if [ -d "$SHARED_TARGET" ]; then
    printf "  %-28s %s\n" "Shared Cargo target:" "$(du -sh "$SHARED_TARGET" | awk '{print $1}')"
  else
    printf "  %-28s %s\n" "Shared Cargo target:" "0B (not built yet)"
  fi
  if [ -d "$MAIN_WT/node_modules" ]; then
    printf "  %-28s %s\n" "Shared node_modules:" "$(du -sh "$MAIN_WT/node_modules" | awk '{print $1}')"
  fi
  if [ -d "$BUN_VOL_CACHE" ]; then
    printf "  %-28s %s\n" "Same-volume Bun cache:" "$(du -sh "$BUN_VOL_CACHE" | awk '{print $1}')"
  fi
  printf "  %-28s %s\n" "Volume free space:" "$(df -h "$MAIN_WT" | awk 'NR==2 {print $4 " free / " $2 " (" $5 " used)"}')"
}

print_wt_row() {
  local p="$1"
  local b="$2"
  local role="linked"
  [ "$p" = "$MAIN_WT" ] && role="main"

  local dirty="clean"
  if [ -n "$(git -C "$p" status --porcelain 2>/dev/null || true)" ]; then
    dirty="dirty"
  fi

  local nm_state="none"
  if [ -L "$p/node_modules" ]; then
    nm_state="symlink"
  elif [ -d "$p/node_modules" ]; then
    nm_state="local($(du -sh "$p/node_modules" | awk '{print $1}'))"
  fi

  local target_warn=""
  if [ "$p" != "$MAIN_WT" ] && [ -d "$p/src-tauri/target" ]; then
    target_warn=" [DUPLICATE TARGET: $(du -sh "$p/src-tauri/target" | awk '{print $1}')]"
  fi

  local size="?"
  if [ "$p" = "$MAIN_WT" ]; then
    size="$(du -sh "$p" | awk '{print $1}')"
  else
    size="$(du -sh "$p" | awk '{print $1}')"
  fi

  printf "  [%s] %-32s %-7s %-14s %s%s\n" "$role" "$b" "$dirty" "nm:$nm_state" "$size  $p" "$target_warn"
}

cmd_rm() {
  local arg="${1:-}"
  if [ -z "$arg" ]; then
    echo "Error: specify worktree name (in .worktrees/) or path." >&2
    exit 1
  fi

  local target="$arg"
  if [ ! -d "$target" ] && [ -d "$WORKTREES_DIR/$arg" ]; then
    target="$WORKTREES_DIR/$arg"
  fi
  if [ ! -d "$target" ]; then
    local slug
    slug="$(slugify "$arg")"
    if [ -d "$WORKTREES_DIR/$slug" ]; then
      target="$WORKTREES_DIR/$slug"
    fi
  fi

  if [ ! -d "$target" ]; then
    echo "Error: worktree not found: $arg" >&2
    exit 1
  fi

  target="$(cd "$target" && pwd)"
  if [ "$target" = "$MAIN_WT" ]; then
    echo "Error: refusing to remove the main checkout." >&2
    exit 1
  fi

  if [ -n "$(git -C "$target" status --porcelain)" ]; then
    echo "Error: worktree has uncommitted changes. Commit/stash or remove manually: $target" >&2
    git -C "$target" status --short >&2
    exit 1
  fi

  # Remove local ignored files created for worktree sharing before git worktree remove
  if [ -L "$target/node_modules" ]; then
    rm -f "$target/node_modules"
  fi
  if [ -f "$target/.cargo/config.toml" ]; then
    rm -f "$target/.cargo/config.toml"
    rmdir "$target/.cargo" 2>/dev/null || true
  fi

  git worktree remove "$target"
  echo "Removed worktree: $target"
}

cmd_install_deps() {
  if [ "$CUR_WT" = "$MAIN_WT" ]; then
    mkdir -p "$BUN_VOL_CACHE"
    BUN_INSTALL_CACHE_DIR="$BUN_VOL_CACHE" bun install
    return
  fi

  if [ -L "$CUR_WT/node_modules" ]; then
    rm -f "$CUR_WT/node_modules"
  fi
  mkdir -p "$BUN_VOL_CACHE"
  echo "Installing dependencies using same-volume APFS cache ($BUN_VOL_CACHE)..."
  BUN_INSTALL_CACHE_DIR="$BUN_VOL_CACHE" bun install
}

cmd_prune() {
  echo "1. Pruning stale worktree metadata..."
  git worktree prune -v

  echo "2. Deleting local branches already merged into main..."
  local merged
  merged="$(git branch --merged main | grep -vE '^\*|^\s*main$' || true)"
  if [ -n "$merged" ]; then
    printf '%s\n' "$merged" | xargs -n 1 git branch -d
  else
    echo "   No merged branches to delete."
  fi

  echo "3. Cleaning Rust incremental cache (keeps compiled external crates intact)..."
  if [ -d "$SHARED_TARGET/debug/incremental" ]; then
    local inc_size
    inc_size="$(du -sh "$SHARED_TARGET/debug/incremental" | awk '{print $1}')"
    rm -rf "$SHARED_TARGET/debug/incremental"
    echo "   Freed $inc_size from src-tauri/target/debug/incremental"
  else
    echo "   No incremental cache present."
  fi

  echo "4. Running git gc --auto..."
  git gc --auto
  echo "Done."
}

cmd_doctor() {
  local fix=0
  [ "${1:-}" = "--fix" ] && fix=1
  local issues=0

  if [ -f "$MAIN_WT/.cargo/config.toml" ] && grep -q "$SHARED_TARGET" "$MAIN_WT/.cargo/config.toml"; then
    echo "[OK] Shared Cargo config present ($MAIN_WT/.cargo/config.toml)"
  else
    echo "[WARN] Missing or mismatched $MAIN_WT/.cargo/config.toml"
    issues=$((issues + 1))
    [ "$fix" = 1 ] && ensure_cargo_config "$MAIN_WT" && echo "  -> Fixed."
  fi

  if [ -x "$HOOK_DST" ]; then
    echo "[OK] Git post-checkout hook installed ($HOOK_DST)"
  else
    echo "[WARN] Git post-checkout hook missing ($HOOK_DST)"
    issues=$((issues + 1))
    [ "$fix" = 1 ] && cmd_setup && echo "  -> Fixed."
  fi

  local wt_path=""
  while IFS= read -r line; do
    case "$line" in
      worktree\ *)
        wt_path="${line#worktree }"
        if [ "$wt_path" != "$MAIN_WT" ] && [ -d "$wt_path" ]; then
          if [ -d "$wt_path/src-tauri/target" ]; then
            local tsize
            tsize="$(du -sh "$wt_path/src-tauri/target" | awk '{print $1}')"
            echo "[WARN] Duplicate Cargo target ($tsize) in $wt_path/src-tauri/target"
            issues=$((issues + 1))
            if [ "$fix" = 1 ]; then
              rm -rf "$wt_path/src-tauri/target"
              case "$wt_path" in
                "$MAIN_WT"/*) ;;
                *) ensure_cargo_config "$wt_path" ;;
              esac
              echo "  -> Removed duplicate target and wired shared Cargo target."
            fi
          fi
          if [ -d "$wt_path/node_modules" ] && [ ! -L "$wt_path/node_modules" ] && cmp -s "$wt_path/bun.lock" "$MAIN_WT/bun.lock"; then
            local nsize
            nsize="$(du -sh "$wt_path/node_modules" | awk '{print $1}')"
            echo "[WARN] Duplicate node_modules ($nsize) in $wt_path (bun.lock matches main)"
            issues=$((issues + 1))
            if [ "$fix" = 1 ]; then
              rm -rf "$wt_path/node_modules"
              ln -s "$MAIN_WT/node_modules" "$wt_path/node_modules"
              echo "  -> Replaced with zero-byte symlink."
            fi
          fi
        fi
        ;;
    esac
  done < <(git worktree list --porcelain)

  if [ "$issues" -eq 0 ]; then
    echo "All checks passed."
  elif [ "$fix" -eq 0 ]; then
    echo "Found $issues issue(s). Run 'bun run wt doctor --fix' to resolve."
  fi
}

case "${1:-help}" in
  setup)        shift; cmd_setup "$@" ;;
  new|add)      shift; cmd_new "$@" ;;
  list|ls)      shift; cmd_list "$@" ;;
  rm|remove)    shift; cmd_rm "$@" ;;
  install-deps) shift; cmd_install_deps "$@" ;;
  prune)        shift; cmd_prune "$@" ;;
  doctor)       shift; cmd_doctor "$@" ;;
  help|-h|--help) usage ;;
  *)
    echo "Unknown command: $1" >&2
    usage
    exit 1
    ;;
esac
