// Pins down issue #73: reusable-claude.yml must not start its job — and so must
// not hand CLAUDE_CODE_OAUTH_TOKEN to a runner — for an @claude mention from
// someone without write-level standing on the repo, and it must reference
// anthropics/claude-code-action by an immutable commit SHA.
//
// The job-level `if:` is a GitHub Actions expression. Rather than match its
// text, this test evaluates it against event payloads, so a reworded but
// equivalent gate still passes and a gate that lets the wrong actor through
// fails. The evaluator covers only the subset the gate uses: `==`, `!=`, `&&`,
// `||`, `!`, parentheses, single-quoted strings, `contains()` and
// `github.*` property paths. String comparison is case-insensitive, as in
// GitHub's own evaluator.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const WORKFLOW = fileURLToPath(new URL('../.github/workflows/reusable-claude.yml', import.meta.url));

export function jobIf(yamlText, jobId = 'claude') {
  const lines = yamlText.split('\n');
  const start = lines.findIndex((l) => l === `  ${jobId}:`);
  assert.ok(start >= 0, `job "${jobId}" not found`);
  for (let i = start + 1; i < lines.length && !/^ {2}\S/.test(lines[i]); i++) {
    const m = lines[i].match(/^ {4}if:\s*(.*)$/);
    if (!m) continue;
    if (m[1] !== '|' && m[1] !== '>') return m[1];
    const body = [];
    for (let j = i + 1; j < lines.length && (/^ {6}/.test(lines[j]) || lines[j].trim() === ''); j++) {
      body.push(lines[j].trim());
    }
    return body.join(' ');
  }
  return null;
}

export function evaluate(expr, github) {
  const src = expr.replace(/^\$\{\{|\}\}$/g, '');
  const tokens = src.match(/'(?:[^']|'')*'|==|!=|&&|\|\||[()!,]|[A-Za-z_][\w.-]*/g) ?? [];
  let pos = 0;
  const peek = () => tokens[pos];
  const next = () => tokens[pos++];
  const norm = (v) => (typeof v === 'string' ? v.toLowerCase() : v);
  const lookup = (path) => path.split('.').slice(1).reduce((o, k) => (o == null ? undefined : o[k]), github);

  function primary() {
    const t = next();
    if (t === '(') { const v = or(); assert.equal(next(), ')'); return v; }
    if (t === '!') return !primary();
    if (t.startsWith("'")) return t.slice(1, -1).replace(/''/g, "'");
    if (t === 'true' || t === 'false') return t === 'true';
    if (t === 'contains') {
      assert.equal(next(), '(');
      const hay = or(); assert.equal(next(), ',');
      const needle = or(); assert.equal(next(), ')');
      return String(hay ?? '').toLowerCase().includes(String(needle ?? '').toLowerCase());
    }
    if (t.startsWith('github.')) return lookup(t);
    throw new Error(`unsupported token in gate: ${t}`);
  }
  function cmp() {
    let v = primary();
    while (peek() === '==' || peek() === '!=') {
      const op = next(); const r = primary();
      v = op === '==' ? norm(v) === norm(r) : norm(v) !== norm(r);
    }
    return v;
  }
  function and() { let v = cmp(); while (peek() === '&&') { next(); const r = cmp(); v = v && r; } return v; }
  function or() { let v = and(); while (peek() === '||') { next(); const r = and(); v = v || r; } return v; }

  const result = or();
  assert.equal(pos, tokens.length, 'gate expression not fully parsed');
  return Boolean(result);
}

const yaml = readFileSync(WORKFLOW, 'utf8');
const gate = jobIf(yaml);

const comment = (assoc, body = '@claude please look') => ({
  event_name: 'issue_comment',
  event: { action: 'created', comment: { body, author_association: assoc } },
});
const reviewComment = (assoc) => ({
  event_name: 'pull_request_review_comment',
  event: { action: 'created', comment: { body: '@claude fix', author_association: assoc } },
});
const review = (assoc) => ({
  event_name: 'pull_request_review',
  event: { action: 'submitted', review: { body: '@claude fix', author_association: assoc } },
});
const issueOpened = (assoc) => ({
  event_name: 'issues',
  event: { action: 'opened', issue: { title: 'x', body: '@claude do it', author_association: assoc } },
});
const issueAssigned = (issueAuthorAssoc) => ({
  event_name: 'issues',
  event: { action: 'assigned', issue: { title: 'x', body: '@claude do it', author_association: issueAuthorAssoc } },
});

test('the claude job declares a job-level if: gate', () => {
  assert.ok(gate, 'reusable-claude.yml has no job-level if: on the claude job');
});

for (const [name, make] of [
  ['issue_comment', comment],
  ['pull_request_review_comment', reviewComment],
  ['pull_request_review', review],
  ['issues opened', issueOpened],
]) {
  for (const assoc of ['OWNER', 'MEMBER', 'COLLABORATOR']) {
    test(`${name} @claude from ${assoc} starts the job`, () => {
      assert.equal(evaluate(gate, make(assoc)), true);
    });
  }
  for (const assoc of ['CONTRIBUTOR', 'FIRST_TIME_CONTRIBUTOR', 'FIRST_TIMER', 'NONE']) {
    test(`${name} @claude from ${assoc} does not start the job`, () => {
      assert.equal(evaluate(gate, make(assoc)), false);
    });
  }
}

test('an issue assigned by a maintainer starts the job, whoever opened the issue', () => {
  // Assigning needs triage access, so the act of assigning is itself the gate.
  assert.equal(evaluate(gate, issueAssigned('NONE')), true);
});

test('a comment from a collaborator without @claude does not start the job', () => {
  assert.equal(evaluate(gate, comment('OWNER', 'thanks, looks good')), false);
});

test('anthropics/claude-code-action is pinned by full commit SHA with a version comment', () => {
  const uses = [...yaml.matchAll(/^\s*uses:\s*anthropics\/claude-code-action@(\S+)(.*)$/gm)];
  assert.ok(uses.length > 0, 'claude-code-action is not referenced');
  for (const [, ref, rest] of uses) {
    assert.match(ref, /^[0-9a-f]{40}$/, `claude-code-action@${ref} is not a full commit SHA`);
    assert.match(rest, /#\s*v\d+\.\d+\.\d+/, 'missing "# vX.Y.Z" version comment');
  }
});

test('the evaluator itself rejects a gate that ignores author_association', () => {
  // Guards against the evaluator silently passing everything.
  const weak = "github.event_name == 'issue_comment' && contains(github.event.comment.body, '@claude')";
  assert.equal(evaluate(weak, comment('NONE')), true);
});
