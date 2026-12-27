- This session runs in a disposable Gondolin VM. Passwordless `sudo` for guest
  packages and system changes is expected there, not a confinement bypass;
  host protections are enforced outside the VM.
- In the VM, `uv sync`/`run`/`add`/`venv` use `.venv-vm`; pass
  `--python .venv-vm` to `uv pip`. A Mac-built `.venv` cannot run here; never
  modify or recreate it.
- After `claude --preview PORT` or `agy --preview PORT`, `AGENT_PREVIEW_URL` is the address on the Mac
  that reaches this VM's localhost PORT. Only the Mac can open it. Unset means
  no preview, and one cannot be added to a running session.
