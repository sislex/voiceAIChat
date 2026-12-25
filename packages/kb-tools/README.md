# @sislexa/kb-tools

Dependency-free Node.js (20+) CLI for Markdown knowledge bases. Run from a
repository root: `sislexa-kb check|index|log|touch|fragment|fold|migrate|prepare|verify|search|context|impact`.
No arguments runs check and index. `check --strict` fails on stale topics,
missing package instructions or broken links. Search/context accept `--json`.

Configure `kb.config.json` at the repository root:

```json
{
  "kbDir": "knowledge",
  "packageGlobs": [],
  "indexTitle": "Module knowledge base",
  "logDir": "knowledge/journal",
  "indexPath": "knowledge/INDEX.md",
  "generatedIndexPath": "generated/knowledge"
}
```

All paths are relative to the repository root. `indexPath` is the generated
Markdown index; `generatedIndexPath` is the directory of prepared JSON search
artifacts (replaced by prepare). Keep that directory separate from source files.
Package globs support `*`, `?`, and `**` directory segments; matching packages
with package.json require AGENTS.md. An empty array disables this check.
Topics have YAML frontmatter with title and areas
(a list of repository-relative source paths). The log and generated index are
excluded from search. `impact` compares origin/main and the working tree;
repositories without origin/main still report working-tree changes.

Without config, Core defaults remain docs/kb, apps/* and packages/*,
"База знаний voiceAIChat", docs/kb/log, docs/kb/README.md and generated/kb.
Release owner: `npm run pack:kb-tools -- <output-directory>` in Core produces
an npm archive and integrity.json. Consumers pin that archive in vendor/.

Ignore indexPath in Git. Both check and index generate it locally. Run migrate
once to move old review metadata into reviews/<topic.md>/baseline.json.

- Run `sislexa-kb fragment <topic>` and fill the new Markdown file, or pass
  Markdown as a second argument. Start with a heading and use links relative to
  the topic. Search, context and prepare include fragments under the same ID.
- Verify the source and run `sislexa-kb touch <topic>`. Each call creates a
  separate review with the date and HEAD. Commit new reviews, fragments and log
  entries with the code. Later code-only commits still make the topic stale.
- Only integrators run `sislexa-kb fold`. Check before and after, then commit
  changed topics and consumed fragment deletions. Files in sibling
  fragments/<topic.md>/ are folded in lexical order.

Owner repositories invoking `npx sislexa-kb` use the binary supplied by their
installed `@sislexa/kb-tools` package. A Core source change alone does not update
those installations: the release operator must pack/publish the fixed package,
update consumer version/archive pins and lockfiles, and reinstall dependencies.
Version pins and release publication are operator-owned; this fix does not
publish a release or change consumer pins.
