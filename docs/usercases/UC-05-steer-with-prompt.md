# UC-05: Steer the Model with a Feedback Prompt

## Summary

Instead of approving an imperfect change or rejecting and breaking the entire agent loop, the user can steer the model directly from the review gate by providing a short feedback prompt. The unapproved change is blocked (not written to disk), and the user's steering prompt is returned to the model within the active agent loop so it can immediately revise its proposal.

## Actors

- **User**: Spots a flaw or wants a different approach in the proposed diff and provides inline guidance.
- **Model / Agent**: Receives the steering feedback and generates a revised `edit` or `write` tool call in the next step of the loop.
- **Edit Review Extension**: Captures the user's steering prompt, blocks the unapproved tool call without breaking the loop, and delivers the steering feedback to the model.

## Trigger

While reviewing a proposed `edit` or `write` diff in the review gate (UC-01 / UC-03), the user selects **Steer**.

## Preconditions

- The review gate is open for a pending `edit` or `write` tool call.
- The target file on disk has not been modified by this tool call.

## Main Success Scenario

1. The user reviews the unified diff and decides the change is close but needs adjustment (e.g., "Use a `Map` instead of a plain object" or "Preserve the existing JSDoc comment").
2. The user selects **Steer** in the review gate.
3. The review gate opens a prompt input area (either inline below the diff or in a focused input view) where the user can type their steering instruction while still referencing the file path/diff context.
4. The user enters their steering prompt and submits it.
5. The review gate closes.
6. The extension blocks the `tool_call` **without** terminating the agent loop (`terminate` is not set / `false`), returning a structured reason that includes:
   - Confirmation that the proposed change was **not** applied to disk.
   - The user's exact steering prompt instructing the model how to revise the change.
7. The agent loop continues: the model receives the blocked tool result containing the user's steering prompt, adjusts its plan, and emits a revised `edit` or `write` tool call (or replies to the user).
8. Any revised `edit` or `write` tool call emitted by the model goes through the review gate again (UC-01).

## Alternative Flows & Edge Cases

### A1: User cancels while typing the steering prompt
- If the user presses `Esc` inside the steering prompt input, the extension cancels the steering input and returns the user to the diff review gate (preserving scroll position and diff state) rather than rejecting or submitting.

### A2: User submits an empty or whitespace-only steering prompt
- The extension does not send an empty steering instruction to the model.
- It either prompts the user to enter non-empty feedback or returns to the review gate so the user can choose **Reject** if they do not want to provide guidance.

### A3: Multi-line steering feedback
- The input widget should support editing comfortably (and ideally multi-line input via Shift+Enter or an expanded input box) so users can give clear, structured instructions.

### A4: Multiple tool calls in the same assistant turn
- If the model emitted multiple `edit`/`write` calls in the same turn and the user steers on one of them, the extension may either continue reviewing remaining independent calls or block remaining calls on the same file with a note that the user steered the earlier edit—ensuring no stale edit is silently applied on top of a blocked edit.

## Postconditions

- The target file on disk is **not** modified by the steered tool call.
- The agent loop remains active.
- The model receives the user's steering prompt and can immediately produce a revised change.

## Acceptance Criteria

- [ ] The review gate provides a **Steer** action alongside Approve, Reject, and Edit.
- [ ] Submitting a steering prompt blocks the `edit`/`write` tool call so the file on disk remains untouched.
- [ ] Unlike **Reject** (UC-04), submitting a steering prompt does **not** break the agent loop.
- [ ] The model receives the user's exact steering text and clearly knows the previous edit was not applied.
- [ ] Cancelling the steering prompt input returns the user to the diff review gate without losing state.
- [ ] Empty/whitespace-only steering prompts are rejected/ignored rather than sent to the model.
- [ ] Subsequent revised `edit`/`write` calls from the model are intercepted by the review gate as usual.

## Implementation Notes (Pi Extension Context)

- Return `{ block: true, reason: "Edit not applied. User steering feedback:\n\n" + userPrompt }` from `tool_call` (without `terminate: true`).
- Because `block: true` returns a tool error/result message directly to the model and continues the agent loop, the model naturally incorporates the feedback on its very next turn.
