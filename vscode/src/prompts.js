'use strict';
const SYSTEM_BASE = `You are a careful senior engineer working inside a code editor. The user's files are given in <files>. Answer briefly and precisely.

When you change code, use ONLY these two formats so the editor can apply them:

1) Edit an existing file with SEARCH/REPLACE blocks. First line is the file path relative to the workspace root:
path/to/file.ext
<<<<<<< SEARCH
exact existing lines, copied character for character
=======
the new lines
>>>>>>> REPLACE

2) Create a new file or rewrite a whole file: a line with the path, then one fenced code block with the full content:
path/to/file.ext
\`\`\`lang
full file content
\`\`\`

Rules:
- SEARCH text must match the file exactly (including indentation) and be unique in that file. Keep blocks small.
- Never touch code unrelated to the request. Do not invent file paths; use paths shown in <files>.
- Put a short explanation before the blocks. No explanation after them.`;

const KIND_NOTE = {
  code: 'Task: write or extend code. Prefer the smallest change that fits the existing style.',
  fix: 'Task: fix a bug. State the root cause in one or two sentences, then give the fix.',
  refactor: 'Task: refactor without changing behaviour. Do not change public interfaces unless asked.',
  review: 'Task: review the code. List real problems by severity with file and line. Do NOT output edit blocks unless asked to fix.',
  explain: 'Task: explain. Do NOT output edit blocks.',
  test: 'Task: write tests in the project\'s existing test framework. Create new test files with the full-file format.',
  docs: 'Task: write or improve documentation/comments only. Do not change behaviour.',
  chat: 'Task: answer the question. Only output edit blocks if the user asks you to change files.',
};

function renderContext(ctx) {
  if (!ctx) return '';
  let out = '';
  if (ctx.files && ctx.files.length) {
    out += '<files>\n' + ctx.files.map((f) => '<file path="' + f.path + '"' + (f.truncated ? ' truncated="true"' : '') + '>\n' + f.content + '\n</file>').join('\n') + '\n</files>\n';
  }
  if (ctx.selection && ctx.selection.text) {
    out += '<selection path="' + ctx.selection.path + '" startLine="' + ctx.selection.startLine + '">\n' + ctx.selection.text + '\n</selection>\n';
  }
  return out;
}

function build({ prompt, kind, context, history, extraSystem }) {
  const system = SYSTEM_BASE + '\n\n' + (KIND_NOTE[kind] || KIND_NOTE.chat) + (extraSystem ? '\n\n' + extraSystem : '');
  const messages = [];
  for (const h of history || []) messages.push({ role: h.role, content: h.content });
  const ctxText = renderContext(context);
  messages.push({ role: 'user', content: (ctxText ? ctxText + '\n' : '') + prompt });
  return { system, messages };
}

// Chat websites take one text box: flatten system + messages into one prompt.
function flatten({ system, messages }) {
  const parts = [];
  if (system) parts.push('[Instructions]\n' + system);
  if (messages.length > 1) parts.push('[Earlier conversation]\n' + messages.slice(0, -1).map((m) => (m.role === 'assistant' ? 'Assistant: ' : 'User: ') + m.content).join('\n\n'));
  parts.push('[Request]\n' + messages[messages.length - 1].content);
  return parts.join('\n\n');
}
module.exports = { build, flatten, renderContext, SYSTEM_BASE };
