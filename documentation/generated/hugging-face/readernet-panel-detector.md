## Projet Poneglyph benchmark (2026-12-23)

Registry ID: `readernet-panel-detector`
Pinned revision: `0f3cc90737d90d8c3810b7397c923a2fc7be24e9`

| Metric | Value |
|---|---:|
| mAP50 | 99,44 % |
| mAP50-95 | 98,39 % |

- Dataset: Poneglyph weighted polygon panel dataset
- Split: validation held out by page, also used to select the checkpoint; no independent test
- Date: 2026-08-21
- Samples: 51 pages
- Hardware: NVIDIA RTX PRO 6000 Blackwell Server Edition MIG 1g.24gb
- Protocol: Ultralytics YOLO11n-seg validation at 1504 px with box metrics over polygon panel annotations. 257 annotated pages in total: 206 for training, 51 for validation. The validation pages are consecutive pages of the same series.
- Evidence: https://huggingface.co/Remidesbois/poneglyph-readernet/blob/0f3cc90737d90d8c3810b7397c923a2fc7be24e9/metrics/panel_detector_metrics.json

> Generated from `packages/shared/src/model-registry.json`; update the registry and rerun `node scripts/render-model-registry.mjs`.
