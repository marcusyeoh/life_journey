# Windows GPU Worker Setup (RTX 4060 Ti)

This guide gets a Windows PC with an NVIDIA GPU (like an RTX 4060 Ti) processing `/analytics` match videos for `https://lifejourneypickleball.com/analytics`.

You do **not** need AWS SSH keys, Cloudflare R2 credentials, or OpenAI/Gemini API keys. The worker polls EC2 over HTTPS and downloads/uploads videos through short-lived Cloudflare R2 links.

---

## 1. Prerequisites

1. **Git** (`git --version`)
2. **Node.js 18+** (`node -v`)
3. **Python 3.10 to 3.12** (`python --version`)
4. **NVIDIA GPU drivers + CUDA 12 & cuDNN** (needed by `onnxruntime-gpu` 1.18–1.19 to use `CUDAExecutionProvider`; if CUDA DLLs are missing, the engine automatically falls back to CPU so jobs never crash).

---

## 2. Clone & One-Command GPU Setup

Open PowerShell on the GPU PC and run:

```powershell
git clone https://github.com/marcusyeoh/life_journey.git
cd life_journey
powershell -ExecutionPolicy Bypass -File scripts\setup_windows_worker.ps1 `
  -Gpu `
  -WorkerName "Adrian RTX 4060 Ti" `
  -WorkerSecret "<paste-ANALYTICS_WORKER_SECRET-from-Marcus>"
```

What this script does:
- Creates `.venv_analytics` and installs `analytics_engine/requirements-gpu.txt` (`onnxruntime-gpu`, `opencv-python-headless`, `numpy`, `imageio-ffmpeg`).
- Writes your local `.env.worker` file (gitignored, never pushed to GitHub) with `WORKER_NAME=Adrian RTX 4060 Ti`, `ANALYTICS_ORT_DEVICE=auto`, and `ANALYTICS_FFMPEG_ENCODER=auto`.
- Registers the hidden `LifeJourneyAnalyticsWorker` Windows Scheduled Task so it starts automatically on login.

---

## 3. Start, Check Logs, and Verify Online

Start the background worker:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\worker_control.ps1 -Action start
```

Check status or tail logs:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\worker_control.ps1 -Action status
powershell -ExecutionPolicy Bypass -File scripts\worker_control.ps1 -Action logs
```

To verify CUDA is actually active:
1. Run `.venv_analytics\Scripts\python.exe -c "import onnxruntime as ort; print(ort.get_available_providers())"` and make sure `'CUDAExecutionProvider'` is listed first.
2. When a video runs, `analytics_worker.log` (stderr from `run_analysis.py`) prints `[onnx_detectors] Active ORT provider: CUDAExecutionProvider`.
3. Open `https://lifejourneypickleball.com/analytics`. The top-right status pill should show **Adrian RTX 4060 Ti Online · Cloud R2**.

Useful control commands:
- Stop worker: `powershell -ExecutionPolicy Bypass -File scripts\worker_control.ps1 -Action stop`
- Restart worker: `powershell -ExecutionPolicy Bypass -File scripts\worker_control.ps1 -Action restart`

*(Note: If Marcus also leaves his PC worker running, whichever PC polls first claims the next upload. Stop any extra worker if you want 100% of jobs going to the RTX 4060 Ti.)*

---

## 4. Test CV / Tracking Changes Locally First

Before pushing changes or claiming live jobs on the website, test your video pipeline locally on a sample clip:

```powershell
.venv_analytics\Scripts\python.exe analytics_engine\run_analysis.py `
  --input path\to\sample_match.mp4 `
  --output-dir .\tmp_test_out `
  --preset balanced
```

Helpful optional flags in `.env.worker` when testing:
- `ANALYTICS_ORT_DEVICE=auto` (`auto`, `cuda`, or `cpu`)
- `ANALYTICS_FFMPEG_ENCODER=auto` (`auto`, `nvenc`, or `cpu`)

Delete `tmp_test_out` after checking your output video and heatmaps.

---

## 5. Git Workflow (Avoid Overwriting Each Other)

`main` is protected by a branch ruleset and deploys straight to EC2 on merge.

1. Sync before starting work:
   ```bash
   git checkout main
   git pull origin main
   ```
2. Create a branch for your change:
   ```bash
   git checkout -b adrian/improve-ball-tracking
   ```
3. Commit and push your branch, then open a Pull Request on GitHub into `main`:
   ```bash
   git push -u origin adrian/improve-ball-tracking
   ```
4. Merge the PR on GitHub when tested. **Never commit `.env`, `.env.worker`, or `analytics_worker.log`.**
