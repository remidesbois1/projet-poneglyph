## Projet Poneglyph benchmark (2026-12-23)

Registry ID: `page-type-classifier`
Pinned revision: `1e6411cb32d924617c717c5ee0206ae32d8c928a`

| Metric | Value |
|---|---:|
| Macro F1 | 94,26 % |
| Accuracy | 97,15 % |

- Dataset: pagetype_v2, 129 volumes (One Piece T01-T100 and 29 volumes from other series)
- Split: test held out by volume (15 volumes)
- Date: 2026-12-21
- Samples: 2985 pages
- Hardware: Not recorded in the pinned artifact
- Protocol: FP32 ONNX, shortest edge 256 then 224 px center crop, four classes (cover, story page, annexe, summary). Epoch selected on 8 separate validation volumes. The cover class is the weakest (F1 0.835).
- Evidence: https://huggingface.co/Remidesbois/poneglyph-mobilenetv3-page-classifier/blob/1e6411cb32d924617c717c5ee0206ae32d8c928a/metrics.json

> Generated from `packages/shared/src/model-registry.json`; update the registry and rerun `node scripts/render-model-registry.mjs`.
