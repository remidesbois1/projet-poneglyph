# Model benchmark release notes

Generated from model registry v1 on 2026-12-23.

## LightOnOCR 3 Poneglyph · WebGPU

- Registry ID: `lighton3-bubble`
- Published version: `Remidesbois/poneglyph-lightonocr3-bubble-fr@dd066c12c4dcc990d71ebc78136e9c7c21c36522`
- Result: CER WebGPU 0,394 % · WER WebGPU 1,410 % · Exact match WebGPU 92,25 %
- Evaluation: Poneglyph frozen Surya single-bubble crops, test held out by page, previously evaluated for Surya and native LightOnOCR-3, 1612 bubbles, 2026-10-13
- Hardware: NVIDIA GeForce RTX 5090 32 GB / Chromium WebGPU (Blackwell)
- Protocol and evidence: Real app worker, ONNX Runtime Web 1.27.0 and fused WGSL decoder, mixed FP16/FP32, no quantization or CPU EP fallback. Image-only empty prompt, thinking disabled, greedy 256 tokens, 65536–1048576 pixels; native Torchvision uint8 antialiased bicubic resize reproduced in JavaScript. Whitespace collapsed; visible quotes, case, accents and punctuation preserved. Native BF16 CER 0.387984%; browser CER 0.393746% (205 vs 202 character errors), 1600/1612 literal outputs identical, no empty/truncated outputs. Conversion fidelity on the already inspected frozen test, not a new independent benchmark. https://huggingface.co/Remidesbois/poneglyph-lightonocr3-bubble-fr/blob/dd066c12c4dcc990d71ebc78136e9c7c21c36522/onnx/webgpu_metrics.json

## Indra OCR Poneglyph Bubble

- Registry ID: `indra-bubble`
- Published version: `Remidesbois/poneglyph-indra-ocr-bubble-fr@fea60b5793979c05b483dd53e6536b920db6a17a`
- Result: CER 0,693 % · Exact match 88,53 %
- Evaluation: Poneglyph validated reference bubble crops, same 1,221-bubble test as PP-OCRv6 Bubble Line, historical test held out by page, previously evaluated and inspected, 1221 bubbles, 2026-11-05
- Hardware: CPU, onnxruntime-node 1.24.3 running the browser implementation (frontend/src/lib/indraOcr.js)
- Protocol and evidence: Fine-tuned Indra OCR v1.1.0 det.onnx (YOLO line pseudo-labels) and rec.onnx; bubble crop at 0.75x for line detection, Indra tall line windows side by side, one greedy CTC pass, then the same train-derived lexicon/spacing/case rules as PP-OCRv6. NFKC, straight apostrophes, expanded ellipses and collapsed whitespace; case and punctuation retained. Settings chosen on validation only. Python reference 0.690% CER (1219/1221 identical raw texts); PP-OCRv6 production pipeline 0.902% on the same crops (paired page bootstrap difference -0.21 points, 95% CI -0.41 to -0.005). Not a full-page or blind benchmark. https://huggingface.co/Remidesbois/poneglyph-indra-ocr-bubble-fr/blob/fea60b5793979c05b483dd53e6536b920db6a17a/metrics/evaluation_20261105.json

## PP-OCRv6 Bubble Line

- Registry ID: `ppocrv6-line`
- Published version: `Remidesbois/poneglyph-ppocrv6-small-line-rec-fr@a6dddec384c76a1ac3c2125f92403e775a3929d7`
- Result: CER 0,904 % · Exact match 85,01 %
- Evaluation: Poneglyph validated reference bubble crops reconstructed from production-detected text lines, historical test held out by page, previously evaluated and inspected, 1221 bubbles, 2026-11-03
- Hardware: NVIDIA GeForce RTX 4090 24 GB, native PyTorch 2.8.0 CUDA FP32
- Protocol and evidence: Reference bubble crops; production YOLO line detection at 0.10, horizontal stitching, 48 px height with gray padding and dynamic width 960-3200, BGR normalization, PP-OCRv6 CTC, frozen train-derived lexicon/spacing/case rules. NFKC, straight apostrophes, expanded ellipses and collapsed whitespace; case and punctuation retained. Native corpus results; Chrome WebGPU validated separately on 100 validation crops. Not a full-page or blind benchmark. https://huggingface.co/Remidesbois/poneglyph-ppocrv6-small-line-rec-fr/blob/a6dddec384c76a1ac3c2125f92403e775a3929d7/metrics/retraining_20261103.json

## LightOnOCR Poneglyph

- Registry ID: `lighton-bubble`
- Published version: `Remidesbois/poneglyph-lightonocr2-1b-bubble-fr@3d5181ce138e7d92132a741f1e54c3a9e602e129`
- Result: CER 0,329 % · WER 1,200 % · Exact match 93,00 %
- Evaluation: Poneglyph validated single-bubble crops, test held-out by page, 1128 bubbles, 2026-07-31
- Hardware: Not recorded in the pinned artifact
- Protocol and evidence: Strict full-generation transcription with the published prompt, 700 px longest edge, greedy 128 tokens; whitespace-normalized CER and WER, exact match, blank-rate and multiline-rate over every held-out sample. Date is the publication date of the pinned revision. Against the previous release on the same 1,128 crops, the paired page bootstrap CER difference is not statistically significant (95% CI -0.099 to +0.056 points). https://huggingface.co/Remidesbois/poneglyph-lightonocr2-1b-bubble-fr/blob/3d5181ce138e7d92132a741f1e54c3a9e602e129/benchmark_test.json

## Surya OCR 2 Poneglyph

- Registry ID: `surya-bubble`
- Published version: `Remidesbois/poneglyph-surya-ocr2-bubble-fr@24a589633c9c4b57663bfc019b132f11b45f9eb8`
- Result: CER 0,465 % · WER 1,823 % · Exact match 91,19 % · Token limit 0,00 %
- Evaluation: Poneglyph validated single-bubble crops, test held-out by page, 1691 bubbles, 2026-10-30
- Hardware: NVIDIA RTX 5090 32 GB
- Protocol and evidence: Exhaustive generative evaluation with a 256-token budget, collapsed whitespace and explicit blank, hallucination and token-limit accounting. https://huggingface.co/Remidesbois/poneglyph-surya-ocr2-bubble-fr/blob/24a589633c9c4b57663bfc019b132f11b45f9eb8/benchmark_test.json

## Surya OCR 2 Poneglyph BBox

- Registry ID: `surya-bbox`
- Published version: `Remidesbois/poneglyph-surya-ocr2-page-fr@671cfe63672286ccfe629079a8d57f7ed967f3d5`
- Result: CER 1,49 % · WER 3,44 % · Mean IoU 92,36 % · Detection rate 98,38 % · F1@IoU 0.5 98,36 % · F1@IoU 0.75 96,67 % · Combined score 97,220 % · Avg inference 2,75 s
- Evaluation: Poneglyph validated full pages with text-zone bounding boxes, test held-out by page, 166 pages, 2026-09-09
- Hardware: NVIDIA GeForce RTX 5090 32 GB
- Protocol and evidence: Full-page multimodal generation of one exact text zone per line as Texte exact [x1,y1,x2,y2], with normalized integer coordinates in [0,1000]; OCR text and bbox localization scored jointly on the held-out page split. https://huggingface.co/Remidesbois/poneglyph-surya-ocr2-page-fr/blob/671cfe63672286ccfe629079a8d57f7ed967f3d5/benchmark_surya_bbox.json

## LightOnOCR 2 Poneglyph BBox

- Registry ID: `lighton-bbox`
- Published version: `Remidesbois/poneglyph-lightonocr2-1b-page-fr@fb35b7f4f99b282d5c2867d5cf23e66df0d03925`
- Result: Page CER 5,61 % · Global mean IoU 65,00 % · F1@IoU 0.3 91,29 % · F1@IoU 0.5 79,62 % · F1@IoU 0.75 41,75 % · Exact bubble text 90,63 % · Bubble-text CER 1,15 % · Corrected combined score 82,571 % · Avg inference 6,18 s
- Evaluation: Poneglyph validated full pages with text-zone bounding boxes, test held-out by page, 221 pages, 2026-09-09
- Hardware: NVIDIA GeForce RTX 5090 32 GB
- Protocol and evidence: Full-page image-only LightOnOCR generation of one exact text zone per line as Texte exact [x1,y1,x2,y2], with normalized integer coordinates in [0,1000]. Publication metrics use full-page CER, one-to-one global IoU assignment including unmatched GT zones at IoU 0, and micro-aggregated detection metrics over the complete held-out test split. https://huggingface.co/Remidesbois/poneglyph-lightonocr2-1b-page-fr/blob/fb35b7f4f99b282d5c2867d5cf23e66df0d03925/benchmark_lighton_bbox_corrected.json

## ReaderNet Panel Detector

- Registry ID: `readernet-panel-detector`
- Published version: `Remidesbois/poneglyph-readernet@0f3cc90737d90d8c3810b7397c923a2fc7be24e9`
- Result: mAP50 99,44 % · mAP50-95 98,39 %
- Evaluation: Poneglyph weighted polygon panel dataset, validation held out by page, also used to select the checkpoint; no independent test, 51 pages, 2026-08-21
- Hardware: NVIDIA RTX PRO 6000 Blackwell Server Edition MIG 1g.24gb
- Protocol and evidence: Ultralytics YOLO11n-seg validation at 1504 px with box metrics over polygon panel annotations. 257 annotated pages in total: 206 for training, 51 for validation. The validation pages are consecutive pages of the same series. https://huggingface.co/Remidesbois/poneglyph-readernet/blob/0f3cc90737d90d8c3810b7397c923a2fc7be24e9/metrics/panel_detector_metrics.json

## Poneglyph ReaderNet

- Registry ID: `readernet-reading-order`
- Published version: `Remidesbois/poneglyph-readernet@0f3cc90737d90d8c3810b7397c923a2fc7be24e9`
- Result: Exact panel 95,65 % · Bubble position accuracy 96,62 % · Bubble assignment accuracy 100,00 %
- Evaluation: Poneglyph polygon panels with bubbles from the shared YOLO26n detector, validation held out by page (51 pages), also used to select the ordering model; no independent test, 138 panels, 2026-08-27
- Hardware: CPU offline ONNX scoring
- Protocol and evidence: Shared bubble detections and annotated panels; pairwise Borda ranking independently inside each panel, with no global bubble sorter. Historical ordering benchmark inherited unchanged. Active detector weights retained; confidence calibrated to 0.25 on 2026-11-03. Fresh detector/text results are separate in metrics/retraining_20261103.json. https://huggingface.co/Remidesbois/poneglyph-readernet/blob/0f3cc90737d90d8c3810b7397c923a2fc7be24e9/metrics/shared_detector_comparison.json

## LightOnOCR 3 Poneglyph BBox

- Registry ID: `lighton3-bbox`
- Published version: `Remidesbois/poneglyph-lightonocr3-page-fr@41570a243115f8ed723c8fc8b761a5aa7735aa03`
- Result: Native CER 1,07 % · Native WER 2,22 % · Exact bubble text 90,22 % · Exact page text 40,21 % · F1@IoU 0.5 98,75 %
- Evaluation: Poneglyph validated full pages with text-zone bounding boxes, frozen test, previously evaluated and inspected, 189 pages, 2026-10-12
- Hardware: NVIDIA GeForce RTX 5090 32 GB
- Protocol and evidence: Native Transformers 5.14.1 BF16 CUDA, grounding prompt, thinking disabled, greedy 1280 tokens, long edge <=2048 px; NFC and normalized whitespace with case and punctuation preserved; one-to-one spatial assignment at IoU >= 0.1, missed/extra zones penalized. Native results, not ONNX/WebGPU results. https://huggingface.co/Remidesbois/poneglyph-lightonocr3-page-fr/blob/41570a243115f8ed723c8fc8b761a5aa7735aa03/benchmark_native.json

## ReaderNet Bubble Detector

- Registry ID: `readernet-bubble-detector`
- Published version: `Remidesbois/poneglyph-readernet@0f3cc90737d90d8c3810b7397c923a2fc7be24e9`
- Result: Matched bubbles 1217 · Unmatched predictions 9
- Evaluation: Poneglyph historical page-level split, annotated bubbles on full pages, historical test held out by page (129 pages), previously evaluated and inspected, 1221 bubbles, 2026-11-03
- Hardware: CPU, ONNX Runtime Node 1.24.3 running the production worker functions
- Protocol and evidence: Active 800 px ONNX detector at confidence 0.25, chosen on validation; one-to-one spatial matching at IoU >= 0.5. Unmatched predictions are not verified false positives because annotation completeness is unproven. Not a blind benchmark. https://huggingface.co/Remidesbois/poneglyph-readernet/blob/0f3cc90737d90d8c3810b7397c923a2fc7be24e9/metrics/retraining_20261103.json

## Poneglyph MobileNetV3 · type de page

- Registry ID: `page-type-classifier`
- Published version: `Remidesbois/poneglyph-mobilenetv3-page-classifier@1e6411cb32d924617c717c5ee0206ae32d8c928a`
- Result: Macro F1 94,26 % · Accuracy 97,15 %
- Evaluation: pagetype_v2, 129 volumes (One Piece T01-T100 and 29 volumes from other series), test held out by volume (15 volumes), 2985 pages, 2026-12-21
- Hardware: Not recorded in the pinned artifact
- Protocol and evidence: FP32 ONNX, shortest edge 256 then 224 px center crop, four classes (cover, story page, annexe, summary). Epoch selected on 8 separate validation volumes. The cover class is the weakest (F1 0.835). https://huggingface.co/Remidesbois/poneglyph-mobilenetv3-page-classifier/blob/1e6411cb32d924617c717c5ee0206ae32d8c928a/metrics.json
