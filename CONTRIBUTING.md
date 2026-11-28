<div align="center">

# Contributing

Thanks for helping build Bgr8. This guide is the same across the Bgr8Dev repos, with a short note at the top of each copy for repo-specific checks.

</div>

> [!IMPORTANT]
> The default branch is **`master`**. Do not create or retarget work onto `main`.

## This repository

**B8-Calcom-Server** is the Express proxy that holds Cal.com tokens server-side for the legacy website.

- This repo has **no `develop` branch**. Open pull requests against `master`.
- There is no meaningful `npm test` yet. For an end-to-end loop, run the copy inside Bgr8Legacy (`npm run calcom:server` or `npm run dev:stack`) and follow that repo's checks.
- Never commit Firebase private keys or Cal.com API tokens.

## Table of contents

- [This repository](#this-repository)
- [Branch model](#branch-model)
- [How to propose a change](#how-to-propose-a-change)
- [Commit messages](#commit-messages)
- [Checks](#checks)
- [Secrets and personal data](#secrets-and-personal-data)
- [Pull requests](#pull-requests)
- [Code of conduct](#code-of-conduct)

## Branch model

```mermaid
flowchart LR
  feat["feature / fix branch"] --> develop
  develop -->|"staging deploy"| staging["staging hosts"]
  develop --> prMaster["PR into master"]
  prMaster --> master
  master -->|"production deploy"| prod["production hosts"]
  master -->|"keep develop current"| develop
```

| Branch | Role |
| ------ | ---- |
| `master` | Default branch. Production. Protected — changes go in through a pull request. |
| `develop` | Staging line, where the repo has one. Keep it up to date by merging `master` back after production moves. |
| feature branches | Short-lived. Branch from `develop` for staging-first work, or from `master` for docs and hotfixes. Never name a branch `main`. |

Bgr8Legacy and B8-Calcom-Server do not have a `develop` branch. Open pull requests against `master` there.

## How to propose a change

1. Create a branch with a clear name, for example `fix/health-probe` or `docs/readme-refresh`.
2. Make the change, add tests when behaviour changes, and update the README or other docs if scripts, URLs, or setup steps moved.
3. Run the checks listed in this repository's README.
4. Open a pull request against the correct base branch.
5. Keep the PR focused. Unrelated formatting or refactors belong in their own PR.

```bash
git fetch origin
git checkout -b fix/short-description origin/develop   # or origin/master
# …work…
git push -u origin HEAD
```

## Commit messages

Use [Conventional Commits](https://www.conventionalcommits.org/):

```text
feat(auth): accept Apple sign-in on iOS
fix(worker): fail closed when Access AUD is missing
docs: refresh the environments table
```

Useful prefixes: `feat`, `fix`, `docs`, `refactor`, `test`, `chore`, `ci`, `perf`, `revert`.

## Checks

Run the commands in the README before you open the PR. Most TypeScript Worker repos expose a single entry point:

```bash
pnpm github-actions:check
```

That is the same set CI runs. If a check is not in this repo (for example Flutter or Terraform), use the README's "Scripts" table instead.

## Secrets and personal data

> [!CAUTION]
> Never commit secrets, tokens, passwords, private keys, or personal data — including in screenshots, fixtures, or chat pastes that later land in a PR.

- Copy `.env.example` / `.dev.vars.example` (or the Terraform tfvars example) and keep real values in gitignored files or a secret store.
- Document **names and locations** of secrets, never values.
- Do not put generated passwords, Access group emails, or API tokens in issues, PR bodies, or docs.

## Pull requests

- Fill in the PR template.
- Say how a reviewer can verify the change.
- CI should be green on the PR before merge.
- Do not merge your own docs PR unless a maintainer has asked you to.

A local `deploy-all` helper may exist in a sibling `Bgr8` folder on a maintainer's machine. It is not part of these repositories and is not required for a PR.

## Code of conduct

Be respectful, assume good intent, and keep discussion about the work. Harassment, personal attacks, or publishing someone else's private information are not acceptable.

By contributing, you agree that your work is licensed under the same terms as this repository (see `LICENSE` where one exists; otherwise the project remains private and unpublished).
