# System Design: `pi-edit-review`

## 1. Overview

`pi-edit-review` is a Pi coding-agent extension that intercepts `edit` and `write` tool calls before filesystem mutation, renders a syntax-highlighted unified diff directly in the transcript using `git diff` + `dandavison/delta`, and presents a compact inline review gate allowing the user to **Approve**, **Reject** (breaking the agent loop), **Steer** with a prompt, **Edit** manually in an external editor (without direct disk writes), or toggle **YOLO mode**.

### Confirmed Design Decisions

| Decision | Choice | Rationale |
|---|---|---|
| **Unified diff generation** | Pure `git diff --no-index --no-ext-diff --no-color --diff-algorithm=histogram` | Best-in-class Histogram diff quality, language-aware function context in `@@` headers, native C speed on large files, zero npm runtime dependencies. |
| **Diff rendering & syntax highlighting** | `dandavison/delta` respecting user `~/.gitconfig` | Preserves user's preferred syntax theme and delta styling while overriding only TUI-safety flags (`--paging=never`, `--width`, `--file-style=omit`, `--features=-side-by-side`). Plain-ANSI fallback if `delta` is missing. |
| **Review UI placement** | Transcript-native diff (`pi.registerToolRenderer`) + compact inline `ctx.ui.custom()` action bar | Native scrolling, mouse wheel, search (`Ctrl+Shift+F`), and copy-paste in both `fullscreen` and `regular` TUI modes with zero custom scroll state. |
| **Headless (`ctx.hasUI === false`) policy** | Pass-through | Never blocks print/RPC/CI runs waiting for interactive UI. |
| **Default startup mode** | Review mode (`reviewEnabled = true`) | Safe-by-default; overridable via `--edit-review-off` CLI flag or `/edit-review` command. |

---

## 2. Requirements Traceability

| Use Case | Primary Modules | Key Mechanisms |
|---|---|---|
| **UC-01** Intercept & approve `edit`/`write` | `index.ts`, `preview.ts`, `ui/action-bar.ts` | `pi.on("tool_call")`, in-memory edit simulation, pass-through on invalid `edit` payloads, headless pass-through |
| **UC-02** Unified diff + syntax highlighting | `diff/git-diff.ts`, `diff/delta.ts`, `ui/tool-diff-view.ts` | `git diff --no-index --diff-algorithm=histogram` piped into `delta`, width/theme cache, binary & long-line safety, native transcript/terminal scrolling |
| **UC-03** `write` overwrite diff | `preview.ts`, `diff/git-diff.ts` | Detect existing on-disk file, diff old vs new, `write (overwrite)` vs `write (new file)` badge, identical-content no-op state, truncation-to-empty diff |
| **UC-04** Reject & break agent loop | `index.ts`, `state.ts`, `ui/action-bar.ts` | `{ block: true, terminate: true, reason }`, per-turn rejection flag + `ctx.abort()` when an earlier sibling was already approved, `Esc` = Reject |
| **UC-05** Steer with feedback prompt | `ui/action-bar.ts`, `state.ts` | Inline expandable `Focusable` multi-line prompt, `{ block: true, reason }` without `terminate`, same-file sibling guard |
| **UC-06** Steer via manual edit | `editor.ts`, `diff/git-diff.ts`, `state.ts` | Temp file in `os.tmpdir()` preserving extension, `tui.stop()`/`spawnSync`/`tui.start()`, always delete temp file in `finally`, diff proposed vs edited, never write target file |
| **UC-07** Toggle Review vs YOLO mode | `index.ts`, `state.ts` | `/edit-review [on\|off\|yolo]`, `--edit-review-off` flag, in-gate `Y` ("Approve & YOLO"), `ctx.ui.setStatus`, branch-aware `pi.appendEntry` |

---

## 3. Module Architecture

```
src/
├── index.ts              # Extension entry: lifecycle hooks, registerToolRenderer, /edit-review, shortcut, --edit-review-off
├── state.ts              # Review/YOLO mode state, branch persistence, per-turn batch tracker
├── preview.ts            # Path normalization, in-memory edit/write simulation, binary & no-op detection
├── preview-store.ts      # Bounded LRU store (toolCallId -> PreviewRecord + invalidation callback)
├── diff/
│   ├── git-diff.ts       # Pure `git diff --no-index --diff-algorithm=histogram` + +/- stat parser
│   └── delta.ts          # `delta` subprocess renderer (respecting gitconfig), width/theme cache, ANSI fallback
├── editor.ts             # Temp-file staging, TUI suspend/resume, external $VISUAL/$EDITOR launch
└── ui/
    ├── tool-diff-view.ts # Transcript-native component for registerToolRenderer (header + delta lines)
    └── action-bar.ts     # Compact inline ctx.ui.custom() gate + expandable Focusable Steer input
```

No external runtime npm dependencies are required (only Node.js built-ins and Pi's host-provided `@earendil-works/pi-coding-agent` and `@earendil-works/pi-tui`).

---

## 4. Core Lifecycle & Data Flow

```
Model emits edit / write tool call
  │
  ├─► 1. tool_execution_start
  │      Pi mounts tool row in transcript via registerToolRenderer("edit" | "write"):
  │      • YOLO mode or unknown historical call → delegate to next() (Pi's built-in renderer)
  │      • Active review mode → mount ToolDiffView(toolCallId) subscribed to previewStore
  │
  ├─► 2. tool_call (intercepted before any disk mutation)
  │      ├─ !reviewEnabled              → return undefined (zero-overhead YOLO pass-through)
  │      ├─ turnState.rejected          → return { block: true, terminate: true, reason }
  │      ├─ !ctx.hasUI                  → return undefined (headless pass-through)
  │      ├─ turnState.steeredPaths.has  → return { block: true, reason: "Skipped: earlier edit to <path> was steered." }
  │      │
  │      ├─ Preview (preview.ts):
  │      │  • Strip leading `@`, resolve against `ctx.cwd`, canonicalize via realpath (when file exists)
  │      │  • `edit`: read disk file, apply `edits[]` (and legacy `oldText`/`newText`) in memory
  │      │    - Missing file / non-unique match / overlap → return undefined (let built-in `edit` error normally)
  │      │  • `write`: stat/read target path
  │      │    - Exists  → op = "write (overwrite)", before = existing content
  │      │    - Missing → op = "write (new file)",  before = ""
  │      │    - Directory / unreadable → return undefined (let built-in `write` error normally)
  │      │  • Detect binary bytes or byte-identical no-op
  │      │
  │      ├─ Unified Diff (diff/git-diff.ts):
  │      │  • Generate histogram unified diff + exact `+added / -removed` stats
  │      │  • Save PreviewRecord in previewStore and invalidate ToolDiffView
  │      │    → Transcript row immediately renders the delta-highlighted diff at full width
  │      │
  │      └─ Compact Action Bar (ui/action-bar.ts via ctx.ui.custom):
  │         • Pass `blocked: { kind: "permission", message: "Review <op> <relPath>" }`
  │         • Wait for user decision:
  │           - Approve        → record "approved", approvedCount++, approvedPaths.add(path), return undefined
  │           - Approve & YOLO → setReviewEnabled(false), record "approved", return undefined
  │           - Reject / Esc   → record "rejected", turnState.rejected = true;
  │                              if (approvedCount > 0) ctx.abort();
  │                              return { block: true, terminate: true, reason }
  │           - Steer          → record "steered", steeredPaths.add(path),
  │                              return { block: true, reason: steerPayload } (loop continues)
  │           - Edit           → launch external editor on temp copy; if modified:
  │                              record "edited", steeredPaths.add(path),
  │                              return { block: true, reason: manualEditPayload } (loop continues)
  │
  └─► 3. tool_result / tool_execution_end
         • If toolCallId is in previewStore: renderResult displays only a compact status/error line
           (preventing Pi's built-in `edit` renderer from drawing a duplicate second diff).
```

---

## 5. Subsystem Details

### 5.1 Preview & In-Memory Simulation (`preview.ts`)

```typescript
export type OperationKind = "edit" | "write-new" | "write-overwrite";

export interface PreviewResult {
  kind: "diff" | "identical" | "binary";
  operation: OperationKind;
  displayPath: string;      // relative to ctx.cwd when inside cwd
  resolvedPath: string;     // absolute path
  canonicalPath: string;    // realpath when file exists, else resolvedPath
  beforeContent?: string;
  afterContent?: string;
  beforeBytes?: number;
  afterBytes?: number;
  unifiedDiff?: string;
  stats: { added: number; removed: number };
}
```

- **Path normalization**: Strips a leading `@` (consistent with Pi's built-in tools) before `path.resolve(ctx.cwd, rawPath)`.
- **`edit` simulation**:
  - Supports both `edits: Array<{ oldText: string; newText: string }>` and legacy top-level `{ oldText, newText }`.
  - Validates each `oldText` matches uniquely in the original content and that edit ranges do not overlap.
  - On any mismatch, overlap, or `ENOENT`, returns `{ passthrough: true }` so the built-in `edit` tool surfaces its standard validation error without crashing or hanging.
- **Binary detection**: Checks for null bytes (`0x00`) or high ratio of non-printable control bytes in the first 8 KiB of the existing file buffer (or proposed content). Binary files bypass `git diff` and render a safe byte-size summary (`Binary file differs (12,400 B → 13,120 B)`).

### 5.2 Unified Diff via Pure `git diff` (`diff/git-diff.ts`)

1. Create a temporary directory via `fs.mkdtemp(path.join(os.tmpdir(), "pi-edit-review-"))`.
2. Write two scratch files preserving the original basename/extension (e.g., `before/<basename>` and `after/<basename>`) so `git` applies the correct language-specific `xfuncname` regex for `@@` function context headers.
3. Run:
   ```text
   git diff --no-index --no-ext-diff --no-color --diff-algorithm=histogram --unified=3 -- <beforeFile> <afterFile>
   ```
   *(Exit code `0` = identical, `1` = differences found, `>1` = error.)*
4. Rewrite the `diff --git`, `---`, and `+++` header paths to `a/<displayPath>` and `b/<displayPath>` (using `/dev/null` for `write-new` or full truncation if desired, while keeping `b/<displayPath>` so `delta` always detects the target language).
5. Parse `+` and `-` line counts from the hunks for the header badge (`+added -removed`).
6. Always remove the temporary directory in a `finally` block. The target file on disk is never modified.

### 5.3 Diff Rendering via `delta` (`diff/delta.ts`)

Pipes the unified diff into `delta` via `stdin`:

```text
delta
  --paging=never
  --width=<availableWidth>
  --file-style=omit
  --features=-side-by-side
  --dark | --light           # derived from ctx.ui.theme.appearance
```

- **User `~/.gitconfig` respected**: We do *not* pass `--no-gitconfig`, so the user's configured `syntax-theme`, `line-numbers`, `plus-style`, `minus-style`, `hunk-header-style`, etc. all apply naturally. We only override `--paging=never`, `--width`, `--file-style=omit`, and `--features=-side-by-side` to guarantee clean unified diff embedding.
- **Width & theme caching**: Rendered `string[]` lines are cached per `(toolCallId, availableWidth, theme.appearance)`. Terminal resize or theme change triggers `invalidate()` and re-renders at the new width.
- **Line safety**: Every line returned to Pi's TUI passes through `truncateToWidth(line, availableWidth)` to prevent wide-character or ANSI overflow.
- **Large diffs**: If the unified diff exceeds a configurable line ceiling (default `10,000` lines), truncate with an explicit footer notice (`… diff truncated at 10,000 lines …`) before piping to `delta` with a bounded timeout (e.g., 5s) so the TUI remains responsive.
- **Fallback**: If `delta` is not installed (`ENOENT`) or exits non-zero, fall back to a theme-styled plain unified diff renderer (`toolDiffAdded` / `toolDiffRemoved` / `accent` hunk headers) and emit a one-time `ctx.ui.notify` warning.

### 5.4 Transcript Tool View (`ui/tool-diff-view.ts`)

Registered via `pi.registerToolRenderer((toolName, next) => ...)` for `"edit"` and `"write"`:

- Uses Pi's default boxed tool shell (`toolPendingBg` / `toolSuccessBg` / `toolErrorBg`, `paddingY = 1`, `paddingX = outputPad`) and preserves the box background across `delta` SGR resets (`\x1b[0m`, `\x1b[m`, `\x1b[49m`) without overriding `delta`'s explicit background spans.
- Renders:
  1. **Compact header line**: operation badge (`edit`, `write (new file)`, `write (overwrite)`), `displayPath`, `+N -M` stats, optional stacked-edit warning, and live status badge (`Pending review`, `✓ Approved`, `✗ Rejected`, `↪ Steered`, `✎ Manual edit sent`).
  2. **Body**: `delta`-rendered diff lines (or identical/binary summary).
- Respects `context.expanded` after settlement (or stays expanded while `"pending"` so the user always sees the full diff during review).
- **Scrolling note (UC-02)**: Scrolling is handled natively by Pi's transcript viewport in `fullscreen` mode (`PgUp`/`PgDn`, mouse wheel, trackpad, `Ctrl+Shift+F` search, copy-on-select) and by the terminal's native scrollback in `regular` mode. Custom `n`/`p` hunk-to-hunk jumping is intentionally omitted in favor of native scrolling.

### 5.5 Compact Inline Action Bar (`ui/action-bar.ts`)

Mounted via `ctx.ui.custom()` (non-overlay inline mode) with `blocked: { kind: "permission", message: ... }`:

- **Review state (2 lines)**:
  ```
  edit · src/foo.ts  +12 -4  [⚠ sibling edit pending on same file]
  [Enter] Approve  [Esc] Reject  [s] Steer  [e] Edit  [Y] Approve & YOLO
  ```
  Repeating the file path and `+N -M` here keeps context visible even when a long diff scrolls the top header out of view in `regular` mode.
- **Steer state (`s`, UC-05)**:
  - Expands inline to embed Pi's `Editor` (multi-line capable, `Shift+Enter` / `Ctrl+J` for newline, `Enter` to submit, `Esc` to cancel back to Review state).
  - Implements `Focusable` and propagates `focused` to the inner `Editor` so hardware cursor & IME candidate windows position accurately.
  - Rejects empty/whitespace-only submissions with an inline hint rather than sending an empty steering prompt to the model.

### 5.6 Manual Edit Handoff (`editor.ts`, UC-06)

When the user presses `e` in the action bar:

1. Write `preview.afterContent` (the model's **proposed** file content) to `os.tmpdir()/pi-edit-review-<random>/<basename>` (preserving extension for syntax highlighting).
2. Suspend TUI: `tui.stop()`, clear screen (`\x1b[2J\x1b[H`).
3. Resolve editor command from `process.env.VISUAL || process.env.EDITOR || "vi"` (splitting arguments safely so multi-token commands like `code --wait` work) and run `spawnSync(cmd, [...args, tempPath], { stdio: "inherit", env: process.env })`.
4. Resume TUI: `tui.start()`, `tui.requestRender(true)`.
5. Read updated temp file; always delete the temp directory in `finally`.
6. Target file on disk is **never** modified:
   - Editor launch error or non-zero exit → `ctx.ui.notify(..., "error")`, stay in Review bar.
   - Byte-identical to `preview.afterContent` → `ctx.ui.notify("No manual edits detected", "info")`, stay in Review bar.
   - Modified → compute compact unified diff (`preview.afterContent` → `userEdited`) via `git-diff.ts`, close the action bar, and return `{ block: true, reason }` (without `terminate`) containing:
     - Confirmation that the original tool call was **not** applied to disk.
     - Instruction for the model to review the user's manual edit (checking for typos, syntax errors, or inconsistencies) and propose a clean next `edit`/`write` call.
     - The unified diff of the user's manual modifications (bounded for very large edits).

### 5.7 Turn Batch Coordination & Mode State (`state.ts`)

#### Per-Turn State (`TurnState`)
Reset on `turn_start` and `agent_end`:
- `approvedCount: number`
- `rejected: boolean`
- `approvedPaths: Set<string>` (canonical paths)
- `steeredPaths: Set<string>` (canonical paths)

Guarantees:
- **Reject breaks the loop unconditionally (UC-04)**: Sets `rejected = true`. If `approvedCount > 0`, also invokes `ctx.abort()` because Pi's `terminate: true` only stops early when *every* finalized call in the batch is terminating. Remaining sibling `edit`/`write` calls immediately return `{ block: true, terminate: true, reason }` without prompting.
- **Steer / Manual Edit safety (UC-05, UC-06)**: Adds `canonicalPath` to `steeredPaths`. Any later sibling targeting the same file in the same turn is blocked with a note that the earlier edit was steered, preventing stale edits from landing on top of a blocked edit.
- **Stacked same-file edits (UC-01 A2)**: If `approvedPaths.has(canonicalPath)`, displays a warning badge in both the transcript header and bottom action bar.

#### Review / YOLO Mode (UC-07)
- `reviewEnabled: boolean` (default `true`; `--edit-review-off` CLI flag initializes to `false`).
- Controls:
  - `/edit-review` (toggle), `/edit-review on`, `/edit-review off` / `/edit-review yolo` (invalid args notify usage without changing state).
  - In-gate `Y` ("Approve & YOLO").
- Footer status indicator: `ctx.ui.setStatus("edit-review", ...)` clears the status (`undefined`) when review is enabled so it takes no extra footer line, and displays `edit-review: off` (styled `warning`) when disabled, refreshed on `session_start`, `session_tree`, and every toggle (guarded by `ctx.hasUI`).
- Branch persistence: `pi.appendEntry("edit-review-mode", { enabled })` on toggle, reconstructed from the latest matching entry in `ctx.sessionManager.getBranch()` on `session_start` and `session_tree`.

---

## 6. Error Handling & Edge Cases

| Scenario | Behavior |
|---|---|
| Invalid `edit` (missing file, non-unique `oldText`, overlapping edits) | Pass through to built-in `edit` so standard validation errors are returned cleanly. |
| `write` target is a directory or unreadable | Pass through to built-in `write` so standard filesystem errors are returned cleanly. |
| `write` identical to existing file | Display `No changes (identical to existing file)` in transcript & action bar; still allow Approve/Reject/Steer. |
| `write` truncates file to `""` | Show all existing lines as `-` removals via `git diff` + `delta`. |
| Binary file | Display safe byte-size summary; never dump raw binary bytes to TUI. |
| `delta` missing or fails | Graceful fallback to theme-styled plain unified diff + one-time warning notification. |
| `git` missing or fails | Graceful fallback notification + pass-through or minimal raw summary without crashing. |
| Editor fails / non-zero exit | Clean up temp file, notify error, return to Review bar with target file untouched. |
| `Ctrl+C` / `Esc` in Review bar | Treated as Reject (UC-04): blocks tool call and breaks agent loop. |
| `Esc` inside Steer input | Cancels steering input and returns to Review bar. |
| Non-interactive / headless (`!ctx.hasUI`) | Pass-through; skip all `ctx.ui.*` calls cleanly. |

---

## 7. Verification Plan

1. **Unit tests** (Vitest / Node test runner):
   - `preview.ts`: single & multi-hunk `edit`, legacy `oldText`/`newText`, overlapping/non-unique error pass-through, `@` prefix normalization, `write` new vs overwrite vs identical vs truncation vs binary.
   - `diff/git-diff.ts`: histogram diff output, `---`/`+++` path rewriting, `+`/`-` stats, trailing newline (`\ No newline at end of file`), temp directory cleanup on success and failure.
   - `diff/delta.ts`: flag assembly (respecting gitconfig, `--features=-side-by-side`, `--width`), width/theme caching, truncation cap, fallback when `delta` binary is unavailable.
   - `state.ts`: multi-tool turn rejection (`ctx.abort()` when `approvedCount > 0`), same-file steering guard, stacked-edit warning, branch persistence reconstruction.
2. **Interactive TUI smoke tests** (both `--tui-mode fullscreen` and `--tui-mode regular`):
   - UC-01..UC-07 end-to-end with `pi -e ./src/index.ts`, verifying `delta` colors, terminal resize, native scrolling, Steer IME/focus, external `$EDITOR` suspend/resume, and `/edit-review` + `--edit-review-off` mode indicator updates.
