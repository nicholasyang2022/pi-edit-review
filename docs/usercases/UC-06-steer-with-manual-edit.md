# UC-06: Steer the Model via Manual Edit (Without Direct Disk Write)

## Summary

From the review gate, the user can choose to manually edit the proposed file content directly in an editor. Rather than writing the user's manual edit straight to the target file on disk, the extension captures the user's edited result from a temporary buffer, keeps the target file untouched, and sends the user's manual edit back to the model within the active agent loop. This lets the model review the user's changes, fix any typos or inconsistencies, and propose a clean final edit for approval.

## Actors

- **User**: Wants to directly tweak the proposed code (e.g., adjust logic, naming, or formatting) instead of describing the change in prose.
- **Model / Agent**: Receives the user's manual edit as steering input, validates it (catching typos, missing imports, syntax errors, etc.), and decides how to update the file via a new `edit` or `write` tool call.
- **Edit Review Extension**: Stages the proposed file content in a temporary buffer, launches the editor, diffs/captures the user's modifications, cleans up the temporary file, blocks the original tool call, and sends the user's edit back to the model.

## Trigger

While reviewing a proposed `edit` or `write` diff in the review gate (UC-01 / UC-03), the user selects **Edit**.

## Preconditions

- The review gate is open for a pending `edit` or `write` tool call.
- The extension has computed the proposed post-edit file content in memory.
- The target file on disk has not been modified by this tool call.

## Main Success Scenario

1. The user inspects the unified diff and decides it is faster or clearer to edit the code directly.
2. The user selects **Edit** in the review gate.
3. The extension creates a temporary scratch file (outside the target path, e.g., in the OS temp directory) preserving the original filename extension so the editor provides proper syntax highlighting, and populates it with the model's **proposed post-edit content**.
4. The extension opens the temporary file for editing (e.g., suspending the TUI and launching `$VISUAL` / `$EDITOR` / fallback editor, or opening an in-TUI editor).
5. The user edits the temporary file, saves it, and exits the editor.
6. The extension resumes the TUI, reads the updated content from the temporary file, and deletes the temporary file.
7. The extension verifies that the target file on disk was **never** modified.
8. The extension computes the diff between the model's proposed content (and/or the original on-disk file) and the user's manually edited content.
9. The review gate closes and the extension blocks the original `tool_call` **without** terminating the agent loop (`terminate` is not set / `false`), returning a structured steering payload to the model that clearly states:
   - The original tool call was **not** applied to disk.
   - The user manually edited the proposed change and wants the model to review it (including checking for typos, syntax errors, or inconsistencies) and decide how to proceed.
   - The diff of the user's manual changes (and/or the user's edited content, bounded appropriately for large files).
10. The agent loop continues: the model inspects the user's manual edit, fixes any typos or issues if present, and issues a new `edit` or `write` tool call (or responds to the user).
11. The model's new `edit` or `write` tool call goes through the review gate (UC-01) so the user can approve the clean final diff before anything is written to disk.

## Alternative Flows & Edge Cases

### A1: User exits the editor without making any changes
- The temporary file content is byte-for-byte identical to the model's proposed content.
- The extension deletes the temporary file, notifies the user (e.g., `"No manual edits detected"`), and returns to the review gate so the user can approve, reject, or try again—rather than sending a meaningless no-op steering message to the model.

### A2: User reverts back to the original on-disk file content
- The user deletes the model's proposed changes in the editor so the temporary file matches the original on-disk file.
- Because the user deliberately altered the model's proposal, the extension may either send the diff back to the model explaining the user reverted the proposed change, or ask the user whether they meant to reject/steer. (At minimum, the target file remains untouched.)

### A3: Editor fails to launch or exits with a non-zero exit code
- If `$VISUAL` / `$EDITOR` is unset, missing, or crashes with a non-zero exit code, the extension cleans up the temporary file, displays a clear error notification in the review gate, and returns to the review gate without modifying the target file or breaking the session.

### A4: User introduces a typo or syntax error in the manual edit
- The extension does **not** reject or block the user's edit for syntax errors and does **not** write it to disk.
- The raw manual edit is forwarded to the model specifically so the model can catch and fix the typo before proposing the next `edit`/`write` call.

### A5: Target file is a brand-new file (`write` to non-existent path)
- The temporary file is pre-populated with the proposed new file content (`event.input.content`).
- The target path is still **not** created on disk.
- The user's edits to the temporary file are sent back to the model as steering feedback.

### A6: Very large files
- Sending a compact unified diff of the user's modifications relative to the model's proposed content (rather than always dumping an entire multi-thousand-line file) keeps the steering payload concise and within context limits, while still giving the model exact visibility into every change the user made.

### A7: Cleanup guarantee
- The temporary scratch file must always be deleted (e.g., in a `finally` block) even if reading fails, the editor errors, or the user aborts.

## Postconditions

- **Invariant**: The target file on disk is **never** directly written by the manual edit flow.
- Temporary scratch files are cleaned up from disk.
- The original `tool_call` is blocked without breaking the agent loop.
- The model receives the user's manual edit as steering input and can review/fix typos before proposing a new tool call.

## Acceptance Criteria

- [ ] Selecting **Edit** opens a temporary copy pre-populated with the proposed file content (preserving the file extension).
- [ ] Editing and saving the temporary file never modifies the actual target file on disk.
- [ ] The user's manual edit (as a clear diff/payload) is returned to the model in the active agent loop without terminating the loop.
- [ ] The steering message instructs the model that the change was not applied to disk and asks the model to review the user's manual edit (allowing it to catch and fix typos) and decide the next edit.
- [ ] Exiting the editor with no changes returns to the review gate without sending a no-op steering message.
- [ ] Editor launch failures are handled gracefully without crashing or corrupting the TUI.
- [ ] Temporary files are always cleaned up after the editor exits.
- [ ] Any subsequent `edit`/`write` tool call emitted by the model is gated by the review UI as usual.

## Implementation Notes (Pi Extension Context)

- When launching an external terminal editor (`$VISUAL || $EDITOR || "vi"`) from inside a `ctx.ui.custom()` component, suspend/restore the TUI cleanly (using Pi's TUI suspend/resume or `child_process.spawnSync` with inherited stdio while TUI rendering is paused) so terminal raw mode and screen state are restored properly on exit.
- Return `{ block: true, reason: ... }` from `tool_call` (without `terminate: true`) containing the unified diff between the model's proposed content and the user's edited content, plus clear instructions for the model to review, fix any typos, and re-propose the edit.
