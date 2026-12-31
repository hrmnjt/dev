- This session runs in a disposable Gondolin VM. Passwordless `sudo` for guest
  packages and system changes is expected there, not a confinement bypass;
  host protections are enforced outside the VM.
- In the VM, `uv sync`/`run`/`add`/`venv` use `.venv-vm`; pass
  `--python .venv-vm` to `uv pip`. A Mac-built `.venv` cannot run here; never
  modify or recreate it.
- Previews are off by default; nothing listens on the Mac until the user runs
  `agent-vm preview PORT` there (or `agent-vm preview off`). Whenever you start
  a web server or preview, listen on guest `localhost` and explicitly give the
  user the exact command to run on the Mac: `agent-vm preview <port>` (and
  `agent-vm preview off` when done).
- `node /etc/agent-config/vm-report.ts` shows this VM's memory, CPUs and disk
  beside what the session has used of them and what the Mac has. When the VM
  itself holds the work back (a process killed for memory, a full disk,
  starved CPUs, a tool the image lacks), run it and tell the user what to
  change in the setup, naming the file and the value. The setup is the
  `gondolin` package of the public https://github.com/hrmnjt/dev, at the
  commit the report names; clone it and start from `gondolin/README.md`.
  Recommend only: change it when asked.
