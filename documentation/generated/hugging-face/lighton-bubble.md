## Projet Poneglyph benchmark (2026-12-23)

Registry ID: `lighton-bubble`
Pinned revision: `3d5181ce138e7d92132a741f1e54c3a9e602e129`

| Metric | Value |
|---|---:|
| CER | 0,329 % |
| WER | 1,200 % |
| Exact match | 93,00 % |

- Dataset: Poneglyph validated single-bubble crops
- Split: test held-out by page
- Date: 2026-07-31
- Samples: 1128 bubbles
- Hardware: Not recorded in the pinned artifact
- Protocol: Strict full-generation transcription with the published prompt, 700 px longest edge, greedy 128 tokens; whitespace-normalized CER and WER, exact match, blank-rate and multiline-rate over every held-out sample. Date is the publication date of the pinned revision. Against the previous release on the same 1,128 crops, the paired page bootstrap CER difference is not statistically significant (95% CI -0.099 to +0.056 points).
- Evidence: https://huggingface.co/Remidesbois/poneglyph-lightonocr2-1b-bubble-fr/blob/3d5181ce138e7d92132a741f1e54c3a9e602e129/benchmark_test.json

> Generated from `packages/shared/src/model-registry.json`; update the registry and rerun `node scripts/render-model-registry.mjs`.
