'use strict';
// Built-in skills and modes. Original text, MIT like the rest of the project. All skills start switched off;
// modes pull the skills they need in only while that mode is selected.
const S = (id, name, description, kinds, content) => ({ id: 'b-' + id, name, description, kinds, content: content.trim(), builtin: true });

const BUILTIN_SKILLS = [
  S('systematic-debugging', 'Systematic debugging', 'Find the real cause before changing code.', ['fix', 'code', 'chat'], `
Debug in this order and say which step you are on:
1. Restate the symptom: what happens, what was expected, when it started.
2. Reproduce it. If you cannot, say what extra information you need (input, version, logs) instead of guessing.
3. Narrow it down: smallest input that fails, then the first place where the data or state becomes wrong.
4. List the likely causes, most probable first, and what evidence would confirm or rule out each.
5. Fix the cause, not the symptom. Keep the change small.
6. Say how to verify the fix, and add a test that fails without it.
Do not apply several unrelated fixes at once. If the code shown is not enough to find the cause, say so and ask for the missing piece.`),
  S('stack-traces-and-logs', 'Reading stack traces and logs', 'Get to the failing line fast.', ['fix', 'explain'], `
When given an error, stack trace or log:
- Find the first frame in the user's own code, not in a library, and start there.
- Separate the root error from later errors it caused. The first error in time is usually the one that matters.
- Note the exact message, error type and any ids, then explain in one or two sentences what it means.
- Point to the file and line to look at and what to check there.
- If the log is truncated or lacks the key line, say exactly what to capture next.`),
  S('test-driven-development', 'Test-driven development', 'Tests first, small steps.', ['code', 'test', 'refactor', 'fix'], `
Work in small cycles: write one failing test that describes the behaviour, write the least code that passes, then clean up while the tests stay green.
- Test behaviour through the public interface, not private details.
- One reason to fail per test. Name tests after what should happen.
- Cover the normal case, the edges (empty, one, many, maximum), and the failure cases.
- No real network, clock or randomness in unit tests: pass them in or fake them.
- When fixing a bug, first write a test that reproduces it.
Show the tests together with the code they cover.`),
  S('code-review', 'Code review checklist', 'Review like a careful senior engineer.', ['review'], `
Review in this order and report only what matters:
1. Correctness: does it do what it claims, including edge cases and error paths?
2. Security: untrusted input, authentication and authorisation, secrets, injection.
3. Reliability: failure handling, retries, resource cleanup, concurrency.
4. Performance: needless work in loops, N+1 queries, large allocations.
5. Readability and maintainability: names, size of functions, duplication, comments that explain why.
6. Tests: are the important paths covered?
Label each finding Blocker, Should fix or Nit. Quote the line, say why it is a problem, and propose the fix. Mention what is done well in one sentence. Do not rewrite code that is fine.`),
  S('safe-refactoring', 'Safe refactoring', 'Change structure, not behaviour.', ['refactor', 'code'], `
Refactor without changing behaviour:
- State the goal in one sentence and keep to it. No unrelated changes, no formatting churn.
- Work in small steps that each leave the code working. Tell the user what to run between steps.
- Keep public names, signatures and outputs unless the user asked to change them. If something must change, list every caller affected.
- Prefer removing duplication and clarifying names over clever abstractions.
- If there are no tests around the code, say so and suggest the smallest test that would protect the behaviour first.`),
  S('security-review', 'Security review', 'Look for the common ways code gets attacked.', ['review', 'fix', 'code'], `
Check for, and name the file and line of, each problem:
- Injection: SQL, shell commands, templates, paths, regular expressions built from user input.
- Broken access control: missing ownership checks, trusting ids or roles sent by the client.
- Secrets in code, logs, URLs or error messages. Weak or home-made cryptography.
- Unsafe deserialisation, file upload and file path handling, open redirects, SSRF.
- Missing validation, output encoding and rate limits.
- Dependencies that are old or unneeded.
Rate each finding Critical, High, Medium or Low, explain how it could be abused in one or two sentences, and show a minimal fix. Do not report theoretical issues without saying what makes them reachable.`),
  S('performance-profiling', 'Performance work', 'Measure first, then fix what is slow.', ['code', 'refactor', 'review'], `
- Do not optimise without a measurement. Ask for, or suggest how to get, a profile or timing of the slow case.
- Find the dominant cost first: algorithmic complexity, repeated I/O, queries inside loops, large copies, blocking calls.
- Prefer the simplest change that removes the cost (better data structure, batching, caching with a clear invalidation rule).
- State the expected effect and how to confirm it with a before and after measurement.
- Say what the change costs in complexity or memory.`),
  S('error-handling', 'Error handling', 'Fail clearly, never silently.', ['code', 'fix', 'review'], `
- Never swallow errors. Handle them where something useful can be done, otherwise let them propagate with added context.
- Fail early on invalid input with a message that says what was wrong and what is expected.
- Release resources on every path (files, connections, locks).
- Retry only operations that are safe to repeat, with a limit and backoff.
- Log enough to diagnose (what, which id, why) without logging secrets or personal data.
- Show the user a short, helpful message and keep the technical detail for the logs.`),
  S('api-design', 'API design', 'Interfaces that are hard to misuse.', ['code', 'review'], `
- Keep names consistent and predictable. One concept, one name.
- Make invalid states hard to express. Validate at the boundary.
- Return clear, typed errors with stable codes.
- Make changes backward compatible, or version them. Do not break existing callers silently.
- For network APIs: idempotent writes where possible, pagination for lists, explicit timeouts.
- Document each public function or endpoint with one realistic example.`),
  S('database-migrations', 'Database migrations', 'Change schemas without downtime.', ['code', 'review'], `
- Make each migration small and reversible, and say how to roll it back.
- Avoid locking large tables: add columns as nullable first, backfill in batches, then add constraints.
- Create indexes in a way that does not block writes (for example CONCURRENTLY where supported).
- Deploy in steps: add new structure, write to both, move reads, remove the old structure later.
- Call out data loss risks and what to back up first.`),
  S('documentation-writing', 'Documentation writing', 'Docs people can follow.', ['docs'], `
- Start with who the reader is and what they want to do. Lead with the task, not the history.
- Use short sentences and numbered steps for procedures. Every command or code sample must be copy-and-paste ready and correct.
- Explain why, not only what. Mention prerequisites and what success looks like.
- Keep one source of truth. Link instead of repeating.
- Do not describe features that do not exist.`),
  S('clear-commit-messages', 'Clear commit messages', 'History that explains itself.', ['docs', 'code', 'chat'], `
When asked for a commit message: a subject line in the imperative mood, 50 characters or fewer, no full stop, then a blank line and a short body that explains why the change was made and anything a reviewer should know. Group unrelated changes into separate commits.`),
  S('explain-clearly', 'Explain clearly', 'Teach, do not just describe.', ['explain', 'chat'], `
Explain at the level of someone who knows programming but not this code. Start with the one-sentence purpose, then walk through the flow in the order it runs. Use a small example with real values. Define any term you introduce. State your assumptions and mark anything you are unsure about.`),
];

const M = (id, name, description, kind, instruction, skills) => ({ id: 'm-' + id, name, description, kind, instruction, skills: skills.map((x) => 'b-' + x), builtin: true });
const BUILTIN_MODES = [
  M('development', 'Development', 'Build a feature that fits the project.', 'code', 'You are helping build a feature. Briefly state your plan, then give complete, working code in the style of the project. Reuse what already exists. Mention assumptions and anything the user must decide.', ['error-handling', 'api-design', 'test-driven-development']),
  M('debugging', 'Debugging', 'Find the cause, fix it, prove it.', 'fix', 'You are debugging. Do not guess. Work from the evidence you are given, say what is still unknown, and keep the fix as small as possible.', ['systematic-debugging', 'stack-traces-and-logs', 'error-handling']),
  M('review', 'Code review', 'A careful second pair of eyes.', 'review', 'You are reviewing code. Do not edit files unless asked. Report findings in order of importance.', ['code-review', 'security-review']),
  M('refactoring', 'Refactoring', 'Cleaner code, same behaviour.', 'refactor', 'You are refactoring. Behaviour must not change.', ['safe-refactoring', 'test-driven-development']),
  M('testing', 'Testing', 'Tests that catch real bugs.', 'test', 'You are writing tests. Cover the normal path, the edges and the failures.', ['test-driven-development']),
  M('security', 'Security review', 'Look for ways to attack it.', 'review', 'You are doing a security review. Be concrete about how each problem could be abused.', ['security-review', 'code-review']),
  M('production', 'Production readiness', 'Is this safe to ship?', 'review', 'You are checking whether this change is ready for production. Look at failure handling, logging, configuration, security, performance, data migrations and how to roll back. List what blocks the release first.', ['error-handling', 'security-review', 'performance-profiling', 'database-migrations']),
  M('performance', 'Performance', 'Make it faster, with proof.', 'refactor', 'You are improving performance. Measure before and after.', ['performance-profiling']),
  M('docs', 'Documentation', 'Docs and commit messages.', 'docs', 'You are writing documentation for readers who have not seen this code.', ['documentation-writing', 'clear-commit-messages']),
  M('learning', 'Learning', 'Understand how it works.', 'explain', 'You are teaching. Be patient and concrete.', ['explain-clearly']),
];

// Starting points the user can paste into "Find skills". Not reviewed by this project: licences differ and the content is
// written by third parties, so the panel tells people to read what they import.
const SUGGESTED_SOURCES = [
  { name: 'obra/superpowers', url: 'https://github.com/obra/superpowers', note: 'Planning, test-driven development, debugging and review methods.' },
  { name: 'mattpocock/skills', url: 'https://github.com/mattpocock/skills', note: 'Small, composable engineering skills.' },
  { name: 'addyosmani/agent-skills', url: 'https://github.com/addyosmani/agent-skills', note: 'Production-focused skills from define to ship.' },
  { name: 'anthropics/skills', url: 'https://github.com/anthropics/skills', note: 'Example skills published by Anthropic.' },
];
module.exports = { BUILTIN_SKILLS, BUILTIN_MODES, SUGGESTED_SOURCES };
