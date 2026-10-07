#!/usr/bin/env bash
# ==============================================================================
# SalesPro - One-Click Production Deploy & Database Sync Script
# ==============================================================================
# Usage:
#   ./deploy.sh                          # Deploys with a Claude-written message (timestamp if Claude is unavailable)
#   ./deploy.sh "Your commit message"    # Deploys with custom commit message
#   ./deploy.sh --skip-build             # Skip local frontend build verification
#   ./deploy.sh --no-ai                  # Skip Claude and use the timestamp message
#   ./deploy.sh --major                  # Big release: users press Update instead of
#                                        # getting it automatically at their next login
#
# Env:
#   DEPLOY_AI_TIMEOUT=90                 # Seconds to wait for Claude before falling back
#   DEPLOY_AI_MODEL=haiku                # Model used for the commit message
# ==============================================================================

set -e

# Colors
GREEN='\033[0;32m'
BLUE='\033[0;34m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
CYAN='\033[0;36m'
NC='\033[0m' # No Color

# Determine script root directory
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

log_info() {
  echo -e "${BLUE}ℹ ${NC}$1"
}

log_success() {
  echo -e "${GREEN}✔ ${NC}$1"
}

log_warn() {
  echo -e "${YELLOW}⚠ ${NC}$1"
}

log_error() {
  echo -e "${RED}✖ ${NC}$1"
}

echo -e "${CYAN}====================================================${NC}"
echo -e "${CYAN}        SalesPro Production Deployment & Sync       ${NC}"
echo -e "${CYAN}====================================================${NC}"

# Parse arguments
COMMIT_MSG=""
SKIP_BUILD=false
USE_AI=true
MAJOR_RELEASE=false

for arg in "$@"; do
  case $arg in
    --skip-build)
      SKIP_BUILD=true
      shift
      ;;
    --no-ai)
      USE_AI=false
      shift
      ;;
    --major)
      MAJOR_RELEASE=true
      shift
      ;;
    --help|-h)
      echo "Usage: ./deploy.sh [options] [\"commit message\"]"
      echo "Options:"
      echo "  --skip-build    Skip local npm run build verification"
      echo "  --no-ai         Use the timestamp commit message instead of asking Claude"
      echo "  --major         Big release: users press Update instead of auto-updating at login"
      echo "  --help, -h      Show this help message"
      exit 0
      ;;
    *)
      if [ -z "$COMMIT_MSG" ]; then
        COMMIT_MSG="$arg"
      fi
      ;;
  esac
done

FALLBACK_MSG="Deploy updates: $(date '+%Y-%m-%d %H:%M:%S')"

# Ask Claude Code for a commit message based on the staged diff.
# Prints the message on success; prints nothing and returns non-zero on any failure
# (CLI missing, not logged in, offline, timed out, or empty reply).
generate_ai_commit_msg() {
  command -v claude >/dev/null 2>&1 || return 1

  local timeout_s="${DEPLOY_AI_TIMEOUT:-90}"
  local model="${DEPLOY_AI_MODEL:-haiku}"
  local tmp_dir
  tmp_dir="$(mktemp -d)"
  local out_file="$tmp_dir/msg" input_file="$tmp_dir/input"

  {
    cat <<'PROMPT'
Write a git commit message for the staged changes below.

Rules:
- First line: imperative summary, at most 72 characters, no trailing period.
- Then a blank line and 1 to 6 short "- " bullets on what changed and why, only if the change is non-trivial.
- Describe behaviour, not file names, unless a file name is the point.
- No em dashes, no emojis, no markdown headings, no code fences, no preamble.
- Output only the commit message.

Staged files:
PROMPT
    git diff --cached --stat
    echo
    echo "Staged diff (may be truncated):"
    git diff --cached --no-color -U2 | head -c 60000
  } >"$input_file"

  claude -p \
    --model "$model" \
    --tools "" \
    --strict-mcp-config \
    --no-session-persistence \
    --output-format text \
    <"$input_file" >"$out_file" 2>/dev/null &
  local pid=$!

  local waited=0
  while kill -0 "$pid" 2>/dev/null; do
    if [ "$waited" -ge "$timeout_s" ]; then
      kill "$pid" 2>/dev/null
      wait "$pid" 2>/dev/null
      rm -rf "$tmp_dir"
      return 1
    fi
    sleep 1
    waited=$((waited + 1))
  done

  local rc=0
  wait "$pid" || rc=$?

  local msg=""
  if [ "$rc" -eq 0 ]; then
    # Drop stray code fences and leading/trailing blank lines.
    msg="$(grep -v '^```' "$out_file" | sed -e '/./,$!d' | sed -e :a -e '/^\n*$/{$d;N;ba' -e '}')"
  fi
  rm -rf "$tmp_dir"

  [ -n "$msg" ] || return 1
  printf '%s\n' "$msg"
}

# 1. Ensure we are in a Git repository
if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  log_error "Not inside a Git repository. Aborting."
  exit 1
fi

CURRENT_BRANCH="$(git branch --show-current 2>/dev/null || echo "main")"
log_info "Current git branch: ${CYAN}${CURRENT_BRANCH}${NC}"

# 2. Check Backend Syntax & Generate Prisma Client
log_info "Verifying backend files and Prisma client..."
cd "$ROOT_DIR/backend"
node -c src/server.js
node -c src/routes/products.js
node -c src/routes/reports.js
npx prisma generate >/dev/null 2>&1
log_success "Backend syntax verified and Prisma client generated."

# 3. Optional Local Database Migration Check
log_info "Checking database migration status..."
if [ -f .env ]; then
  set +e
  # Try applying migrations if database is directly accessible
  MIGRATE_OUT=$(npx prisma migrate deploy 2>&1)
  MIGRATE_EXIT=$?
  set -e
  if [ $MIGRATE_EXIT -eq 0 ]; then
    log_success "Database migrations applied successfully to PostgreSQL."
  else
    log_warn "Local direct DB connection skipped or restricted. Remote hosting will automatically run migrations and fixupDatabase() on deployment."
  fi
fi
cd "$ROOT_DIR"

# 4. Mark the release. Routine releases install themselves at the next login
#    behind a progress bar; major ones wait for the user to press Update.
printf '{\n  "major": %s\n}\n' "$MAJOR_RELEASE" > "$ROOT_DIR/pos-frontend/release.json"
if [ "$MAJOR_RELEASE" = true ]; then
  log_warn "Major release: users will be asked to press Update."
else
  log_info "Routine release: users get it automatically at their next login."
fi

# 5. Verify Frontend Build (unless skipped)
if [ "$SKIP_BUILD" = false ]; then
  log_info "Verifying frontend build (Vite)..."
  cd "$ROOT_DIR/pos-frontend"
  npm run build >/dev/null 2>&1
  log_success "Frontend build verified successfully."
  cd "$ROOT_DIR"
else
  log_warn "Frontend build verification skipped by flag."
fi

# 6. Git Status Check
CHANGES=$(git status --porcelain)
if [ -z "$CHANGES" ]; then
  log_warn "No unstaged or uncommitted changes detected in working tree."
  read -p "Do you want to force push current commits to GitHub anyway? (y/N) " -n 1 -r
  echo
  if [[ ! $REPLY =~ ^[Yy]$ ]]; then
    log_info "Nothing to push. Exiting."
    exit 0
  fi
else
  echo -e "\n${CYAN}Modified / New files to be deployed:${NC}"
  git status -s
  echo ""

  # 7. Stage changes
  log_info "Staging files for commit..."
  git add -u
  git add backend/prisma/
  git add backend/src/
  git add pos-frontend/src/
  git add pos-frontend/vite.config.js
  git add pos-frontend/release.json
  git add deploy.sh 2>/dev/null || true

  # 8. Commit changes
  if [ -z "$COMMIT_MSG" ] && [ "$USE_AI" = true ] && ! git diff --cached --quiet; then
    log_info "Asking Claude for a commit message (up to ${DEPLOY_AI_TIMEOUT:-90}s)..."
    set +e
    AI_MSG="$(generate_ai_commit_msg)"
    set -e
    if [ -n "$AI_MSG" ]; then
      COMMIT_MSG="$AI_MSG"
      log_success "Claude wrote the commit message."
    else
      log_warn "Claude unavailable or timed out. Using the default message."
    fi
  fi
  if [ -z "$COMMIT_MSG" ]; then
    COMMIT_MSG="$FALLBACK_MSG"
  fi

  # Untracked files outside the staged paths leave nothing to commit. Push
  # anyway, so commits left behind by a failed push still go out.
  if git diff --cached --quiet; then
    log_info "Nothing new to commit. Pushing existing commits."
  else
    echo -e "\n${CYAN}Commit message:${NC}"
    echo "$COMMIT_MSG"
    echo ""
    git commit -m "$COMMIT_MSG"
    log_success "Committed changes."
  fi
fi

# 9. Push to GitHub
log_info "Pushing to GitHub (${CURRENT_BRANCH})..."
git push origin "$CURRENT_BRANCH"
log_success "Pushed to origin/${CURRENT_BRANCH} successfully!"

echo -e "\n${GREEN}====================================================${NC}"
echo -e "${GREEN}      Deployment Pushed Successfully to GitHub      ${NC}"
echo -e "${GREEN}====================================================${NC}"
echo -e "Your hosting service (e.g. Render / Railway / Vercel) will:"
echo -e "  1. Pull the latest commit from origin/${CURRENT_BRANCH}."
echo -e "  2. Run 'prisma migrate deploy' to apply any new SQL migrations."
echo -e "  3. Start the server and run 'fixupDatabase()' automatically."
echo -e "  4. Build and serve the updated frontend."
echo -e ""
echo -e "${GREEN}All systems updated!${NC}\n"

