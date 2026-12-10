# Edge node module (`edge-node/`)

Written from the code on 2026-12-10. The module was copied from the university product (SSMS) and
keeps the package name `ssms_edge`, the `SSMS_` environment prefix and the `ssms-edge` service name.
Tests were not run for this document.

## 1. Purpose

The edge node is a small Python service that runs next to one camera (a Jetson Orin Nano in
production; any PC with CPU onnxruntime for testing). It finds faces in the video, picks one to
three good face crops per person pass, and sends them to the central backend over HTTPS.

It does not recognise anyone. It has no embedding model and no gallery. Video and full frames never
leave the device; recognition, liveness and attendance decisions happen in the central backend.

## 2. File map (`edge-node/ssms_edge/`)

| File | What it does |
|---|---|
| `__main__.py` | Entry point `python -m ssms_edge --config <file>`. Builds all parts, starts the sender and heartbeat threads, runs the pipeline, shuts down cleanly on SIGTERM/SIGINT. Options: `--log-level`, `--preview` (local test window). |
| `config.py` | `EdgeConfig` and `QualityConfig`. Loads the JSON file, applies `SSMS_EDGE_<FIELD>` overrides, reads the secret from `SSMS_DEVICE_SECRET`, resolves relative paths, validates. |
| `camera.py` | `CameraReader`: a thread that always keeps only the newest frame. Reconnects with backoff (1 s, doubling to 30 s). Sources: RTSP URL, GStreamer pipeline, or USB index. |
| `motion.py` | `MotionGate`: frame difference on a small grey image. Detection is skipped on a still scene, but forced at least every `motion_max_interval_s`. Also `crop_roi`. |
| `night.py` | `NightModeDetector`: low colour saturation means IR/night mode. Checked every 5 s in `auto` mode. |
| `detector.py` | `SCRFDDetector`: SCRFD face detector on onnxruntime (TensorRT, CUDA or CPU provider), output decoding and NMS. Returns box, score and 5 landmarks. |
| `tracker.py` | `IoUTracker`: greedy matching of detections to tracks (IoU at least 0.3). Track id is `<boot_epoch>-<n>`. A track ends after `lost_seconds` without a match. |
| `quality.py` | Pose estimate from the 5 landmarks, blur score, `QualityGate` (accept/reject) and a ranking score. |
| `align.py` | Warps the face to the 112x112 ArcFace template (`arcface-5pt-112-v1`). Must stay identical to `backend/src/align.py`. |
| `selector.py` | `CropSelector`: which crops to send for a track: `early`, `best`, `final`. |
| `context.py` | Optional 256x256 context image around the face (3.2 x the face box) for central liveness. |
| `message.py` | Builds the `crop.v1` JSON message (JPEG quality 95, base64, size limits). |
| `sender.py` | `Spool` (SQLite queue on disk), `CropSender` (ordered delivery with retry rules), `RequestsTransport` (HTTPS client). |
| `health.py` | `FpsCounter`, SoC temperature, `HealthState` (last error per component), `Heartbeat` loop. |
| `pipeline.py` | `Pipeline`: wires the steps for each frame and runs the main loop. |

## 3. Processing loop

Three threads run beside the main loop: camera reader, sender, heartbeat.

For each tick of the main loop (`detect_fps` times per second, default 10), `Pipeline.process_frame` does:

1. **Capture.** Take the newest frame from `CameraReader`. Older frames are dropped. If no frame arrives within 1 s, lost tracks are closed.
2. **Night check.** Update the night-mode flag.
3. **Motion gate.** Decide whether to run the detector. It also runs whenever a track is active.
4. **Detect.** SCRFD on the frame, or only on `roi` if set.
5. **Track.** Match detections to tracks; start new tracks; end tracks not seen for `lost_seconds`.
6. **Quality gate.** For each matched face: size and detector score first, then align to 112x112, then pose and blur. A face that fails gives no candidate.
7. **Select.** Per track:
   - `early`: the first face that passes, sent at once.
   - `best`: after `best_after_s`, the best face collected since the last send; repeated every `best_every_s`.
   - `final`: when the track ends, the best unsent face (or the overall best).
8. **Queue.** Build a `crop.v1` message and write it to the SQLite spool.

The sender thread then delivers spooled messages. The edge node does **not** compute embeddings; the
"embed" step is central. A normal walk past the camera produces at most three crops.

One bad frame does not stop the node: the error is logged, recorded in the health state, and the
loop continues.

## 4. Talking to the central backend

### Authentication

- Every request carries `Authorization: Device <device_id>.<device_secret>`.
- `device_id` is a UUID issued by central (admin routes under `/edge` in `backend/api/routers/edge.py`). The secret is shown once at registration and stored as a hash centrally.
- The secret is read only from the environment variable `SSMS_DEVICE_SECRET`. A config file that contains `device_secret` is rejected. The secret is never logged.
- `central_url` must be `https://`. The server certificate is verified; `ca_bundle` pins a private CA; `client_cert`/`client_key` enable mTLS. Redirects are not followed.

### Endpoints (both `POST`, JSON, served by the backend API on port 8100)

| Path | Sent | Payload (high level) | Central limits |
|---|---|---|---|
| `/edge/v1/crops` | Once per selected crop | `message_id` (UUID), `schema: "crop.v1"`, `camera_id`, `track_id`, `kind` (`early`/`best`/`final`), `captured_at` (UTC), `crop_jpeg_b64` (112x112), optional `context_jpeg_b64` and `context_bbox`, `quality` (detector score, face size, yaw, pitch, blur), `night_mode`, `align_version` | Body up to 320 KB; clock at most 5 min ahead; message at most 15 min old; 30 requests/s per device (burst 60) |
| `/edge/v1/heartbeat` | Every `heartbeat_interval_s` (10 s) | `camera_id`, `fps`, `temperature_c`, `queue_depth`, `last_error`, `version` | Body up to 4 KB; `camera_id` must match the device's camera |

The message format is defined centrally in `backend/src/edge/contract.py`.

### Delivery rules (`sender.py`)

| Response | Action |
|---|---|
| Any 2xx (a duplicate is also success) | Delivered; removed from the spool. |
| 408, 429, 5xx, network or TLS error | Retry with backoff: 1 s doubling to 60 s, with 20% jitter. `Retry-After` is honoured, capped at 300 s. |
| Any other 3xx/4xx | Permanent: dropped and logged. Never retried. |

- Messages go out oldest first. A message that is being retried holds back the ones behind it.
- Messages older than `spool_max_age_s` (by capture time) are dropped.
- The spool is limited by `spool_max_messages` and `spool_max_mb`; the oldest messages are evicted when it is full.
- The spool survives restarts. On shutdown the node queues `final` crops for open tracks and gives the sender up to 5 s to drain.
- A failed heartbeat is only logged; the next one is sent after the normal interval.

## 5. Configuration (`config.example.json`)

Every field can be overridden with `SSMS_EDGE_<FIELD_NAME>` (lists and objects as JSON). Unknown
keys in the file are rejected. Relative paths resolve against the config file's folder.

| Field | Default | Meaning |
|---|---|---|
| `central_url` | (required) | Base URL of the central backend. Must be `https://`. |
| `device_id` | (required) | Device UUID issued by central. |
| `camera_id` | (required) | Camera UUID this device is registered for. |
| `camera_source` | `0` | RTSP URL, GStreamer pipeline (a string with `!`), or USB index. |
| `detector_model` | `models/det_2.5g.onnx` | SCRFD model file. Not shipped in the repository. |
| `detector_input_size` | `[640, 640]` | Width and height; multiples of 32. |
| `providers` | TensorRT, CUDA, CPU | onnxruntime providers, tried in order; unavailable ones are skipped. |
| `trt_cache_dir` | `trt_cache` | TensorRT engine cache folder. |
| `det_threshold`, `nms_threshold` | 0.5, 0.4 | Detector score and NMS thresholds. |
| `detect_fps` | 10 | Main loop rate. |
| `roi` | `null` | `[x, y, w, h]` detection region; `null` means the whole frame. |
| `quality.min_face_px` | 80 | Minimum face width in pixels. |
| `quality.min_det_score` | 0.6 | Minimum detector score. |
| `quality.max_abs_yaw`, `quality.max_abs_pitch` | 30, 25 | Maximum head turn and tilt in degrees (rough estimate). |
| `quality.min_blur` | 60 | Minimum sharpness (Laplacian variance). |
| `lost_seconds` | 1.0 | Time without a match before a track ends. |
| `best_after_s`, `best_every_s` | 1.0, 3.0 | Timing of `best` crops. |
| `motion_max_interval_s` | 2.0 | Longest time without a forced detection. |
| `send_context` | `false` | Also send the 256x256 context crop (attendance cameras). |
| `night_mode` | `"auto"` | `true`, `false` or `"auto"`. |
| `ca_bundle`, `client_cert`, `client_key` | `null` | TLS pinning and optional mTLS. |
| `request_timeout_s` | 10 | HTTP timeout. |
| `spool_path` | `spool/ssms-edge-spool.sqlite3` | SQLite spool file. |
| `spool_max_age_s` | 600 | Drop messages older than this. |
| `spool_max_messages`, `spool_max_mb` | 2000, 200 | Spool size limits. |
| `heartbeat_interval_s` | 10 | Heartbeat period. |
| `allow_insecure_http` | `false` | Not in the example file. Allows `http://` for lab tests only. |

For a local test against this project's backend, the URL is `http://localhost:8100` with
`allow_insecure_http` set to `true`.

## 6. Deployment files

| File | Purpose |
|---|---|
| `deploy/ssms-edge.service` | systemd unit, one per camera. Runs as the non-root user `ssms-edge`, reads the secret from `/etc/ssms-edge/ssms-edge.env`, restarts always (2 s), stops with SIGTERM (15 s timeout). State (spool, engine cache) lives in `/var/lib/ssms-edge` (mode 0700). Hardened: `NoNewPrivileges`, `ProtectSystem=strict`, no capabilities, `UMask=0077`, read-only config and code. Waits for network and time sync. |
| `Dockerfile` | Generic CPU image (`python:3.10-slim`), non-root user. Config, models and the spool folder are mounted at run time; the secret is passed as an environment variable. |
| `scripts/build_trt_engine.sh` | Runs `trtexec` on a Jetson to validate and benchmark the TensorRT conversion (FP16, optional INT8). The node builds its own engine on first start; this script is for checking. |
| `requirements.txt`, `requirements-dev.txt` | Pinned runtime packages (numpy, OpenCV headless, onnxruntime, requests) and test packages (pytest, pydantic). |
| `README.md` | Jetson setup steps, delivery rules, security notes. |

`edge-node/.gitignore` keeps models, engines, the spool, `config.json` and env files out of git.

## 7. Tests

Run from the repository root (see `RUNNING.md`):

```powershell
cd edge-node; ..\.venv\Scripts\python.exe -m pytest -q -p no:cacheprovider --basetemp=..\.pytest_tmp tests; cd ..
```

No camera, model or network is needed. There are 71 test functions in 11 files.

| File | Covers |
|---|---|
| `test_align_parity.py` | Edge alignment equals `backend/src/align.py` pixel for pixel. |
| `test_contract.py` | Built messages pass `backend/src/edge/contract.py` (skipped without pydantic). |
| `test_config_health.py` | Config loading, overrides, secret handling, heartbeat payload. |
| `test_detector_decode.py` | SCRFD output decoding and NMS with synthetic outputs. |
| `test_tracker.py`, `test_selector.py`, `test_quality.py`, `test_context.py`, `test_motion_night.py` | One module each. |
| `test_sender.py` | Spool limits, retry, backoff, `Retry-After`, permanent drops, ordering. |
| `test_pipeline.py` | The whole pipeline with a fake detector and a fake sender. |

## 8. Reuse for the school bell controller

The bell controller (Phase 5 in `docs/SCHOOL_PLAN.md`) is also a small device service that talks to
the central backend. Much of the structure carries over; the data direction does not.

### Patterns to reuse

| Need | Pattern here | Where |
|---|---|---|
| Device configuration | JSON file plus environment overrides; unknown keys rejected; secret only from the environment; validation with clear messages; exit code 2 on a bad config. | `config.py`, `__main__.py` |
| Device identity | A UUID issued by central and an `Authorization: Device <id>.<secret>` header; HTTPS required; optional CA pinning and mTLS. | `config.auth_header`, `RequestsTransport`; central side `authenticate_device` in `backend/api/routers/edge.py` |
| Diagnostics | A heartbeat every 10 s with queue depth, last error and version; a per-component error registry that clears when the component recovers. | `health.py` |
| Service deployment | Hardened systemd unit, non-root user, `StateDirectory`, `EnvironmentFile` for the secret, restart always, wait for time sync. | `deploy/ssms-edge.service` |
| Durable local state | SQLite file in WAL mode, file mode 0600, survives restarts, bounded size. | `sender.Spool` |
| Retry rules | Split responses into delivered, retry and permanent; backoff with jitter; honour `Retry-After`. | `sender.classify`, `CropSender` |
| Clean shutdown | Stop event, finish in-flight work, bounded drain time. | `__main__.py` |
| Testability | Injected clock and injected transport, so tests need no hardware or network. | `CropSender`, `Heartbeat`, `Pipeline.process_frame` |

### What must be different

- **Direction of data.** The camera node pushes events up and never reads from central. The bell controller must download the dated schedule and cache it. There is no download or cache code here; the spool is an upload queue.
- **Offline behaviour.** Here, data older than 10 minutes is dropped because a late face crop has no value. A bell controller must keep working through a full day without the network, from its cached schedule. Use the SQLite pattern, not the expiry rule.
- **Duplicate suppression.** The camera node relies on central to ignore a repeated `message_id`. The bell controller must remember locally which rings it has already done, so a restart at 11:40 does not replay the 11:30 ring. That needs a persisted "last ring" record.
- **Clock.** Here a wrong clock only makes central reject crops. For bells the local clock is the product: check time sync at start and report clock state in the heartbeat. The unit already waits for `time-sync.target`.
- **Heartbeat fields.** `fps` and `temperature_c` are camera fields. A bell heartbeat needs next ring, last ring result, mute state and schedule version. The central heartbeat model forbids extra fields, so the controller needs its own route and model.

### Camera-specific (do not carry over)

`camera.py`, `motion.py`, `night.py`, `detector.py`, `tracker.py`, `quality.py`, `align.py`,
`selector.py`, `context.py`, `message.py`, `scripts/build_trt_engine.sh`, the `video`/`render`
groups in the systemd unit, and the numpy/OpenCV/onnxruntime dependencies. The spool's privacy rules
(biometric crops at rest) also do not apply to a bell schedule.
