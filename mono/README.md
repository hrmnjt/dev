# mono

## What it is

[mono](https://github.com/hrmnjt/mono) running on this Mac from login, and the
Cloudflare Tunnel that publishes it behind Cloudflare Access. This package is
two LaunchAgents and `monoctl`; mono's own installer owns the `mono` command.

| File | What it is |
| --- | --- |
| `~/Library/LaunchAgents/com.hrmnjt.mono.plist` | `serve`: `mono serve` on `127.0.0.1:8321` |
| `~/Library/LaunchAgents/com.hrmnjt.mono-tunnel.plist` | `tunnel`: `cloudflared`, started by `monoctl run tunnel` |
| `~/.local/bin/monoctl.ts` | The `monoctl` command, and the check before the tunnel opens |
| `~/.local/bin/mono`, `~/.local/share/mono/app` | The `mono` launcher and the installed mono; the installer writes both |
| `MONO_HOME` in [`zsh/.zshenv`](../zsh/.zshenv) | The data home, for the command and for the LaunchAgent |

**Two monos.** The one that runs here is an installed copy of mono's `main`,
with exactly the dependencies of its lock file. The checkout in
`~/code/github.com/hrmnjt/mono` is for working on mono: `uv run mono dev` there
serves invented data on its own port and never opens the data home.

## Use

```bash
monoctl start [serve|tunnel]    # on now, and at every login
monoctl stop [serve|tunnel]     # off, and off at login until started again
monoctl restart [serve|tunnel]
monoctl status                  # launchd, health, installed revision, sign-in
monoctl logs [serve|tunnel]     # follow mono.log and mono-tunnel.log
monoctl upgrade                 # install mono, or upgrade it, then restart serve
```

Without a name a command applies to both, `serve` first. `monoctl stop tunnel`
takes mono off the internet and leaves it on `http://127.0.0.1:8321/`.
mono has its own `mono update`, which upgrades the same copy and restarts
nothing: on this Mac, `monoctl upgrade` is the one to use.

**The first time,** after `brew bundle install`, `just stowall` and `loadshell`:

1. `monoctl upgrade` installs mono.
2. `mono init` creates the data home. In its `config.toml`, set `host` under
   `[tunnel]` to the public name, such as `mono.example.com`.
3. Do the Cloudflare side as
   [mono's README](https://github.com/hrmnjt/mono#reaching-mono-from-another-device)
   describes: the Access application, a tunnel named `mono`, the `access` block
   in `~/.cloudflared/config.yml`, the DNS route.
4. `monoctl start`, then `monoctl status`.

**After a pull request merges in mono:** `monoctl upgrade`.

**What `status` says,** and what to do when a line reads otherwise:

| Line | Otherwise |
| --- | --- |
| `mono answers on http://127.0.0.1:8321/` | `monoctl logs serve`: the last lines say why mono stopped |
| `installed revision`, then a commit | `unknown` until `monoctl upgrade` has run |
| `cloudflared is connected to Cloudflare` | `monoctl logs tunnel`: offline, or the tunnel was refused |
| `sign-in check: config.yml makes cloudflared check it` | Put the `access` block back, then `monoctl start tunnel` |
| `public name: answers with the Cloudflare sign-in` | `monoctl stop tunnel`, then fix the Access application |

The logs are in `~/Library/Logs` and never rotate. To empty one, `monoctl stop`,
truncate the file, `monoctl start`.

## Boundaries

- **Nothing starts by being deployed.** Both LaunchAgents say `Disabled`.
  `monoctl start` enables one, and from then on launchd starts it at every
  login; macOS lists them under Login Items & Extensions. `monoctl stop`
  disables it again, so it stays off.
- **The tunnel opens only behind the sign-in.** mono checks that a tunnelled
  request carries a sign-in token, not that the token is genuine: `cloudflared`
  verifies it, and only for an ingress rule with an `access` block. So before
  every start, `monoctl` reads `~/.cloudflared/config.yml` and leaves the
  tunnel closed unless each rule that publishes a service has `access` with
  `required: true`, a `teamName` and an `audTag`. It reads block-style YAML,
  as mono's README gives it; what it cannot follow counts as unchecked.
- **Only merged code meets the data.** `monoctl upgrade` clones mono's `main`
  afresh and runs the installer from that clone, so nothing being worked on in
  the checkout, by you or by an agent, runs against the data home.
- **Not reachable while the Mac sleeps.** Nothing here keeps it awake. The
  tunnel connects again by itself once the Mac is awake.
- **Keep the data home and the calendar folder out of Documents, Desktop,
  Downloads and iCloud.** macOS guards those, and a job started by launchd may
  be refused without the question ever being asked.
- **Not reachable from an agent VM:** VMs cannot open Mac services and do not
  see the data home. An agent has to ask you for `monoctl status`.
- **`~/.cloudflared` stays out of this repository.** It holds the tunnel's
  secret and names the public host. `monoctl` reads the host name there to ask
  whether the sign-in answers, and never prints it.

## Change it

```bash
brew bundle install      # cloudflared, uv and node
just stowall
loadshell
```

`MONO_HOME` is one line in `zsh/.zshenv`: after changing it, `loadshell` and
`monoctl restart serve`. The port, `8321`, is mono's default, and `monoctl`,
the `service` line in `config.yml` and mono have to agree on it. An edit to a
LaunchAgent takes effect after `monoctl stop` and `monoctl start`.
