# UC-02: Unified Diff Rendering with Syntax Highlighting

## Summary

The review gate renders proposed file changes in unified diff format, combining diff-level highlighting (additions, deletions, hunk headers, context) with underlying language syntax highlighting so the user can inspect code changes accurately and comfortably.

## Actors

- **User**: Inspects the rendered diff in the TUI review gate.
- **Edit Review Extension**: Computes the unified diff, applies language syntax highlighting and diff highlighting together, and provides viewport navigation.

## Trigger

An `edit` or `write` tool call is intercepted (UC-01 or UC-03) and a before/after content pair is ready to display.

## Preconditions

- The extension has both the original file content (empty for new files) and the proposed file content, plus the target file path.
- The TUI viewport dimensions (terminal width and height) are available.

## Main Success Scenario

1. The extension generates a unified diff between the original content and the proposed content with surrounding context lines (e.g., 3 lines of context per hunk).
2. The extension detects the programming language / grammar from the target file path (file extension and well-known filenames such as `Dockerfile`, `Makefile`, etc.).
3. The extension syntax-highlights the source lines of the file so that multi-line constructs (e.g., block comments, multi-line strings) retain accurate token colors across hunk lines where feasible.
4. The extension layers diff styling on top of the syntax-highlighted tokens without destroying foreground syntax colors:
   - **Added lines (`+`)**: green gutter/marker and subtle added-line background tint, preserving underlying syntax token foreground colors.
   - **Removed lines (`-`)**: red gutter/marker and subtle removed-line background tint, preserving underlying syntax token foreground colors.
   - **Context lines (` `)**: neutral background with normal syntax highlighting.
   - **Hunk headers (`@@ -oldStart,oldCount +newStart,newCount @@`)**: distinct muted/accent styling separating hunks.
   - **Line numbers**: old and new line numbers aligned in a gutter alongside the diff marker (`+`, `-`, ` `).
5. The extension displays a compact header summarizing the file path, operation type, and diff stats (e.g., `+12 -4`).
6. If the diff exceeds the visible terminal height, the user can scroll through the diff (line-by-line, page-by-page, jump to top/bottom, and jump between hunks) while keeping the header and action bar visible.

## Alternative Flows & Edge Cases

### A1: Unknown or unsupported file extension
- If no syntax grammar matches the file path, the diff still renders in full unified diff format with diff highlighting (gutter markers and line background/foreground colors) over plain text.

### A2: Long lines exceeding terminal width
- Lines wider than the available viewport width must not corrupt terminal layout or ANSI escape sequences.
- Lines are cleanly truncated/clipped or horizontally scrollable/wrapped while properly resetting ANSI styles at line boundaries.

### A3: Brand-new file (`write` to non-existent path)
- All lines are rendered as unified diff additions (`+`) with new-file line numbers and full syntax highlighting.

### A4: Large diffs
- Very large diffs (e.g., thousands of lines) must remain responsive during rendering and scrolling (e.g., virtualized viewport rendering or bounded syntax-highlighting work).

### A5: Binary or non-UTF-8 content
- If the existing file or new content contains binary/non-text bytes, the extension falls back to a safe summary message (e.g., "Binary file differs" with byte sizes) instead of dumping raw control characters to the TUI.

### A6: Whitespace-only or trailing-newline changes
- Changes involving only trailing newlines (`\ No newline at end of file`) or indentation/whitespace are still represented accurately in the unified diff rather than appearing blank or misleading.

## Postconditions

- The user has an accurate, readable, syntax-highlighted unified diff view of the exact change being proposed before making an approve/reject/steer decision.

## Acceptance Criteria

- [ ] Unified diff format is supported with hunk headers (`@@ ... @@`), context lines, `+`/`-` prefixes, and old/new line numbers.
- [ ] Added and removed lines show both diff highlighting (marker + background/tint) and underlying language syntax highlighting simultaneously.
- [ ] Syntax highlighting works for common languages (TypeScript, JavaScript, Python, Go, Rust, JSON, Markdown, YAML, Shell, etc.) and degrades gracefully to plain text for unknown file types.
- [ ] ANSI escape codes never leak or bleed across lines or into surrounding TUI chrome.
- [ ] Multi-screen diffs can be scrolled smoothly without losing visibility of the file header or action controls.
- [ ] Binary files and very long lines do not break TUI rendering.

## Implementation Notes (Pi Extension Context)

- Use Pi's theme palette (`ctx.ui.theme` / `highlightCode` if exposed by `@earendil-works/pi-coding-agent` or a dedicated highlighter + diff library) so colors harmonize with the active terminal theme.
- Ensure background ANSI codes for diff lines are re-applied after syntax token resets (`\x1b[0m` / `\x1b[39m`) so the diff background spans the full line width cleanly.
