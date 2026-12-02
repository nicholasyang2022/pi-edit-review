# UC-01: Intercept and Approve File Changes (`edit` and `write`)

## Summary

The extension intercepts every `edit` and `write` tool call emitted by the model before it modifies the filesystem, computes the resulting diff, presents an interactive review gate to the user, and allows the tool call to execute once the user approves it.

## Actors

- **User**: Reviews proposed file changes and decides whether to approve, reject, or steer.
- **Model / Agent**: Proposes file changes using the built-in `edit` or `write` tool.
- **Edit Review Extension**: Hooks tool execution, computes the preview diff, renders the review UI, and enforces the user's decision.

## Trigger

The model invokes either the `edit` tool or the `write` tool during an active agent turn.

## Preconditions

- The edit review extension is loaded in `pi-coding-agent`.
- The session is running in interactive TUI mode (`ctx.hasUI === true`).
- The model emits a `tool_call` event for `edit` or `write`.

## Main Success Scenario

1. The extension intercepts the `tool_call` event for `edit` or `write` before the tool executes.
2. The extension resolves the target file path relative to the session working directory (`ctx.cwd`).
3. The extension computes the before/after content:
   - For **`edit`**: reads the current file from disk and applies the requested replacement(s) in memory to produce the proposed content without modifying the file on disk.
   - For **`write`** on a non-existent path: treats the before content as empty and the after content as `event.input.content`. (For `write` on an existing path, see **UC-03**.)
4. The extension opens the interactive review gate UI displaying:
   - The operation type (`edit`, `write (new file)`, or `write (overwrite)`) and target file path.
   - The syntax-highlighted unified diff (see **UC-02**).
   - Available actions: **Approve**, **Reject**, **Steer**, and **Edit**.
5. Execution pauses until the user selects an action.
6. The user selects **Approve**.
7. The review gate closes and the extension allows the `tool_call` to proceed unmodified.
8. The built-in `edit` or `write` tool executes, writes the approved change to disk, and returns its normal tool result to the model.
9. The agent loop continues normally.

## Alternative Flows & Edge Cases

### A1: `edit` tool call cannot be applied cleanly in memory
- If the target file does not exist, or an `oldText` block does not match uniquely (or overlaps another edit), the extension cannot construct a valid diff preview.
- The extension does **not** hang or crash; it lets the `edit` tool call pass through (or reports the preview error) so the built-in `edit` tool returns its standard validation error to the model without writing to disk.

### A2: Multiple `edit`/`write` tool calls in a single assistant turn
- If the model emits multiple `edit`/`write` calls in the same assistant message, each tool call is preflighted and presented to the user sequentially in order.
- Approving one call proceeds to the review gate for the next call in the batch.
- Note: Because sibling calls in a batch are preflighted before execution, if two sibling calls target the same file, the extension should clearly handle or warn about stacked edits if needed.

### A3: Non-interactive / headless mode (`ctx.hasUI === false`)
- When Pi runs in print/JSON/headless mode without a TUI, interactive review is unavailable.
- The extension must not block indefinitely waiting for UI input; it must follow a deterministic fallback policy (default: allow pass-through or fail-closed if configured for strict gating, clearly documented).

### A4: User cancels / presses Escape during review
- Pressing `Esc` in the review gate is treated consistently with **Reject** (UC-04), ensuring no unapproved change is written to disk.

## Postconditions

- On **Approve**: the target file on disk reflects the exact proposed change, and the agent loop continues with the standard tool result.
- On any non-approve decision: the target file on disk remains completely unchanged.

## Acceptance Criteria

- [ ] Both `edit` (single and multi-hunk edits) and `write` tool calls are intercepted before filesystem mutation.
- [ ] Non-file-mutating tools (`read`, `grep`, `find`, `ls`, etc.) are not intercepted by this gate.
- [ ] No bytes are written to the target file while the review gate is open.
- [ ] Approving a change closes the review UI, executes the original tool call, writes the file, and resumes the agent loop.
- [ ] Invalid `edit` payloads (missing file, non-matching `oldText`) do not crash the extension.
- [ ] Running in non-interactive mode does not hang.

## Implementation Notes (Pi Extension Context)

- Hook `pi.on("tool_call", ...)` and narrow using `isToolCallEventType("edit", event)` and `isToolCallEventType("write", event)`.
- Present the interactive gate via `ctx.ui.custom(...)`.
- Returning `undefined` (or `{ block: false }`) from `tool_call` allows normal tool execution.
