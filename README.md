# Jarvis Local Assistant

A local-first Windows assistant built with **Node.js** and **Windows `System.Speech`**, featuring a **continuous background mode toggle**, local dashboard, **Ollama** integration, and **confirmation-gated** external tools.

## Quick Start

```powershell
# Check status
.\jarvis.ps1 status

# Start interactive chat (with local voice reply if enabled)
.\jarvis.ps1 chat

# Turn continuous background mode ON (starts daemon + dashboard at http://127.0.0.1:4777)
.\jarvis.ps1 bg on

# Turn continuous background mode OFF anytime
.\jarvis.ps1 bg off
```

## Security & Safety Design

- **Confirmation Gate (`JARVIS_REQUIRE_CONFIRMATION=true`)**: Sensitive external tools like `send_email` never execute automatically. They queue in `data/memory.json` and require explicit approval (`approve <id>` in CLI or **Approve** in the dashboard).
- **Dry-Run Email Mode**: Until `EMAIL_API_URL` and `EMAIL_API_KEY` are set in `.env`, approved email actions simulate sending safely and record an audit entry.
- **Scoped Secrets**: Store API keys only in `.env` (gitignored), never inside prompts or source files.
- **Background Kill Switch**: You can stop background execution at any time via `.\jarvis.ps1 bg off` or the dashboard button.

## Optional: Enable Full Local LLM with Ollama (Store Models on `D:\`)

Because `C:\` has limited free space, store Ollama models on `D:\`:

```powershell
[Environment]::SetEnvironmentVariable("OLLAMA_MODELS", "D:\ollama-models", "User")
```

After installing Ollama and pulling a compact 3B model suited for 8 GB RAM:

```powershell
ollama pull qwen2.5:3b
```

Copy `.env.example` to `.env` to customize ports, model name, or API keys.
