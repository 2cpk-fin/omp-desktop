// Self-check for src/settings/importers.ts: `node scripts/check-import.ts`. Exits non-zero on the first failed assert.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// The app imports without extensions (Vite resolves them); Node needs `.ts` added.
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (e) {
      if (specifier.startsWith(".")) return next(`${specifier}.ts`, context);
      throw e;
    }
  },
});
// platform.ts reads navigator at import time.
if (!globalThis.navigator) Object.assign(globalThis, { navigator: { platform: "MacIntel" } });

// Dynamic: the resolve hook above must be registered before the app modules load.
const m = await import("../src/settings/importers.ts");

// Cursor env syntax and serverUrl.
assert.equal(m.cursorEnv("Bearer ${env:TOKEN} ${HOME}"), "Bearer ${TOKEN} ${HOME}");
assert.deepEqual(m.toOmpServer({ serverUrl: "https://x.dev/mcp", headers: { Authorization: "${env:KEY}" }, disabled: true }), {
  headers: { Authorization: "${KEY}" },
  url: "https://x.dev/mcp",
});
assert.deepEqual(m.toOmpServer({ command: "npx", args: ["-y", "${env:PKG}"], env: { FOO: "${env:FOO}" } }), {
  command: "npx",
  args: ["-y", "${PKG}"],
  env: { FOO: "${FOO}" },
});

// Details never carry secret values.
assert.equal(m.mcpDetail({ url: "https://api.example.com/mcp?key=abc", headers: { Authorization: "Bearer s3cret" } }), "api.example.com");
const detail = m.mcpDetail({ command: "srv", args: ["--api-key", "s3cret", "--token=s3cret", "--port", "80"], env: { KEY: "s3cret" } });
assert.equal(detail, "srv --api-key ••• --token=••• --port 80");
assert.ok(!detail.includes("s3cret"));

// Slash command to skill.
const cmd = m.commandToSkill("review", '---\ndescription: Review "this" diff\nallowed-tools: Bash\n---\n\nReview $ARGUMENTS carefully.\n');
assert.equal(cmd, '---\nname: review\ndescription: "Review \\"this\\" diff"\n---\n\nReview the text the user wrote after the command carefully.\n');
assert.match(m.commandToSkill("x", "Do it."), /^---\nname: x\ndescription: "Slash command \/x imported from Claude Code"\n---\n\nDo it\.\n$/);

// Frontmatter fill-in.
assert.equal(m.fillSkillFrontmatter("# Title\n\nDoes a thing.\n", "s", "fb"), '---\nname: s\ndescription: "Does a thing."\n---\n\n# Title\n\nDoes a thing.\n');
assert.equal(m.fillSkillFrontmatter("---\nname: s\n---\n# T\n", "s", "fb"), '---\ndescription: "fb"\nname: s\n---\n# T\n');
const full = "---\nname: s\ndescription: d\n---\nbody";
assert.equal(m.fillSkillFrontmatter(full, "s", "fb"), full);
assert.equal(m.frontmatter('---\ndescription: "say \\"hi\\""\n---\n').fields.description, 'say "hi"');
assert.equal(m.frontmatter("---\ndescription: >\n  two\n  lines\n---\nb").fields.description, "two lines");

// Instructions heading.
const heading = m.instructionsHeading("Claude Code", "~/.claude/CLAUDE.md");
assert.equal(heading, "## Imported from Claude Code (~/.claude/CLAUDE.md)");
const appended = m.appendInstructions("# Mine\n", heading, "\nBe brief.\n");
assert.equal(appended, "# Mine\n\n## Imported from Claude Code (~/.claude/CLAUDE.md)\n\nBe brief.\n");
assert.ok(m.hasHeading(appended, heading));
assert.ok(!m.hasHeading("# Mine\n", heading));

// Cursor rules.
assert.deepEqual(m.cursorRuleToOmp("---\nalwaysApply: true\n---\nAlways."), { text: "---\nalwaysApply: true\n---\n\nAlways.\n" });
assert.deepEqual(m.cursorRuleToOmp("---\ndescription:\nglobs: *.ts,*.tsx\nalwaysApply: false\n---\nTS."), {
  text: '---\ndescription: "Applies to files matching *.ts, *.tsx"\nglobs: ["*.ts", "*.tsx"]\n---\n\nTS.\n',
});
assert.ok("reason" in m.cursorRuleToOmp("---\ndescription:\nglobs:\nalwaysApply: false\n---\nManual."));

// Whole scan on a fake home.
const H = "/h";
const dir = (name: string, path: string, isDir = true) => ({ name, path, dir: isDir });
const items = m.scan({
  home: H,
  agent: `${H}/.omp/agent`,
  cwd: `${H}/p`,
  files: {
    [`${H}/.claude.json`]: JSON.stringify({ mcpServers: { gh: { command: "gh-mcp", env: { GH_TOKEN: "ghp_secret" } }, have: { command: "x" }, bad: { type: "ws" } } }),
    [`${H}/p/.cursor/mcp.json`]: JSON.stringify({ mcpServers: { gh: { url: "https://h.dev" }, web: { url: "https://w.dev", headers: { K: "${env:K}" } } } }),
    [`${H}/.claude/skills/a/SKILL.md`]: "No frontmatter.",
    [`${H}/.claude/commands/fix.md`]: "Fix $ARGUMENTS",
    [`${H}/.claude/CLAUDE.md`]: "Rules.",
    [`${H}/.gemini/config/plugins/pl/rules/r.md`]: "---\ntrigger: model_decision\n---\nSometimes.",
    [`${H}/.gemini/GEMINI.md`]: "Gemini rules.",
    [`${H}/p/.cursor/rules/ts.mdc`]: "---\nglobs: *.ts\n---\nTS",
  },
  unreadable: {},
  dirs: {
    [`${H}/.claude/skills`]: [dir("a", `${H}/.claude/skills/a`)],
    [`${H}/.claude/commands`]: [dir("fix.md", `${H}/.claude/commands/fix.md`, false)],
    [`${H}/.claude/agents`]: [dir("helper.md", `${H}/.claude/agents/helper.md`, false)],
    [`${H}/.gemini/config/plugins`]: [dir("pl", `${H}/.gemini/config/plugins/pl`)],
    [`${H}/.gemini/config/plugins/pl/rules`]: [dir("r.md", `${H}/.gemini/config/plugins/pl/rules/r.md`, false)],
    [`${H}/p/.cursor/rules`]: [dir("ts.mdc", `${H}/p/.cursor/rules/ts.mdc`, false)],
  },
  loadedSkills: [],
  ompMcp: ["have"],
  agentsMd: "## Imported from Antigravity (~/.gemini/GEMINI.md)\n",
});
const by = (kind: string, name: string) => items.find((i) => i.kind === kind && i.name === name);
assert.equal(by("mcp", "gh")?.state, "new");
assert.equal(items.filter((i) => i.name === "gh")[1].state, "blocked");
assert.equal(by("mcp", "have")?.state, "exists");
assert.equal(by("mcp", "bad")?.state, "blocked");
assert.deepEqual(by("mcp", "web")?.server, { headers: { K: "${K}" }, url: "https://w.dev" });
assert.equal(by("skill", "a")?.where, "~/.omp/agent/skills/a");
assert.equal(by("command", "/fix")?.to, `${H}/.omp/agent/skills/fix/SKILL.md`);
assert.equal(by("instructions", "CLAUDE.md")?.state, "new");
assert.equal(by("instructions", "GEMINI.md")?.state, "exists");
assert.equal(by("instructions", "r.md")?.state, "blocked");
assert.equal(by("subagent", "helper")?.state, "blocked");
assert.equal(by("rule", "ts")?.to, `${H}/p/.omp/rules/ts.md`);
for (const i of items) assert.ok(!`${i.detail}${i.reason ?? ""}${i.where}`.includes("secret"), `detail of ${i.name} leaks a value`);
assert.deepEqual([...new Set(items.map((i) => i.source))], ["Claude Code", "Cursor", "Antigravity"]);

console.log(`check-import: ${items.length} scanned items, all asserts passed`);
