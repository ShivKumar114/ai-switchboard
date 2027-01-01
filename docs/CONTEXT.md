# How context works

This page explains what AI Switchboard sends with your question, how it decides, and what happens when something does not fit.

## What is sent

For each task the panel builds one request from:

- **Your question.**
- **Attached context:** the selection, the current file, open files you tick, files you `@mention`, and files picked by the project index. Each file is limited to 200 KB. Folders such as `.git` and `node_modules` and files such as `.env*` are never attached.
- **The last three completed turns** of the conversation, so follow-ups make sense. There is no session on the server. Every request carries its own history.
- **A short system prompt** that tells the model how to answer and how to write edits.

The attached context has a budget of 60,000 characters (a setting). The project index uses it to choose the files that look most relevant to your question.

## Fitting to the model

Models have different windows. Before each attempt the request is fitted to **that account's model**:

1. The window comes from the account's *Context (tokens)* field, or the provider default (for Ollama, the value you set or detect).
2. Usable input is about 90% of the window minus room for the answer.
3. If the request is too big, content is dropped in this order: oldest chat turns, then open files (largest first), then long files are shortened in the middle (head and tail kept), then all history, then the selection, and your question last.
4. The answer tells you what was trimmed, for example "left out 4 older messages, shortened 2 files".

Estimates use about 3.5 characters per token. They are close, not exact.

If a provider still replies that the prompt is too long, the same account is tried again up to twice with a smaller window. If it still fails, the next provider is used.

Web accounts and Codex are not fitted, because the extension cannot know their window. They receive the whole text in one message in a fresh chat.

## Switching providers (failover)

When an account hits a limit or fails, the task moves to the next account or provider. The request is **rebuilt from the original task for the new account**: fitted to its window and filtered again. Nothing carries over from the failed attempt except the original question, context and history.

## Ollama

Ollama silently cuts prompts longer than its `num_ctx`. AI Switchboard sends `num_ctx` with every request, fits the context itself, and shows a warning if the prompt filled the window.

## What leaves the computer

Only the fitted, filtered request goes to the provider you chose. See the Privacy tab for the filter and the audit log, and [SECURITY.md](../SECURITY.md) for limits.
