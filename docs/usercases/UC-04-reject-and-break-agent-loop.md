# UC-04: Reject a Proposed Change and Break the Agent Loop

## Summary

When the user rejects a proposed `edit` or `write` change in the review gate, the extension blocks the tool call so the file is not modified and breaks the current agent loop immediately, returning control to the user so they can send a follow-up prompt explaining why the change was rejected and what they want the model to do next.

## Actors

- **User**: Rejects an unwanted or incorrect proposed change and wants to take over the conversation before the model acts further.
- **Model / Agent**: Proposed the change; must stop its current turn rather than immediately retrying on its own.
- **Edit Review Extension**: Blocks the tool call, terminates the active agent loop, and records the rejection clearly in the tool result.

## Trigger

While reviewing a proposed `edit` or `write` diff in the review gate (UC-01 / UC-03), the user selects **Reject** (or presses `Esc`).

## Preconditions

- The review gate is open for a pending `edit` or `write` tool call.
- The target file on disk has not yet been modified by this tool call.

## Main Success Scenario

1. The user inspects the unified diff and decides the proposed change should not be applied.
2. The user selects **Reject** in the review gate.
3. The review gate closes.
4. The extension blocks the `tool_call` with a clear rejection reason (e.g., `"Edit rejected by user. Wait for user instructions."`) and signals termination of the current agent loop.
5. The target file on disk is **not** modified.
6. The agent loop stops immediately without invoking another LLM turn or running subsequent tools.
7. Control returns to the Pi prompt input, allowing the user to type and send a follow-up prompt explaining why the change was rejected and how the model should proceed.
8. When the user sends their next prompt, the conversation history includes the blocked tool result so the model knows its previous edit was rejected and was never applied to disk.

## Alternative Flows & Edge Cases

### A1: Multiple tool calls in the same assistant turn
- Suppose the assistant emitted multiple tool calls in one message (e.g., two `edit` calls, or a `read` followed by an `edit`).
- Once the user rejects a change, remaining unreviewed `edit`/`write` calls in the same turn must **not** prompt the user again or execute; they should also be blocked/terminated so the loop breaks cleanly on the first rejection.
- Note: In Pi's `tool_call` lifecycle, `terminate: true` stops the agent loop early only when every finalized result in the batch is terminating (or when `ctx.abort()` is invoked). If an earlier sibling tool call in the same batch already ran or was approved without `terminate: true`, the extension must ensure the agent loop still breaks (e.g., by combining `{ block: true, terminate: true }` with `ctx.abort()` or equivalent turn termination) so the model does not auto-continue.

### A2: User presses `Esc` or `Ctrl+C` while in the review gate
- Treated identically to **Reject**: the file is untouched, the tool call is blocked, and the agent loop breaks cleanly so control returns to the user.

### A3: Model tries to continue after rejection
- Because the agent loop is broken, the model does **not** get an automatic follow-up turn to guess why the edit was rejected. The next model turn only starts when the user explicitly submits a new prompt.

## Postconditions

- The target file on disk is completely unchanged.
- The tool call is recorded as blocked/rejected in session history.
- The agent loop is idle and waiting for the user's next prompt.

## Acceptance Criteria

- [ ] Selecting **Reject** prevents `edit` or `write` from modifying the file on disk.
- [ ] Selecting **Reject** breaks the agent loop immediately; the model does not automatically run another turn.
- [ ] Control returns cleanly to the interactive user prompt so the user can explain the rejection and give new instructions.
- [ ] Rejecting one edit in a multi-tool assistant turn prevents subsequent unapproved edits in that turn from executing and still breaks the agent loop.
- [ ] Pressing `Esc` in the review gate safely rejects and breaks the loop without writing to disk.
- [ ] The session history accurately reflects that the tool call was rejected and not applied.

## Implementation Notes (Pi Extension Context)

- Return `{ block: true, reason: "Rejected by user.", terminate: true }` from the `tool_call` handler.
- Account for multi-tool batches: per Pi's `tool_call` semantics, `terminate` only stops early if every finalized result in the batch is terminating. Track a per-turn rejection flag so subsequent sibling `tool_call` events in the same turn are also blocked with `terminate: true`, and call `ctx.abort()` if an earlier sibling in the same batch was already approved so the agent loop is guaranteed to break.
