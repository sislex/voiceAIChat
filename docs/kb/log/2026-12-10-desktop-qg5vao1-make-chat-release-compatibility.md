---
title: make-chat-release-compatibility
date: 2026-12-10
machine: desktop-qg5vao1
author: Nikolay.Tola
---

# Make chat release compatibility

- Narrow delegated queue-item IDs by command type. The optional ID on queue control does not widen delegated authorization.
- Include `conversation_queue_preferences` in the environment snapshot exclusion file, matching the existing sensitive-table classification.
- Match the SQL keyword `REFERENCES` with word boundaries in the PostgreSQL schema assertion. The table name `conversation_queue_preferences` contains that substring, while the generated foreign key is correctly emitted separately.
- Align the new question-form assertions with the existing parser contract, which omits `multi` unless it is true. All 19 question tests pass.
- The focused ownership and PostgreSQL schema tests pass; the snapshot fixture also passes with LF line endings in its exclusion file.
- The complete server suite passes (2,714 tests). The affected-check suite passes all 66 tests when rerun without the two-CPU container limit.

The verified behavior is documented in [LLM and queue handling](../llm.md).
