# Contributing to Ctrl-

Thanks for helping. Ctrl- is a small project; bug reports, ideas and pull requests are all
welcome. For anything big, open an issue first so we can agree on the direction before you
spend time on it.

## Running it

You need Node.js 22 or newer.

```sh
npm install
npm run dev     # http://localhost:6872, restarts on changes
npm test        # server tests, plus the ES5 / Safari 9 check of the client
```

Without SmartThings credentials the app works with the fictional **Demo home**
(`fixtures/demo/`), which is enough for most changes. Configuration is read from `.env`
(see [.env.example](.env.example)). To work against a real home, follow the SmartThings
section of the [README](README.md).

`npm test` must pass before you open a pull request. Add a test for new behaviour and for
bug fixes where it is practical. If you use new icon names, run `npm run icons` and commit
the rebuilt `public/icons.svg`.

## The client is ES5

The point of Ctrl- is that it runs on old wall-mounted iPads, down to the iPad 2 on iOS
9.3.5 (Safari 9). Everything under `public/` must therefore be **ES5**: `var` and
functions, no arrow functions, `let`/`const`, template literals, classes, `async`/`await`,
modules, or newer built-ins and CSS features that Safari 9 lacks (check before using
`fetch`, `Promise`, flexbox gap, CSS grid, custom properties and the like). `npm test`
parses the client with an ES5 grammar and fails on newer syntax, but it cannot catch missing
APIs, so be careful with those. The server is modern Node and has no such limit.

Follow the style of the surrounding code, and keep changes focused.

## Licence of contributions

Ctrl- is licensed under the [GNU AGPL-3.0-or-later](LICENSE). Your contribution is licensed
the same way: inbound = outbound. There is no contributor licence agreement (CLA) and you
keep your copyright.

## Sign off your commits (DCO)

Instead of a CLA we use the [Developer Certificate of Origin](https://developercertificate.org/):
by signing off a commit you state that you wrote the change or have the right to submit it
under the project's licence. Every commit in a pull request needs a `Signed-off-by` line
with your real name and email, which git adds for you:

```sh
git commit -s -m "Fix the thing"
```

Forgot? Add it to the last commit with `git commit --amend -s --no-edit`, or to several
with `git rebase --signoff main`, and force-push your branch. The pull request template
has a checkbox for this. There is no automated check yet, so maintainers look at it by eye.

## Pull requests

- Branch from `main`, one topic per pull request.
- Explain what changed and why; link the issue if there is one.
- Commit messages: a short imperative summary line, then details if needed.
- Mention anything you could only test in the Demo home or not on an old iPad.

## Reporting bugs and asking for features

Use the issue templates. For bugs, say which device and browser (old iPads matter here),
what you did and what happened. Never paste tokens, `.env` contents or `data/db.json`.
