# Git

A layered config: `config` holds the defaults and, by where a repository
lives, includes the file with its identity.

| File | Holds |
|---|---|
| `config` | The defaults and the `includeIf "gitdir:<directory>/"` rules |
| `config.personal`, `config.work` | One `[user]` each |
| `ignore` | The global ignore file |

- **A new identity** is one more `includeIf` entry and its file. Outside the
  listed directories no identity is set.
- **Agent VMs** take their identity rules and Git settings from `config`, and
  refuse any other kind of `includeIf` condition
  ([Gondolin](../gondolin/README.md#boundaries-and-persistence)).
- **`git pull` prunes and only fast-forwards;** it never makes a merge commit.
- **GitHub over SSH:** `./_scripts/sshsetup.ts` creates or reuses the key, adds
  its own block to `~/.ssh/config` without replacing existing hosts, and loads
  the key into the agent. Give it a key path to use an existing key.

Deploy with `just stowall`. To check, run `git config --list --show-origin` in
a personal and in a work repository.
