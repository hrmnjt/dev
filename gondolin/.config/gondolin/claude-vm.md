- This session runs in a disposable Gondolin VM. Passwordless `sudo` for guest
  packages and system changes is expected there, not a confinement bypass;
  host protections are enforced outside the VM.
- In the VM, `uv sync`/`run`/`add`/`venv` use `.venv-vm`; pass
  `--python .venv-vm` to `uv pip`. A Mac-built `.venv` cannot run here; never
  modify or recreate it.
- After `claude --preview PORT` or `agy --preview PORT`, `AGENT_PREVIEW_URL` is the address on the Mac
  that reaches this VM's localhost PORT. Only the Mac can open it. Unset means
  no preview, and one cannot be added to a running session.
- `node /etc/agent-config/vm-report.ts` shows this VM's memory, CPUs and disk
  beside what the session has used of them and what the Mac has. When the VM
  itself holds the work back (a process killed for memory, a full disk,
  starved CPUs, a tool the image lacks), run it and tell the user what to
  change in the setup, naming the file and the value. The setup is the
  `gondolin` package of the public https://github.com/hrmnjt/dev, at the
  commit the report names; clone it and start from `gondolin/README.md`.
  Recommend only: change it when asked.
