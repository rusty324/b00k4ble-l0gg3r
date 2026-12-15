# Working conventions

## To-do items

Anything deferred for later goes to a **GitHub issue** on this repository,
not to a session task list. Sessions run in ephemeral containers, so an
in-session list does not survive to the next one.

Write the issue so it can be picked up cold: what to build, and any facts
already established while investigating — with the file and line references
that back them — so the next session does not re-derive them.

## Merging

Once a pull request's CI has passed on GitHub — every Chromium and WebKit
test job (Chromium runs as two parts, `1/2` and `2/2`; WebKit as three), on the PR's
current head commit — merge it without asking.
If either job fails, fix it and wait for a clean run first.

## Tests

Playwright suites live in `tests/suites/*.test.js`; `tests/run.js` starts its
own static server and runs them all. CI (`.github/workflows/tests.yml`) runs
them on every push in **Chromium and WebKit**, Chromium split across two runners and WebKit across three.
WebKit is Safari's engine, so every iPhone browser, and has caught bugs
Chromium does not show.

```
cd tests && npm ci          # once
node tests/run.js           # all suites, Chromium (from the repo root)
node tests/run.js dup sync  # only suites whose file name contains a word
BROWSER=webkit node tests/run.js
JOBS=1 node tests/run.js    # one suite at a time (default: two per CPU, up to 8)
SHARD=1/2 node tests/run.js # one part of the suites, as a CI job runs them
```

In a Claude Code container, Chromium is pre-installed at
`/opt/pw-browsers/chromium` and `tests/lib.js` uses it automatically; WebKit
is not, so WebKit results come from CI. Run the suites before every push,
and add or update a suite with each change — they are the only regression net
this app has. A new suite uses `launch`, `BASE` and `reporter` from
`tests/lib.js`, prints the `N/M checks passed` line, and exits non-zero on any
failure.

The app registers a service worker (`sw.js`). Test contexts run without it
(`launch()` in `tests/lib.js` blocks service workers by default): in WebKit a
page under a service worker bypasses Playwright's request routing, so a
suite's fake GitHub would be skipped and requests would reach the real API. A
check that is about the worker passes `{ serviceWorkers: 'allow' }` to
`newContext` and must not use sync.
