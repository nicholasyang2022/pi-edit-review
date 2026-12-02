# pi-edit-review

A [Pi coding-agent](https://pi.dev) extension that intercepts `edit` and `write` tool calls, renders syntax-highlighted diffs directly in the tool view, and requires your approval before writing changes to disk.

## Features

- **Pre-write review gate** — Intercepts `edit` and `write` tool calls and simulates edits in memory before anything is written to disk.
- **Git histogram diffs & `delta` highlighting** — Computes diffs with `git diff --no-index --diff-algorithm=histogram` and pipes them through [`delta`](https://github.com/dandavison/delta) with automatic light/dark theme detection and graceful fallbacks if `git` or `delta` is unavailable.
- **Overwrite & new-file diffs** — Shows a real unified diff when `write` overwrites an existing file, and a clean addition diff for new files. Also handles identical-content and binary-file previews.
- **Approve, Reject, Steer, or Edit** — Approve the change, reject and stop the agent turn, send inline steering feedback, or open the proposed file in your `$VISUAL` / `$EDITOR` and send your manual diff back to the model.
- **Toggleable & YOLO mode** — Enable or disable the review gate at any time with `/edit-review` or start with `--edit-review-off`. Mode changes persist in the session branch.
- **Safe in non-interactive runs** — Automatically passes through when Pi runs without a UI (e.g., headless/print mode).

## Requirements

- [Pi coding-agent](https://pi.dev)
- Optional (recommended):
  - `git` — used for histogram unified diffs (falls back to Pi's built-in unified patch generator)
  - [`delta`](https://github.com/dandavison/delta) — used for syntax-highlighted diff rendering (falls back to theme-colored plain diffs)
  - `$VISUAL` or `$EDITOR` — used for manual editing via `[e]` (defaults to `vi`)

## Installation

Install from GitHub:

```bash
pi install git:github.com/nicholasyang2022/pi-edit-review
```

Or try it for a single session without adding it to settings:

```bash
pi -e git:github.com/nicholasyang2022/pi-edit-review
```

Or install from a local checkout:

```bash
pi install /path/to/pi-edit-review
```

## Usage

By default, the review gate is **enabled** whenever Pi runs interactively. When the agent proposes an `edit` or `write`, the diff is rendered inline and an action bar appears below it.

### Review Gate Keybindings

| Key | Action | Behavior |
| --- | --- | --- |
| `Enter` | **Approve** | Applies the `edit` or `write` tool call to disk. |
| `Esc` / `Ctrl+C` | **Reject** | Blocks the tool call and terminates the current agent turn. |
| `s` | **Steer** | Opens an inline prompt (`Enter` submit, `Shift+Enter` newline, `Esc` cancel). Blocks the write and returns your feedback to the model so it can revise its approach. |
| `e` | **Edit** | Opens the proposed file content in `$VISUAL` / `$EDITOR` (disabled for binary files). The original file is not modified; the diff between the model's proposal and your edits is returned to the model so it can propose a clean next edit. |
| `Y` (`Shift+Y`) | **Approve & YOLO** | Approves the current change and turns the review gate off for the rest of the session branch. |

### Commands & Flags

- `/edit-review` — Toggle review mode on/off.
- `/edit-review on` (or `review`, `enable`) — Enable the review gate.
- `/edit-review off` (or `yolo`, `disable`) — Disable the review gate (YOLO mode).
- `pi --edit-review-off` — Start Pi with the review gate disabled.

When the review gate is disabled, Pi displays **`edit-review: off`** in the status bar. Mode changes are recorded in the session tree and restored when switching or resuming branches.

### Multi-edit Turns

If the model proposes multiple edits to the same file in a single turn:
- Approving an earlier edit displays a `[⚠ sibling edit pending on same file]` warning on subsequent edits to that file.
- Steering or manually editing an earlier call automatically skips subsequent sibling edits to the same file in that turn.

## Development

```bash
npm install
npm run typecheck
npm test
```
