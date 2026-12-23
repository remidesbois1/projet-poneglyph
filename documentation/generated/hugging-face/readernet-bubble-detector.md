## Projet Poneglyph benchmark (2026-12-23)

Registry ID: `readernet-bubble-detector`
Pinned revision: `0f3cc90737d90d8c3810b7397c923a2fc7be24e9`

| Metric | Value |
|---|---:|
| Matched bubbles | 1217 |
| Unmatched predictions | 9 |

- Dataset: Poneglyph historical page-level split, annotated bubbles on full pages
- Split: historical test held out by page (129 pages), previously evaluated and inspected
- Date: 2026-11-03
- Samples: 1221 bubbles
- Hardware: CPU, ONNX Runtime Node 1.24.3 running the production worker functions
- Protocol: Active 800 px ONNX detector at confidence 0.25, chosen on validation; one-to-one spatial matching at IoU >= 0.5. Unmatched predictions are not verified false positives because annotation completeness is unproven. Not a blind benchmark.
- Evidence: https://huggingface.co/Remidesbois/poneglyph-readernet/blob/0f3cc90737d90d8c3810b7397c923a2fc7be24e9/metrics/retraining_20261103.json

> Generated from `packages/shared/src/model-registry.json`; update the registry and rerun `node scripts/render-model-registry.mjs`.
