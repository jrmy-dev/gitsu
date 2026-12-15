# Security Policy

## Supported versions

Only the latest release receives security fixes. Gitsu updates itself (Settings › About), so please check that you run the latest version before reporting.

## Reporting a vulnerability

Do not open a public issue for a security problem.

- Preferred: open a private report from the repository's **Security** tab (**Report a vulnerability**).
- Or email **contact@byjrmy.dev** with "Gitsu security" in the subject.

Please include the Gitsu version, your OS, the steps to reproduce and the impact you expect. You will get an answer within a week. Once a fix is released, the report is credited in the release notes unless you prefer otherwise.

## Scope

Gitsu runs locally and talks only to the Git remotes, hosting providers and AI provider you configure. Reports about credential handling (keychain, Git credential helpers, SSH keys), the auto-updater and its signature check, the `gitsu://` deep links, the agent hooks and command execution are especially welcome.
