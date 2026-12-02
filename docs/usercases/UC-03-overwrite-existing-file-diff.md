# UC-03: Reviewing `write` Overwrites Against Existing File Content

## Summary

When the model uses the `write` tool to overwrite a file that already exists on disk, the extension reads the existing file content and renders a unified diff between the existing file and the new content, rather than displaying the entire file as newly added lines.

## Actors

- **User**: Reviews what is actually changing when the model rewrites an existing file.
- **Model / Agent**: Invokes the `write` tool targeting an already-existing file path.
- **Edit Review Extension**: Detects that the target file already exists, reads its current content, and computes a unified diff against `event.input.content`.

## Trigger

The model invokes the `write` tool with a `path` that already exists on the filesystem.

## Preconditions

- The edit review extension is active.
- The target file at `path` (resolved against `ctx.cwd`) already exists on disk and is a regular file (or symlink to a regular file).

## Main Success Scenario

1. The extension intercepts the `tool_call` event for `write`.
2. The extension checks whether the resolved target path already exists on disk.
3. Because the file exists, the extension reads the current UTF-8 content of the existing file from disk.
4. The extension computes a unified diff with:
   - **Old content**: existing on-disk file content.
   - **New content**: `event.input.content` from the `write` tool call.
5. The review gate UI clearly labels the operation as an overwrite (e.g., `write (overwrite) <path>`) along with accurate `+added -removed` line statistics.
6. The unified diff renders only the changed hunks (plus context lines) with both diff highlighting and syntax highlighting (UC-02), allowing the user to immediately spot accidental deletions or unintended modifications.
7. The user proceeds with any review action: **Approve** (UC-01), **Reject** (UC-04), **Steer** (UC-05), or **Edit** (UC-06).

## Alternative Flows & Edge Cases

### A1: Overwrite produces identical content (no-op write)
- The existing file content is byte-for-byte identical to `event.input.content`.
- The review gate displays a clear indicator such as `No changes (identical to existing file)` instead of an empty or broken diff view, while still allowing the user to approve, reject, or steer.

### A2: Overwrite truncates a non-empty file to empty
- `event.input.content` is empty (`""`) while the existing file has content.
- All existing lines are shown as removals (`-`) in the unified diff, making the destructive truncation unmistakable to the user.

### A3: Overwrite populates an existing empty file
- The existing file is 0 bytes and `event.input.content` is non-empty.
- The operation is still labeled as an overwrite (or existing empty file), and all new lines are shown as additions (`+`).

### A4: Existing file is unreadable (permissions error) or a directory
- If the path cannot be read as a regular file, the extension does not crash; it displays a clear warning or lets the built-in `write` tool surface its standard error.

### A5: Existing file is binary
- If the existing file contains binary data, the extension falls back to the binary diff summary behavior (UC-02 A5) rather than attempting line-by-line text diffing.

## Postconditions

- The user sees an accurate old-vs-new unified diff for every `write` overwrite before any disk write occurs.
- If the user rejects or steers, the original file on disk remains completely intact.

## Acceptance Criteria

- [ ] Calling `write` on an existing file computes a diff against the current on-disk file rather than showing all lines as `+` additions.
- [ ] The review header distinguishes `write` on an existing file (overwrite) from `write` on a new file.
- [ ] Unchanged regions of the overwritten file are collapsed into standard unified diff context/hunks rather than dumped in full.
- [ ] Identical-content overwrites display an explicit "no changes" state cleanly.
- [ ] Full-file truncation (`content: ""`) displays all existing lines as `-` removals.
- [ ] The existing file is never modified prior to explicit approval.

## Implementation Notes (Pi Extension Context)

- Use `fs.readFile` (with `ENOENT` handling) on the path resolved relative to `ctx.cwd` before constructing the diff.
- Reuse the same unified diff + syntax highlighting pipeline from UC-02 for both `edit` and `write (overwrite)`.
