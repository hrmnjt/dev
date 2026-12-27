# cloudflared

`.cloudflared/config.yml` says what the Cloudflare Tunnel on this Mac
publishes: each host name, and the local address behind it. It holds no
credential, but it does name the hosts and the tunnel's id.

- **The two credential files never come here.** `cert.pem` and
  `<tunnel id>.json` stay in `~/.cloudflared`, and the root `.gitignore`
  refuses everything in this package's `.cloudflared/` except `config.yml`.
- **Each published name needs its own `access` block** under `originRequest`,
  with `required: true`, the `teamName` and the `audTag`. Without it,
  `cloudflared` passes requests on without verifying the sign-in.
- **mono runs the tunnel.** After `mono server restart` it runs from login
  with this file, which mono neither reads nor checks.

To move the existing file in and link it, from this repository's root:

```bash
mkdir -p cloudflared/.cloudflared
mv ~/.cloudflared/config.yml cloudflared/.cloudflared/config.yml
just stowall
```

`~/.cloudflared` stays a real folder, with `config.yml` as a link in it. Commit
the file like any other change.
