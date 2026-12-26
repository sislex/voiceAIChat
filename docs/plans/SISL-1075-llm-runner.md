# SISL-1075 follow-up for sislex/llm-runner

Status: open. Reproduced by inspection of origin/dev at 3b2d51a.

- In src/server.ts:73 remove the Claude-only dependency on the 100,000 character systemPrompt check. Retain type validation and the HTTP body budget.
- In src/cli/claudeCli.ts:67–81 use the existing stream-json stdin path for plain text too, including workspace turns. Preserve the existing image content and session options.
- At lines 101 and 283 write the complete system text (including joined hints) to a private per-run file. Verify the pinned CLI supports --system-prompt-file for replacement and --append-system-prompt-file for append. Pass only its path, remove the file on exit, spawn error and cancellation. Check other variable-length CLI options.
- Test claudeInvocation and the spawn boundary with 300 KiB of Cyrillic in each field, append and replace, workspace and images. Assert exact content, no large argv entries, cleanup and HTTP acceptance. Publish the runner and verify a Core-to-Core /mode turn against it.
