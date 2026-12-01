#!/usr/bin/env bash
set -euo pipefail

ORIG_ARGS=("$@")
SCRIPT_PATH="${BASH_SOURCE[0]}"
SCRIPT_DIR="$(cd "$(dirname "$SCRIPT_PATH")" && pwd)"
DEFAULT_REPO_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

FORCE_DEPLOY="false"
SHOW_STATUS="false"
RUN_DIAGNOSE="false"
FIX_PERMISSIONS="false"
DOCKER_NO_CACHE="${DOCKER_NO_CACHE:-false}"
AUTO_STASH="${AUTO_STASH:-true}"
GIT_SYNC_STRATEGY="${GIT_SYNC_STRATEGY:-ff-only}"
SELF_UPDATED="${AUTO_DEPLOY_SELF_UPDATED:-false}"
STASHED_LOCAL_CHANGES="false"
DETECTED_MODE="unknown"
LOCAL_SHORT="unknown"
REMOTE_SHORT="unknown"
APP_BUILD_NUMBER=""
APP_VERSION=""
APP_GIT_COMMIT="unknown"
APP_GIT_BRANCH=""
APP_BUILD_TIME=""
REPO_OWNER=""
REPO_GROUP=""
STATUS_WRITABLE="true"
LOCK_DIR=""

usage() {
  cat <<'EOF'
Usage: auto-deploy.sh [OPTIONS]

Fetches remote Git changes and deploys only when new commits exist or when the live
running build is behind Git HEAD (unless --force is passed).

Options:
  --status                Show local/remote Git state, active runtime mode, live /api/health & last deploy status
  --diagnose              Run full read-only diagnostics (Docker/systemd permissions, root-owned files, PATH, Git)
  --fix-permissions       Repair root-owned files in the repo/.git back to the repository owner (run with sudo)
  --force                 Run build & deploy even if HEAD matches upstream and live build matches
  --no-cache              Pass --no-cache to docker compose build (forces fresh container layers)
  --auto-stash            Automatically stash & re-apply tracked local config changes before pull (default)
  --no-auto-stash         Abort immediately if tracked files have local modifications
  --git-strategy <mode>   ff-only (default, safe) | reset (hard-reset branch to remote on history rewrite)
  -h, --help              Show this help message

Environment Variables:
  REPO_DIR                Git repository path (default: parent directory of scripts/)
  GIT_REMOTE              Git remote name (default: origin)
  GIT_BRANCH              Target branch (default: current branch, fallback: main)
  GIT_SYNC_STRATEGY       ff-only | reset (default: ff-only)
  AUTO_STASH              true | false (default: true)
  DEPLOY_MODE             auto | docker | systemd | custom (default: auto)
  APP_SERVICE             Systemd service name to restart in systemd mode (default: gpx-route-master.service)
  DEPLOY_CMD              Custom shell command run when DEPLOY_MODE=custom
  RUN_TESTS               true | false (default: false) -> runs 'npm run lint && npm test' before deploy
  DOCKER_NO_CACHE         true | false (default: false) -> bypass Docker layer cache during build
  HEALTH_URL              Live health endpoint verified after deploy (default: http://127.0.0.1:3000/api/health)
  VERIFY_HEALTH           true | false (default: true) -> confirm live /api/health reports deployed build & commit
  HEALTH_TIMEOUT_SEC      Max seconds to wait for healthy matching build (default: 45)
  LOCK_FILE               Lock path (default: <REPO_DIR>/.git/gpx-route-master-autodeploy.lock)
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --status)
      SHOW_STATUS="true"
      STATUS_WRITABLE="false"
      shift
      ;;
    --diagnose)
      RUN_DIAGNOSE="true"
      STATUS_WRITABLE="false"
      shift
      ;;
    --fix-permissions)
      FIX_PERMISSIONS="true"
      STATUS_WRITABLE="false"
      shift
      ;;
    --force)
      FORCE_DEPLOY="true"
      shift
      ;;
    --no-cache)
      DOCKER_NO_CACHE="true"
      shift
      ;;
    --auto-stash)
      AUTO_STASH="true"
      shift
      ;;
    --no-auto-stash)
      AUTO_STASH="false"
      shift
      ;;
    --git-strategy)
      if [[ $# -lt 2 || -z "${2:-}" ]]; then
        echo "Option '--git-strategy' requires a value: ff-only | reset" >&2
        exit 2
      fi
      GIT_SYNC_STRATEGY="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

enrich_path() {
  local extra_paths=(
    "/usr/local/sbin"
    "/usr/local/bin"
    "/usr/sbin"
    "/usr/bin"
    "/sbin"
    "/bin"
    "/opt/homebrew/bin"
  )

  # Include user-local bins and newest nvm Node version if present
  local candidate_homes=("${HOME:-}")
  local candidate_user
  for candidate_user in "${SUDO_USER:-}" "${REPO_OWNER:-}"; do
    [[ -n "$candidate_user" ]] || continue
    local user_home=""
    user_home="$(getent passwd "$candidate_user" 2>/dev/null | cut -d: -f6 || true)"
    [[ -n "$user_home" ]] && candidate_homes+=("$user_home")
  done

  local h nvm_bin
  for h in "${candidate_homes[@]}"; do
    [[ -n "$h" && -d "$h" ]] || continue
    [[ -d "${h}/.local/bin" ]] && extra_paths+=("${h}/.local/bin")
    [[ -d "${h}/.volta/bin" ]] && extra_paths+=("${h}/.volta/bin")
    [[ -d "${h}/.fnm/current/bin" ]] && extra_paths+=("${h}/.fnm/current/bin")
    if [[ -d "${h}/.nvm/versions/node" ]]; then
      while IFS= read -r nvm_bin; do
        [[ -d "$nvm_bin" ]] && extra_paths=("$nvm_bin" "${extra_paths[@]}")
      done < <(ls -1d "${h}/.nvm/versions/node/"*/bin 2>/dev/null | sort -V -r || true)
    fi
  done

  local dir
  for dir in "${extra_paths[@]}"; do
    if [[ -d "$dir" && ":${PATH}:" != *":${dir}:"* ]]; then
      PATH="${dir}:${PATH}"
    fi
  done
  export PATH
}

REPO_DIR="${REPO_DIR:-$DEFAULT_REPO_DIR}"
GIT_REMOTE="${GIT_REMOTE:-origin}"
DEPLOY_MODE="${DEPLOY_MODE:-auto}"
APP_SERVICE="${APP_SERVICE:-gpx-route-master.service}"
DEPLOY_CMD="${DEPLOY_CMD:-}"
RUN_TESTS="${RUN_TESTS:-false}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:3000/api/health}"
VERIFY_HEALTH="${VERIFY_HEALTH:-true}"
HEALTH_TIMEOUT_SEC="${HEALTH_TIMEOUT_SEC:-45}"

resolve_repo_owner() {
  if [[ -d "$REPO_DIR" ]]; then
    if stat -c '%U' "$REPO_DIR" >/dev/null 2>&1; then
      REPO_OWNER="$(stat -c '%U' "$REPO_DIR")"
      REPO_GROUP="$(stat -c '%G' "$REPO_DIR")"
    elif stat -f '%Su' "$REPO_DIR" >/dev/null 2>&1; then
      REPO_OWNER="$(stat -f '%Su' "$REPO_DIR")"
      REPO_GROUP="$(stat -f '%Sg' "$REPO_DIR")"
    fi
  fi
}

resolve_repo_owner
enrich_path

log() {
  printf '[%s] [auto-deploy] %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$*"
}

should_drop_to_repo_owner() {
  [[ ${EUID:-$(id -u)} -eq 0 ]] || return 1
  [[ -n "$REPO_OWNER" && "$REPO_OWNER" != "root" && "$REPO_OWNER" != "UNKNOWN" ]] || return 1
  id "$REPO_OWNER" >/dev/null 2>&1 || return 1
  return 0
}

run_as_repo_owner() {
  if should_drop_to_repo_owner; then
    local -a env_vars=(
      "PATH=${PATH}"
      "APP_BUILD_NUMBER=${APP_BUILD_NUMBER:-}"
      "APP_GIT_COMMIT=${APP_GIT_COMMIT:-}"
      "APP_GIT_BRANCH=${APP_GIT_BRANCH:-}"
      "APP_BUILD_TIME=${APP_BUILD_TIME:-}"
    )
    if command -v runuser >/dev/null 2>&1; then
      runuser -u "$REPO_OWNER" -- env "${env_vars[@]}" "$@"
      return $?
    elif command -v sudo >/dev/null 2>&1; then
      sudo -n -H -u "$REPO_OWNER" -- env "${env_vars[@]}" "$@"
      return $?
    fi
  fi
  "$@"
}

chown_to_repo_owner() {
  if should_drop_to_repo_owner && [[ -n "$REPO_GROUP" ]]; then
    local target
    for target in "$@"; do
      [[ -e "$target" || -L "$target" ]] && chown -h "${REPO_OWNER}:${REPO_GROUP}" "$target" 2>/dev/null || true
    done
  fi
}

repair_repo_ownership() {
  local verbose="${1:-false}"
  if ! should_drop_to_repo_owner; then
    if [[ "$verbose" == "true" ]]; then
      if [[ ${EUID:-$(id -u)} -ne 0 ]]; then
        die "--fix-permissions requires root privileges. Run: sudo $0 --fix-permissions"
      else
        log "Repository owner is '${REPO_OWNER:-root}'; no ownership reassignment needed."
      fi
    fi
    return 0
  fi

  local fixed_count=0
  # Only touch root-owned files in repo & .git (skip ./data to avoid rewriting large Garmin backups or DBs)
  if command -v find >/dev/null 2>&1; then
    fixed_count="$(find "$REPO_DIR" \( -path "${REPO_DIR}/data" -prune \) -o -uid 0 -print 2>/dev/null | wc -l | tr -d ' ')"
    if [[ "${fixed_count:-0}" -gt 0 ]]; then
      log "Fixing ownership of ${fixed_count} root-owned file(s) in repository back to ${REPO_OWNER}:${REPO_GROUP}..."
      find "$REPO_DIR" \( -path "${REPO_DIR}/data" -prune \) -o -uid 0 -exec chown -h "${REPO_OWNER}:${REPO_GROUP}" {} + 2>/dev/null || true
    elif [[ "$verbose" == "true" ]]; then
      log "No root-owned files found in repository (owner: ${REPO_OWNER}:${REPO_GROUP})."
    fi
  fi

  chown_to_repo_owner "${REPO_DIR}/data/deploy-status.json" "$LOCK_FILE"
}

count_root_owned_repo_files() {
  if [[ -z "$REPO_OWNER" || "$REPO_OWNER" == "root" ]] || ! command -v find >/dev/null 2>&1; then
    echo "0"
    return 0
  fi
  find "$REPO_DIR" \( -path "${REPO_DIR}/data" -prune \) -o -uid 0 -print 2>/dev/null | wc -l | tr -d ' '
}

git_repo() {
  run_as_repo_owner git -C "$REPO_DIR" -c "safe.directory=${REPO_DIR}" "$@"
}

extract_json_field() {
  local json="$1"
  local field="$2"
  if command -v node >/dev/null 2>&1; then
    node -e 'try { const d = JSON.parse(process.argv[1]); const v = d[process.argv[2]]; process.stdout.write(v === null || v === undefined ? "" : String(v)); } catch {}' "$json" "$field" 2>/dev/null || true
  elif command -v python3 >/dev/null 2>&1; then
    python3 -c 'import json,sys; d=json.loads(sys.argv[1]); v=d.get(sys.argv[2], ""); print("" if v is None else v, end="")' "$json" "$field" 2>/dev/null || true
  else
    printf '%s' "$json" | sed -n "s/.*\"${field}\"[[:space:]]*:[[:space:]]*\"\?\([^\",}]*\)\"\?.*/\1/p" | head -n 1
  fi
}

file_checksum() {
  local file="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$file" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$file" | awk '{print $1}'
  else
    cksum "$file" | awk '{print $1 "-" $2}'
  fi
}

resolve_package_version() {
  local pkg_file="${REPO_DIR}/package.json"
  if [[ ! -f "$pkg_file" ]]; then
    printf ''
    return 0
  fi
  if command -v node >/dev/null 2>&1; then
    node -e 'try { const fs = require("fs"); const p = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); process.stdout.write(String(p.version || "")); } catch {}' "$pkg_file" 2>/dev/null || true
  elif command -v python3 >/dev/null 2>&1; then
    python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("version",""), end="")' "$pkg_file" 2>/dev/null || true
  else
    sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$pkg_file" | head -n 1
  fi
}

resolve_build_number() {
  local count=""
  count="$(git_repo rev-list --count HEAD 2>/dev/null || true)"
  if [[ "$count" =~ ^[0-9]+$ ]] && [[ "$count" -gt 0 ]]; then
    printf '%s' "$count"
  else
    printf ''
  fi
}

write_deploy_status() {
  local outcome="$1"
  local reason="$2"
  local live_verified="${3:-false}"

  if [[ "$STATUS_WRITABLE" != "true" ]]; then
    return 0
  fi
  [[ -d "$REPO_DIR" ]] || return 0

  local data_dir="${REPO_DIR}/data"
  mkdir -p "$data_dir" 2>/dev/null || return 0
  local status_file="${data_dir}/deploy-status.json"
  local tmp_file="${status_file}.tmp.$$"
  local now_iso
  now_iso="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"

  # Strip host repo directory path from reason before persisting so UI stays secret/path-free
  local clean_reason="${reason//${REPO_DIR}/<repo>}"

  if command -v node >/dev/null 2>&1; then
    node -e '
      const fs = require("fs");
      const [outFile, lastRunAt, outcome, reason, detectedMode, branch, localCommit, remoteCommit, buildNumRaw, version, liveVerified, stashed, selfUpdated] = process.argv.slice(1);
      const parsedNum = /^\d+$/.test(buildNumRaw) ? Number.parseInt(buildNumRaw, 10) : null;
      const payload = {
        lastRunAt,
        outcome,
        reason: String(reason || "").replace(/\s+/g, " ").trim().slice(0, 280),
        detectedMode: detectedMode || "unknown",
        branch: branch || "main",
        localCommit: localCommit || "unknown",
        remoteCommit: remoteCommit || "unknown",
        buildNumber: parsedNum,
        version: version || "",
        liveVerified: liveVerified === "true",
        stashedLocalChanges: stashed === "true",
        selfUpdated: selfUpdated === "true"
      };
      fs.writeFileSync(outFile, JSON.stringify(payload, null, 2) + "\n", "utf8");
    ' "$tmp_file" "$now_iso" "$outcome" "$clean_reason" "$DETECTED_MODE" "${GIT_BRANCH:-main}" \
      "$LOCAL_SHORT" "$REMOTE_SHORT" "${APP_BUILD_NUMBER:-}" "${APP_VERSION:-}" \
      "$live_verified" "$STASHED_LOCAL_CHANGES" "$SELF_UPDATED" 2>/dev/null && mv -f "$tmp_file" "$status_file" 2>/dev/null || rm -f "$tmp_file" 2>/dev/null || true
  elif command -v python3 >/dev/null 2>&1; then
    python3 -c '
import json, sys
out_file, last_run_at, outcome, reason, mode, branch, local_c, remote_c, build_num, version, live_v, stashed, self_u = sys.argv[1:14]
payload = {
  "lastRunAt": last_run_at,
  "outcome": outcome,
  "reason": " ".join(reason.split())[:280],
  "detectedMode": mode or "unknown",
  "branch": branch or "main",
  "localCommit": local_c or "unknown",
  "remoteCommit": remote_c or "unknown",
  "buildNumber": int(build_num) if build_num.isdigit() else None,
  "version": version or "",
  "liveVerified": live_v == "true",
  "stashedLocalChanges": stashed == "true",
  "selfUpdated": self_u == "true",
}
with open(out_file, "w", encoding="utf-8") as f:
  json.dump(payload, f, indent=2)
  f.write("\n")
' "$tmp_file" "$now_iso" "$outcome" "$clean_reason" "$DETECTED_MODE" "${GIT_BRANCH:-main}" \
      "$LOCAL_SHORT" "$REMOTE_SHORT" "${APP_BUILD_NUMBER:-}" "${APP_VERSION:-}" \
      "$live_verified" "$STASHED_LOCAL_CHANGES" "$SELF_UPDATED" 2>/dev/null && mv -f "$tmp_file" "$status_file" 2>/dev/null || rm -f "$tmp_file" 2>/dev/null || true
  else
    local esc_reason
    esc_reason="$(printf '%s' "$clean_reason" | tr '\r\n' '  ' | sed 's/\\/\\\\/g; s/"/\\"/g' | cut -c1-280)"
    local build_json="null"
    [[ "${APP_BUILD_NUMBER:-}" =~ ^[0-9]+$ ]] && build_json="${APP_BUILD_NUMBER}"
    printf '{"lastRunAt":"%s","outcome":"%s","reason":"%s","detectedMode":"%s","branch":"%s","localCommit":"%s","remoteCommit":"%s","buildNumber":%s,"version":"%s","liveVerified":%s,"stashedLocalChanges":%s,"selfUpdated":%s}\n' \
      "$now_iso" "$outcome" "$esc_reason" "$DETECTED_MODE" "${GIT_BRANCH:-main}" \
      "$LOCAL_SHORT" "$REMOTE_SHORT" "$build_json" "${APP_VERSION:-}" \
      "$live_verified" "$STASHED_LOCAL_CHANGES" "$SELF_UPDATED" > "$tmp_file" 2>/dev/null && mv -f "$tmp_file" "$status_file" 2>/dev/null || rm -f "$tmp_file" 2>/dev/null || true
  fi
  chown_to_repo_owner "$status_file"
}

die() {
  local msg="$*"
  printf '[%s] [auto-deploy] ERROR: %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$msg" >&2
  write_deploy_status "failed" "$msg" "false"
  exit 1
}

[[ -d "$REPO_DIR" ]] || die "Repository directory not found: $REPO_DIR"
REPO_DIR="$(cd "$REPO_DIR" && pwd)"
[[ -d "${REPO_DIR}/.git" ]] || die "Not a git repository: $REPO_DIR"
command -v git >/dev/null 2>&1 || die "git is required"

LOCK_FILE="${LOCK_FILE:-${REPO_DIR}/.git/gpx-route-master-autodeploy.lock}"

case "$DEPLOY_MODE" in
  auto|docker|systemd|custom) ;;
  *) die "Invalid DEPLOY_MODE '$DEPLOY_MODE'. Expected: auto | docker | systemd | custom" ;;
esac

case "$GIT_SYNC_STRATEGY" in
  ff-only|reset) ;;
  *) die "Invalid GIT_SYNC_STRATEGY '$GIT_SYNC_STRATEGY'. Expected: ff-only | reset" ;;
esac

run_compose() {
  if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
    docker compose "$@"
  elif command -v docker-compose >/dev/null 2>&1; then
    docker-compose "$@"
  else
    die "Docker Compose is not installed."
  fi
}

docker_daemon_status() {
  if ! command -v docker >/dev/null 2>&1; then
    echo "missing"
    return 0
  fi
  local err=""
  if err="$(docker info 2>&1 >/dev/null)"; then
    echo "ok"
  elif printf '%s' "$err" | grep -qiE 'permission denied|got permission denied'; then
    echo "permission-denied"
  else
    echo "unreachable"
  fi
}

has_compose_cli() {
  (command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1) || command -v docker-compose >/dev/null 2>&1
}

has_docker_app_container() {
  [[ "$(docker_daemon_status)" == "ok" ]] || return 1
  local found=""
  found="$(docker ps -a --filter "name=^/gpx-route-master$" --format '{{.Names}}' 2>/dev/null || true)"
  [[ -n "$found" ]]
}

is_systemd_app_active() {
  command -v systemctl >/dev/null 2>&1 || return 1
  systemctl is-active --quiet "$APP_SERVICE" 2>/dev/null && return 0
  systemctl list-unit-files "$APP_SERVICE" 2>/dev/null | grep -q "$APP_SERVICE" && return 0
  return 1
}

detect_active_deploy_mode() {
  if [[ "$DEPLOY_MODE" != "auto" ]]; then
    echo "$DEPLOY_MODE"
    return 0
  fi

  local docker_state
  docker_state="$(docker_daemon_status)"

  # 1. Prefer an existing gpx-route-master Docker container if Docker daemon is reachable
  if [[ "$docker_state" == "ok" ]] && [[ -f "${REPO_DIR}/docker-compose.yml" ]] && has_compose_cli && has_docker_app_container; then
    echo "docker"
    return 0
  fi

  # 2. If native systemd app service exists/is active, prefer systemd
  if is_systemd_app_active; then
    echo "systemd"
    return 0
  fi

  # 3. If Docker daemon is healthy & compose file is present, use docker
  if [[ "$docker_state" == "ok" ]] && [[ -f "${REPO_DIR}/docker-compose.yml" ]] && has_compose_cli; then
    echo "docker"
    return 0
  fi

  # 4. If Docker socket is permission-denied and compose file exists (and no systemd unit), surface explicit docker-permission issue
  if [[ "$docker_state" == "permission-denied" ]] && [[ -f "${REPO_DIR}/docker-compose.yml" ]] && has_compose_cli; then
    echo "docker-permission-denied"
    return 0
  fi

  # 5. Fallback to native Node/systemd build
  echo "systemd"
}

resolve_git_branch() {
  if [[ -z "${GIT_BRANCH:-}" ]]; then
    GIT_BRANCH="$(git_repo rev-parse --abbrev-ref HEAD 2>/dev/null || true)"
    if [[ -z "$GIT_BRANCH" || "$GIT_BRANCH" == "HEAD" ]]; then
      GIT_BRANCH="main"
    fi
  fi
}

live_matches_expected() {
  local live_commit="$1"
  local live_build="$2"
  local expected_commit="$3"
  local expected_build="$4"

  if [[ -z "$live_commit" || "$live_commit" == "unknown" ]]; then
    return 1
  fi
  if [[ "$live_commit" != "${expected_commit}"* && "${expected_commit}" != "${live_commit}"* ]]; then
    return 1
  fi
  if [[ -n "$expected_build" && "$expected_build" =~ ^[0-9]+$ ]]; then
    if [[ -z "$live_build" || "$live_build" != "$expected_build" ]]; then
      return 1
    fi
  fi
  return 0
}

show_status() {
  local detailed="${1:-false}"
  cd "$REPO_DIR"
  resolve_git_branch

  local local_sha short_local local_build remote_sha short_remote dirty fetch_ok is_shallow
  local_sha="$(git_repo rev-parse HEAD)"
  short_local="$(git_repo rev-parse --short HEAD)"
  local_build="$(resolve_build_number)"
  APP_VERSION="$(resolve_package_version)"
  dirty="$(git_repo status --porcelain --untracked-files=no)"
  is_shallow="$(git_repo rev-parse --is-shallow-repository 2>/dev/null || echo "false")"

  fetch_ok="true"
  if ! git_repo fetch --prune "$GIT_REMOTE" "$GIT_BRANCH" >/dev/null 2>&1; then
    fetch_ok="false"
  fi
  remote_sha="$(git_repo rev-parse "${GIT_REMOTE}/${GIT_BRANCH}" 2>/dev/null || true)"
  short_remote="${remote_sha:0:7}"

  local docker_state active_mode
  docker_state="$(docker_daemon_status)"
  active_mode="$(detect_active_deploy_mode)"

  if [[ "$detailed" == "true" ]]; then
    echo "=== GPX Route Master Auto-Deploy Diagnostics ==="
  else
    echo "=== GPX Route Master Deployment Status ==="
  fi
  echo "Repo:          ${REPO_DIR} (owner: ${REPO_OWNER:-unknown}:${REPO_GROUP:-unknown})"
  echo "User:          $(id -un) (uid=$(id -u), groups=$(id -Gn 2>/dev/null || echo 'unknown'))"
  echo "App Version:   v${APP_VERSION:-unknown}"
  echo "Branch:        ${GIT_BRANCH} (remote: ${GIT_REMOTE}/${GIT_BRANCH})"
  echo "Local HEAD:    ${short_local}${local_build:+ (#${local_build})} ($(git_repo log -1 --format='%h %s (%ci)' HEAD))"
  if [[ "$fetch_ok" == "true" && -n "$remote_sha" ]]; then
    echo "Remote HEAD:   ${short_remote} ($(git_repo log -1 --format='%h %s (%ci)' "${GIT_REMOTE}/${GIT_BRANCH}" 2>/dev/null || echo 'unknown'))"
  else
    echo "Remote HEAD:   (fetch failed or offline; cached remote=${short_remote:-none})"
  fi
  if [[ "$is_shallow" == "true" ]]; then
    echo "Git History:   SHALLOW clone (build number reflects shallow commit depth; run 'git fetch --unshallow' for full count)"
  fi
  local root_owned_count
  root_owned_count="$(count_root_owned_repo_files)"
  if [[ "${root_owned_count:-0}" -gt 0 ]]; then
    echo "Ownership:     WARNING — ${root_owned_count} file(s) in repo/.git belong to root (blocks normal 'git pull')"
    echo "               Fix: sudo ${SCRIPT_DIR}/auto-deploy.sh --fix-permissions"
  else
    echo "Ownership:     clean (matches repo owner ${REPO_OWNER:-unknown})"
  fi
  if [[ -n "$dirty" ]]; then
    echo "Worktree:      DIRTY (AUTO_STASH=${AUTO_STASH})"
    if [[ "$detailed" == "true" ]]; then
      printf '%s\n' "$dirty" | sed 's/^/  /'
    fi
  else
    echo "Worktree:      clean"
  fi

  echo ""
  echo "Runtime & Mode Detection:"
  echo "  DEPLOY_MODE:     ${DEPLOY_MODE} -> resolved: ${active_mode}"
  echo "  Docker daemon:   ${docker_state}"
  if [[ "$docker_state" == "ok" ]]; then
    local containers
    containers="$(docker ps -a --filter "name=gpx-route-master" --format "Container:       {{.Names}} | {{.Status}} | {{.CreatedAt}}" 2>/dev/null || true)"
    if [[ -n "$containers" ]]; then
      printf '%s\n' "$containers" | sed 's/^/  /'
    else
      echo "  Container:       none matching gpx-route-master"
    fi
  elif [[ "$docker_state" == "permission-denied" ]]; then
    echo "  WARNING:         Current user '$(id -un)' cannot access Docker socket (/var/run/docker.sock)."
    echo "  Fix:             sudo usermod -aG docker $(id -un)   (or install timer with --run-as root)"
  fi

  if command -v systemctl >/dev/null 2>&1; then
    local app_svc_state="" timer_state="" timer_scope="system"
    app_svc_state="$(systemctl is-active "$APP_SERVICE" 2>/dev/null || true)"
    app_svc_state="${app_svc_state//$'\n'/}"
    [[ -z "$app_svc_state" ]] && app_svc_state="not-found"

    timer_state="$(systemctl is-active gpx-route-master-autodeploy.timer 2>/dev/null || true)"
    timer_state="${timer_state//$'\n'/}"
    if [[ -z "$timer_state" || "$timer_state" == "inactive" || "$timer_state" == "unknown" ]]; then
      local user_timer_state=""
      user_timer_state="$(systemctl --user is-active gpx-route-master-autodeploy.timer 2>/dev/null || true)"
      user_timer_state="${user_timer_state//$'\n'/}"
      if [[ -n "$user_timer_state" && "$user_timer_state" != "inactive" && "$user_timer_state" != "unknown" ]]; then
        timer_state="$user_timer_state"
        timer_scope="user"
      fi
    fi
    [[ -z "$timer_state" ]] && timer_state="not-installed"
    echo "  App Service:     ${APP_SERVICE} (${app_svc_state})"
    echo "  Deploy Timer:    gpx-route-master-autodeploy.timer (${timer_state}, ${timer_scope})"

    if [[ "$detailed" == "true" ]]; then
      local svc_show=""
      if [[ "$timer_scope" == "user" ]]; then
        svc_show="$(systemctl --user show gpx-route-master-autodeploy.service -p User -p Result -p ExecMainStatus -p ExecMainStartTimestamp 2>/dev/null || true)"
      else
        svc_show="$(systemctl show gpx-route-master-autodeploy.service -p User -p Result -p ExecMainStatus -p ExecMainStartTimestamp 2>/dev/null || true)"
      fi
      if [[ -n "$svc_show" ]]; then
        local svc_user svc_res svc_code svc_ts
        svc_user="$(printf '%s\n' "$svc_show" | sed -n 's/^User=//p' | head -n 1)"
        svc_res="$(printf '%s\n' "$svc_show" | sed -n 's/^Result=//p' | head -n 1)"
        svc_code="$(printf '%s\n' "$svc_show" | sed -n 's/^ExecMainStatus=//p' | head -n 1)"
        svc_ts="$(printf '%s\n' "$svc_show" | sed -n 's/^ExecMainStartTimestamp=//p' | head -n 1)"
        echo "  Deploy Service:  User=${svc_user:-root} | LastResult=${svc_res:-none} (exit=${svc_code:-?}) | LastRun=${svc_ts:-never}"
      fi
    fi
  fi

  if [[ "$detailed" == "true" ]]; then
    echo "  Node / npm:      node=$(command -v node 2>/dev/null || echo 'not-installed-on-host (ok for Docker)') | npm=$(command -v npm 2>/dev/null || echo 'not-installed-on-host (ok for Docker)')"
    if command -v pgrep >/dev/null 2>&1; then
      local node_procs
      node_procs="$(pgrep -af 'server\.(ts|cjs)|tsx server' 2>/dev/null | head -n 3 || true)"
      if [[ -n "$node_procs" ]]; then
        echo "  Node Processes:"
        printf '%s\n' "$node_procs" | sed 's/^/    /'
      fi
    fi
  fi

  echo ""
  local live_json="" live_commit="" live_version="" live_build_num="" live_build_time="" live_runtime=""
  if command -v curl >/dev/null 2>&1; then
    live_json="$(curl -fsS --max-time 5 "$HEALTH_URL" 2>/dev/null || true)"
  fi

  if [[ -n "$live_json" ]]; then
    live_commit="$(extract_json_field "$live_json" "commit")"
    live_version="$(extract_json_field "$live_json" "version")"
    live_build_num="$(extract_json_field "$live_json" "buildNumber")"
    live_build_time="$(extract_json_field "$live_json" "buildTime")"
    live_runtime="$(extract_json_field "$live_json" "runtimeMode")"
    echo "Live App (${HEALTH_URL}):"
    echo "  Version:       v${live_version:-unknown}${live_build_num:+ · #${live_build_num}}"
    echo "  Commit:        ${live_commit:-unknown}"
    echo "  Runtime Mode:  ${live_runtime:-unknown}"
    echo "  Build Time:    ${live_build_time:-unknown}"
  else
    echo "Live App (${HEALTH_URL}): unreachable"
  fi

  local status_file="${REPO_DIR}/data/deploy-status.json"
  if [[ -f "$status_file" ]]; then
    local st_raw st_at st_out st_reason
    st_raw="$(cat "$status_file" 2>/dev/null || true)"
    st_at="$(extract_json_field "$st_raw" "lastRunAt")"
    st_out="$(extract_json_field "$st_raw" "outcome")"
    st_reason="$(extract_json_field "$st_raw" "reason")"
    echo ""
    echo "Last Recorded Auto-Deploy (${status_file}):"
    echo "  Time:          ${st_at:-unknown}"
    echo "  Outcome:       ${st_out:-unknown}"
    [[ -n "$st_reason" ]] && echo "  Details:       ${st_reason}"
  else
    echo ""
    echo "Last Recorded Auto-Deploy: none yet (${status_file} not created)"
  fi

  echo ""
  if [[ "$active_mode" == "docker-permission-denied" ]]; then
    echo "Diagnosis: BLOCKED BY DOCKER PERMISSIONS. Run: sudo usermod -aG docker $(id -un) && sudo ${SCRIPT_DIR}/auto-deploy.sh --force"
  elif [[ -n "$remote_sha" && "$local_sha" != "$remote_sha" ]]; then
    echo "Diagnosis: UPDATE AVAILABLE (${short_local} -> ${short_remote}). Run: ${SCRIPT_DIR}/auto-deploy.sh"
  elif [[ -z "$live_json" ]]; then
    echo "Diagnosis: GIT AT ${short_local}${local_build:+ (#${local_build})}, LIVE HEALTH UNREACHABLE at ${HEALTH_URL}."
  elif ! live_matches_expected "$live_commit" "$live_build_num" "$short_local" "$local_build"; then
    echo "Diagnosis: STALE LIVE DEPLOY (Git=${short_local}${local_build:+ #${local_build}}, Live=${live_commit:-missing}${live_build_num:+ #${live_build_num}}). Run: ${SCRIPT_DIR}/auto-deploy.sh --force --no-cache"
  else
    echo "Diagnosis: UP-TO-DATE (Git & live app both on v${live_version:-unknown} #${live_build_num:-?} commit ${live_commit})"
  fi
}

if [[ "$FIX_PERMISSIONS" == "true" ]]; then
  repair_repo_ownership "true"
  exit 0
fi

if [[ "$SHOW_STATUS" == "true" ]]; then
  show_status "false"
  exit 0
fi

if [[ "$RUN_DIAGNOSE" == "true" ]]; then
  show_status "true"
  exit 0
fi

# Acquire exclusive lock so overlapping timers/manual runs never collide
release_lock() {
  if [[ -n "$LOCK_DIR" ]]; then
    rmdir "$LOCK_DIR" >/dev/null 2>&1 || true
    LOCK_DIR=""
  fi
  exec 9>&- 2>/dev/null || true
}

if command -v flock >/dev/null 2>&1; then
  exec 9>"$LOCK_FILE"
  chown_to_repo_owner "$LOCK_FILE"
  if ! flock -n 9; then
    log "Another auto-deploy instance is already running. Exiting cleanly."
    exit 0
  fi
else
  LOCK_DIR="${LOCK_FILE}.d"
  if ! mkdir "$LOCK_DIR" 2>/dev/null; then
    log "Another auto-deploy instance is already running (${LOCK_DIR}). Exiting cleanly."
    exit 0
  fi
  trap 'release_lock' EXIT
fi

cd "$REPO_DIR"
# Ensure any pre-existing root-owned files in .git or repo do not break non-root git operations
repair_repo_ownership "false"
resolve_git_branch
APP_VERSION="$(resolve_package_version)"
LOCAL_SHORT="$(git_repo rev-parse --short HEAD 2>/dev/null || echo 'unknown')"
APP_BUILD_NUMBER="$(resolve_build_number)"
DETECTED_MODE="$(detect_active_deploy_mode)"

if [[ "$DETECTED_MODE" == "docker-permission-denied" ]]; then
  die "Docker socket permission denied for user '$(id -un)'. Add user to the docker group ('sudo usermod -aG docker $(id -un)') or reinstall the systemd timer with '--run-as root'."
fi

# Handle dirty tracked files safely (common when docker-compose.yml or package-lock.json was modified on server)
DIRTY_TRACKED="$(git_repo status --porcelain --untracked-files=no)"
STASH_CREATED="false"
if [[ -n "$DIRTY_TRACKED" ]]; then
  if [[ "$AUTO_STASH" == "true" ]]; then
    log "Tracked local modifications detected; stashing cleanly before pull..."
    git_repo stash push -m "auto-deploy-stash-$(date -u '+%Y%m%dT%H%M%SZ')" >/dev/null
    STASH_CREATED="true"
    STASHED_LOCAL_CHANGES="true"
  else
    die "Tracked files have uncommitted changes. Commit/stash them or run with --auto-stash."
  fi
fi

restore_stash_if_needed() {
  if [[ "$STASH_CREATED" == "true" ]]; then
    log "Re-applying stashed local modifications..."
    if ! git_repo stash pop --quiet; then
      die "Merge conflict while re-applying stashed local changes. Your edits are preserved in 'git stash list'; resolve conflicts manually."
    fi
    STASH_CREATED="false"
  fi
}

log "Checking ${GIT_REMOTE}/${GIT_BRANCH} in ${REPO_DIR} (mode=${DETECTED_MODE})..."
if ! git_repo fetch --prune "$GIT_REMOTE" "$GIT_BRANCH"; then
  restore_stash_if_needed
  die "Failed to fetch ${GIT_REMOTE}/${GIT_BRANCH}. Check network connectivity and Git remote credentials."
fi

LOCAL_SHA="$(git_repo rev-parse HEAD)"
REMOTE_SHA="$(git_repo rev-parse "${GIT_REMOTE}/${GIT_BRANCH}")"
LOCAL_SHORT="${LOCAL_SHA:0:7}"
REMOTE_SHORT="${REMOTE_SHA:0:7}"

if [[ "$LOCAL_SHA" == "$REMOTE_SHA" ]]; then
  restore_stash_if_needed
  if [[ "$FORCE_DEPLOY" != "true" && "$SELF_UPDATED" != "true" ]]; then
    if [[ "$VERIFY_HEALTH" == "true" ]] && command -v curl >/dev/null 2>&1; then
      live_json="$(curl -fsS --max-time 4 "$HEALTH_URL" 2>/dev/null || true)"
      if [[ -n "$live_json" ]]; then
        live_commit="$(extract_json_field "$live_json" "commit")"
        live_build_num="$(extract_json_field "$live_json" "buildNumber")"
        if ! live_matches_expected "$live_commit" "$live_build_num" "$LOCAL_SHORT" "$APP_BUILD_NUMBER"; then
          log "Git is at ${LOCAL_SHORT} (#${APP_BUILD_NUMBER:-?}), but live app reports commit='${live_commit:-missing}' build='#${live_build_num:-missing}'. Redeploying to sync live build..."
        else
          log "No changes detected on ${GIT_REMOTE}/${GIT_BRANCH} (${LOCAL_SHORT} #${APP_BUILD_NUMBER:-?}; live build matches). Skipping deploy."
          write_deploy_status "up-to-date" "Already running latest commit ${LOCAL_SHORT} (build #${APP_BUILD_NUMBER:-?})." "true"
          exit 0
        fi
      else
        log "No changes detected on ${GIT_REMOTE}/${GIT_BRANCH} (${LOCAL_SHORT}), and ${HEALTH_URL} did not answer. Skipping deploy."
        write_deploy_status "skipped" "No remote commits (${LOCAL_SHORT}); live health endpoint unreachable." "false"
        exit 0
      fi
    else
      log "No changes detected on ${GIT_REMOTE}/${GIT_BRANCH} (${LOCAL_SHORT}). Skipping deploy."
      write_deploy_status "up-to-date" "Already on latest commit ${LOCAL_SHORT} (build #${APP_BUILD_NUMBER:-?})." "false"
      exit 0
    fi
  elif [[ "$SELF_UPDATED" == "true" ]]; then
    log "Continuing deploy after auto-deploy.sh self-update at ${LOCAL_SHORT}."
  else
    log "No remote changes (${LOCAL_SHORT}), continuing due to --force."
  fi
else
  log "New commits detected: ${LOCAL_SHORT} -> ${REMOTE_SHORT}"
  git_repo log --oneline "${LOCAL_SHA}..${REMOTE_SHA}" || true

  script_abs="${REPO_DIR}/scripts/auto-deploy.sh"
  script_hash_before=""
  [[ -f "$script_abs" ]] && script_hash_before="$(file_checksum "$script_abs")"

  if [[ "$GIT_SYNC_STRATEGY" == "reset" ]]; then
    log "Syncing working tree via git reset --hard ${GIT_REMOTE}/${GIT_BRANCH}..."
    git_repo reset --hard "${GIT_REMOTE}/${GIT_BRANCH}"
  else
    if ! git_repo pull --ff-only "$GIT_REMOTE" "$GIT_BRANCH"; then
      restore_stash_if_needed
      die "git pull --ff-only failed (local branch diverged from ${GIT_REMOTE}/${GIT_BRANCH}). Reconcile manually or run with --git-strategy reset."
    fi
  fi

  restore_stash_if_needed
  LOCAL_SHORT="$(git_repo rev-parse --short HEAD)"
  log "Pulled updates to ${LOCAL_SHORT}."

  # Safe self-update handoff: if auto-deploy.sh itself changed during pull, re-exec the updated script once
  script_hash_after=""
  [[ -f "$script_abs" ]] && script_hash_after="$(file_checksum "$script_abs")"
  if [[ -n "$script_hash_before" && "$script_hash_before" != "$script_hash_after" && "${AUTO_DEPLOY_REEXEC:-0}" != "1" ]]; then
    log "scripts/auto-deploy.sh was updated by git pull; re-executing updated script..."
    chmod +x "$script_abs" 2>/dev/null || true
    release_lock
    if [[ ${#ORIG_ARGS[@]} -gt 0 ]]; then
      exec env AUTO_DEPLOY_REEXEC=1 AUTO_DEPLOY_SELF_UPDATED=true bash "$script_abs" "${ORIG_ARGS[@]}"
    else
      exec env AUTO_DEPLOY_REEXEC=1 AUTO_DEPLOY_SELF_UPDATED=true bash "$script_abs"
    fi
  fi
fi

export APP_GIT_COMMIT="$(git_repo rev-parse --short HEAD)"
export APP_GIT_BRANCH="$GIT_BRANCH"
export APP_BUILD_NUMBER="$(resolve_build_number)"
export APP_BUILD_TIME="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
APP_VERSION="$(resolve_package_version)"
LOCAL_SHORT="$APP_GIT_COMMIT"

log "Deploying build metadata: version=v${APP_VERSION:-unknown} build=#${APP_BUILD_NUMBER:-unknown} commit=${APP_GIT_COMMIT} branch=${APP_GIT_BRANCH} buildTime=${APP_BUILD_TIME} mode=${DETECTED_MODE}"

if [[ "$RUN_TESTS" == "true" ]]; then
  command -v npm >/dev/null 2>&1 || die "npm is required when RUN_TESTS=true (not found on PATH)."
  log "Running pre-deploy typecheck & test suite..."
  run_as_repo_owner npm run lint
  run_as_repo_owner npm test
fi

write_build_info_file() {
  run_as_repo_owner mkdir -p "${REPO_DIR}/dist"
  if [[ -f "${REPO_DIR}/scripts/write-build-info.mjs" ]] && command -v node >/dev/null 2>&1; then
    run_as_repo_owner node "${REPO_DIR}/scripts/write-build-info.mjs"
  elif command -v node >/dev/null 2>&1; then
    run_as_repo_owner node -e '
      const fs = require("fs");
      const [outFile, version, buildNum, commit, branch, buildTime] = process.argv.slice(1);
      const parsedNum = /^\d+$/.test(buildNum) ? Number.parseInt(buildNum, 10) : null;
      fs.writeFileSync(outFile, JSON.stringify({ version, buildNumber: parsedNum, commit, branch, buildTime }, null, 2) + "\n");
    ' "${REPO_DIR}/dist/build-info.json" "${APP_VERSION:-2.11.0}" "${APP_BUILD_NUMBER:-}" "$APP_GIT_COMMIT" "$APP_GIT_BRANCH" "$APP_BUILD_TIME"
  else
    local build_json="null"
    [[ "${APP_BUILD_NUMBER:-}" =~ ^[0-9]+$ ]] && build_json="${APP_BUILD_NUMBER}"
    printf '{"version":"%s","buildNumber":%s,"commit":"%s","branch":"%s","buildTime":"%s"}\n' \
      "${APP_VERSION:-2.11.0}" "$build_json" "$APP_GIT_COMMIT" "$APP_GIT_BRANCH" "$APP_BUILD_TIME" > "${REPO_DIR}/dist/build-info.json"
  fi
  chown_to_repo_owner "${REPO_DIR}/dist" "${REPO_DIR}/dist/build-info.json"
}

deploy_docker() {
  local docker_state
  docker_state="$(docker_daemon_status)"
  if [[ "$docker_state" == "permission-denied" ]]; then
    die "Docker socket permission denied for user '$(id -un)'. Run 'sudo usermod -aG docker $(id -un)' or use --run-as root."
  elif [[ "$docker_state" != "ok" ]]; then
    die "Docker daemon is not running or unreachable (state=${docker_state})."
  fi

  local -a build_args=(
    --build-arg "APP_BUILD_NUMBER=${APP_BUILD_NUMBER:-unknown}"
    --build-arg "APP_GIT_COMMIT=${APP_GIT_COMMIT}"
    --build-arg "APP_GIT_BRANCH=${APP_GIT_BRANCH}"
    --build-arg "APP_BUILD_TIME=${APP_BUILD_TIME}"
  )
  if [[ "$DOCKER_NO_CACHE" == "true" ]]; then
    build_args+=(--no-cache)
    log "Docker build with --no-cache enabled..."
  fi
  log "Building Docker image (v${APP_VERSION:-?} #${APP_BUILD_NUMBER:-?} commit ${APP_GIT_COMMIT})..."
  run_compose build "${build_args[@]}"
  log "Recreating container with 'compose up -d --force-recreate --remove-orphans'..."
  run_compose up -d --force-recreate --remove-orphans
}

deploy_systemd_node() {
  command -v npm >/dev/null 2>&1 || die "npm is required for native Node build (not found in PATH=${PATH})."
  log "Installing dependencies & building production bundle as ${REPO_OWNER:-$(id -un)}..."
  if [[ -f "${REPO_DIR}/package-lock.json" ]]; then
    # Use npm ci when lockfile exists so package-lock.json is not dirtied on every deploy
    run_as_repo_owner npm ci --no-fund || run_as_repo_owner npm install --no-fund --no-package-lock
  else
    run_as_repo_owner npm install --no-fund
  fi
  run_as_repo_owner npm run build
  write_build_info_file

  if command -v systemctl >/dev/null 2>&1; then
    if systemctl list-unit-files "$APP_SERVICE" 2>/dev/null | grep -q "$APP_SERVICE"; then
      log "Restarting systemd unit: ${APP_SERVICE}..."
      if ! systemctl restart "$APP_SERVICE"; then
        die "Failed to restart ${APP_SERVICE}. Ensure the timer runs with privileges (--run-as root) or sudoers permission."
      fi
    elif systemctl --user list-unit-files "$APP_SERVICE" 2>/dev/null | grep -q "$APP_SERVICE"; then
      log "Restarting user systemd unit: ${APP_SERVICE}..."
      systemctl --user restart "$APP_SERVICE"
    else
      log "Note: App unit '${APP_SERVICE}' not found in systemd; build updated in dist/ without service restart."
    fi
  else
    log "Note: systemctl not available; build updated in dist/ without service restart."
  fi
}

case "$DETECTED_MODE" in
  docker)
    deploy_docker
    ;;
  systemd)
    deploy_systemd_node
    ;;
  custom)
    [[ -n "$DEPLOY_CMD" ]] || die "DEPLOY_MODE=custom requires DEPLOY_CMD to be set."
    log "Running custom deploy command..."
    bash -lc "$DEPLOY_CMD"
    ;;
  *)
    die "Unsupported resolved deploy mode: ${DETECTED_MODE}"
    ;;
esac

verify_live_deployment() {
  if [[ "$VERIFY_HEALTH" != "true" ]]; then
    log "Health verification disabled (VERIFY_HEALTH=${VERIFY_HEALTH})."
    return 0
  fi
  if ! command -v curl >/dev/null 2>&1; then
    log "Note: curl not installed; skipping post-deploy /api/health verification."
    return 0
  fi

  log "Verifying live deployment at ${HEALTH_URL} (expected: commit=${APP_GIT_COMMIT} build=#${APP_BUILD_NUMBER:-?}, timeout=${HEALTH_TIMEOUT_SEC}s)..."
  local deadline=$(( $(date +%s) + HEALTH_TIMEOUT_SEC ))
  local last_commit="" last_version="" last_build_num="" last_json=""

  while true; do
    last_json="$(curl -fsS --max-time 3 "$HEALTH_URL" 2>/dev/null || true)"
    if [[ -n "$last_json" ]]; then
      last_commit="$(extract_json_field "$last_json" "commit")"
      last_version="$(extract_json_field "$last_json" "version")"
      last_build_num="$(extract_json_field "$last_json" "buildNumber")"
      if live_matches_expected "$last_commit" "$last_build_num" "$APP_GIT_COMMIT" "$APP_BUILD_NUMBER"; then
        log "Verified live deployment at ${HEALTH_URL}: version=v${last_version:-unknown} build=#${last_build_num:-?} commit=${last_commit}"
        return 0
      fi
    fi

    if [[ $(date +%s) -ge $deadline ]]; then
      if [[ -z "$last_json" ]]; then
        die "Post-deploy verification failed: ${HEALTH_URL} did not respond within ${HEALTH_TIMEOUT_SEC}s."
      else
        die "Post-deploy verification failed: live server reports commit='${last_commit:-unknown}' build='#${last_build_num:-missing}' (v${last_version:-unknown}), expected commit='${APP_GIT_COMMIT}' build='#${APP_BUILD_NUMBER:-?}'. Try '--force --no-cache'."
      fi
    fi
    sleep 2
  done
}

verify_live_deployment

write_deploy_status "deployed" "Deployed v${APP_VERSION:-unknown} build #${APP_BUILD_NUMBER:-?} (commit ${APP_GIT_COMMIT}) via ${DETECTED_MODE}." "true"
log "Deploy completed successfully at v${APP_VERSION:-unknown} build #${APP_BUILD_NUMBER:-?} commit ${APP_GIT_COMMIT}."
