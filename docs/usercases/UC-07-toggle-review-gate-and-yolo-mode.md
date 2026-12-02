# UC-07: Toggle Review Gate (Review Mode vs. YOLO Mode) with Mode Indicator

## Summary

The user can toggle the edit review gate on or off at any time during a session. When disabled, the extension operates in **YOLO mode**, allowing all `edit` and `write` tool calls to execute immediately without opening the interactive review gate. A persistent mode indicator in the TUI clearly displays the active mode at all times so the user always knows whether file mutations are gated or auto-applied.

## Actors

- **User**: Toggles between gated review mode and un-gated YOLO mode depending on their current workflow and risk tolerance.
- **Model / Agent**: Continues emitting `edit` and `write` tool calls normally regardless of mode.
- **Edit Review Extension**: Maintains the review gate enabled/disabled state, bypasses interception when in YOLO mode, and keeps the TUI mode indicator synchronized.

## Trigger

The user invokes the review gate toggle command (e.g., `/review` or `/review-gate`) or presses the registered toggle keyboard shortcut.

## Preconditions

- The edit review extension is loaded in `pi-coding-agent`.
- The session is running in interactive TUI mode (`ctx.hasUI === true`).
- By default on a fresh session, the review gate starts **enabled** (Review mode) unless explicitly configured otherwise.

## Main Success Scenario

1. On session start, the extension initializes the review gate in **Review mode** (enabled) and renders a persistent mode indicator in the TUI status area (e.g., `review: on`).
2. While in Review mode, `edit` and `write` tool calls are intercepted and presented in the review gate (UC-01 / UC-03).
3. The user decides to work without manual approval prompts (e.g., rapid prototyping or trusted batch refactoring) and toggles the review gate off via the slash command or keyboard shortcut.
4. The extension transitions to **YOLO mode** (review gate disabled):
   - Updates the persistent TUI mode indicator immediately to a visually distinct warning/accent state (e.g., `review: YOLO`).
   - Displays a brief confirmation notification to the user indicating that the review gate is disabled.
5. The model emits one or more `edit` or `write` tool calls.
6. Because the review gate is disabled, the extension immediately lets each `tool_call` pass through without computing a preview diff or opening the review UI.
7. The built-in `edit` and `write` tools execute directly and modify files on disk without interruption.
8. Later, when the user wants manual oversight again, the user toggles the review gate back on.
9. The extension transitions back to **Review mode**, updates the persistent mode indicator (e.g., `review: on`), notifies the user, and resumes intercepting subsequent `edit` and `write` tool calls.

## Alternative Flows & Edge Cases

### A1: Explicit mode arguments vs. toggle
- Invoking the command without arguments toggles between Review mode and YOLO mode.
- Invoking with an explicit argument (e.g., `/review on`, `/review off`, or `/review yolo`) sets the requested mode deterministically instead of flipping it.
- Invalid arguments leave the current mode unchanged and display brief usage guidance.

### A2: Toggling while an agent turn is actively running
- Toggling the mode mid-turn takes effect immediately for any subsequent `edit`/`write` `tool_call` events in that turn:
  - Switching to YOLO mode allows upcoming `edit`/`write` calls to pass through without prompting.
  - Switching back to Review mode ensures upcoming `edit`/`write` calls are intercepted by the review gate.

### A3: Switching to YOLO mode from inside an open review gate (optional convenience)
- If the review gate exposes a quick action to switch to YOLO mode (e.g., "Approve & YOLO"), the extension disables the gate, updates the mode indicator, approves the current pending `tool_call`, and lets subsequent `edit`/`write` calls pass through without gating.

### A4: Session resume, switch, or branch navigation
- If the mode state is persisted in session entries, resuming a session or navigating session branches restores the mode for that branch and immediately refreshes the TUI mode indicator.
- Starting a brand-new session resets to the safe default (**Review mode**) unless overridden by a CLI flag or user configuration.

### A5: Non-interactive / headless mode (`ctx.hasUI === false`)
- TUI status indicator updates (`ctx.ui.setStatus`) and notifications (`ctx.ui.notify`) are skipped cleanly when no UI is attached.
- If a CLI flag is provided (e.g., `--yolo` / `--no-review`), it can initialize the mode before the session starts.

## Postconditions

- When disabled (**YOLO mode**): `edit` and `write` tool calls bypass the review gate completely and execute normally without UI interruption, and the TUI prominently indicates YOLO mode.
- When enabled (**Review mode**): all `edit` and `write` tool calls are intercepted per UC-01 through UC-06, and the TUI clearly indicates Review mode.

## Acceptance Criteria

- [ ] Users can toggle the review gate on and off during an active session (via slash command and/or keyboard shortcut).
- [ ] Disabling the review gate completely bypasses the diff preview and review UI for both `edit` and `write` tool calls (YOLO mode).
- [ ] Re-enabling the review gate immediately restores interception for subsequent `edit` and `write` tool calls.
- [ ] A persistent mode indicator is visible in the TUI at all times and updates immediately when the mode changes.
- [ ] The YOLO mode indicator is visually distinct from the Review mode indicator so users can tell at a glance that file changes are not being gated.
- [ ] Fresh sessions start in Review mode by default (safe-by-default) unless explicitly configured otherwise.
- [ ] Mode indicator updates are safely guarded in non-interactive (`ctx.hasUI === false`) environments.

## Implementation Notes (Pi Extension Context)

- Register a command via `pi.registerCommand("review", ...)` (supporting toggle as well as `on` / `off` / `yolo`) and a shortcut via `pi.registerShortcut(...)`, and optionally a startup flag via `pi.registerFlag(...)`.
- Render the persistent mode indicator in the footer status line via `ctx.ui.setStatus("edit-review", ...)` using `ctx.ui.theme` styling (e.g., muted/accent for Review mode, warning/error color for YOLO mode), and refresh it on `session_start` and `session_tree` (as well as on every toggle).
- Optionally persist mode changes across session resumes/branches with `pi.appendEntry("edit-review-mode", { enabled })` and reconstruct state from `ctx.sessionManager.getBranch()`.
- In the `pi.on("tool_call", ...)` handler, short-circuit immediately (`if (!reviewEnabled) return;`) before reading files or computing diffs so YOLO mode adds zero overhead.
