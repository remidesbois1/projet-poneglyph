# Benchmarks modèles publiés

Ce document est généré depuis `shared/model-registry.json` (v1, 2026-11-05). Ne pas modifier manuellement.

Les résultats ne sont comparables qu’à protocole et tâche identiques. Un matériel non consigné est indiqué explicitement plutôt que supposé.

## LightOnOCR 3 Poneglyph · WebGPU

- Identifiant registre : `lighton3-bubble`
- Tâche : `bubble-ocr`
- Version : [`Remidesbois/poneglyph-lightonocr3-bubble-fr@dd066c12c4dcc990d71ebc78136e9c7c21c36522`](https://huggingface.co/Remidesbois/poneglyph-lightonocr3-bubble-fr/tree/dd066c12c4dcc990d71ebc78136e9c7c21c36522)
- Dataset : Poneglyph frozen Surya single-bubble crops
- Split : test held out by page, previously evaluated for Surya and native LightOnOCR-3
- Date : 2026-10-13
- Échantillons : 1 612
- Matériel : NVIDIA GeForce RTX 5090 32 GB / Chromium WebGPU (Blackwell)
- Protocole : Real app worker, ONNX Runtime Web 1.27.0 and fused WGSL decoder, mixed FP16/FP32, no quantization or CPU EP fallback. Image-only empty prompt, thinking disabled, greedy 256 tokens, 65536–1048576 pixels; native Torchvision uint8 antialiased bicubic resize reproduced in JavaScript. Whitespace collapsed; visible quotes, case, accents and punctuation preserved. Native BF16 CER 0.387984%; browser CER 0.393746% (205 vs 202 character errors), 1600/1612 literal outputs identical, no empty/truncated outputs. Conversion fidelity on the already inspected frozen test, not a new independent benchmark.
- Preuve : [artefact figé](https://huggingface.co/Remidesbois/poneglyph-lightonocr3-bubble-fr/blob/dd066c12c4dcc990d71ebc78136e9c7c21c36522/onnx/webgpu_metrics.json)

| Clé | Valeur | Sens favorable |
|---|---:|---|
| `cer` | CER WebGPU 0,394 % | plus bas |
| `wer` | WER WebGPU 1,410 % | plus bas |
| `exact_match` | Exact match WebGPU 92,25 % | plus haut |

## Indra OCR Poneglyph Bubble

- Identifiant registre : `indra-bubble`
- Tâche : `bubble-line-ocr`
- Version : [`Remidesbois/poneglyph-indra-ocr-bubble-fr@fea60b5793979c05b483dd53e6536b920db6a17a`](https://huggingface.co/Remidesbois/poneglyph-indra-ocr-bubble-fr/tree/fea60b5793979c05b483dd53e6536b920db6a17a)
- Dataset : Poneglyph validated reference bubble crops, same 1,221-bubble test as PP-OCRv6 Bubble Line
- Split : historical test held out by page, previously evaluated and inspected
- Date : 2026-11-05
- Échantillons : 1 221
- Matériel : CPU, onnxruntime-node 1.24.3 running the browser implementation (frontend/src/lib/indraOcr.js)
- Protocole : Fine-tuned Indra OCR v1.1.0 det.onnx (YOLO line pseudo-labels) and rec.onnx; bubble crop at 0.75x for line detection, Indra tall line windows side by side, one greedy CTC pass, then the same train-derived lexicon/spacing/case rules as PP-OCRv6. NFKC, straight apostrophes, expanded ellipses and collapsed whitespace; case and punctuation retained. Settings chosen on validation only. Python reference 0.690% CER (1219/1221 identical raw texts); PP-OCRv6 production pipeline 0.902% on the same crops (paired page bootstrap difference -0.21 points, 95% CI -0.41 to -0.005). Not a full-page or blind benchmark.
- Preuve : [artefact figé](https://huggingface.co/Remidesbois/poneglyph-indra-ocr-bubble-fr/blob/fea60b5793979c05b483dd53e6536b920db6a17a/metrics/evaluation_20261105.json)

| Clé | Valeur | Sens favorable |
|---|---:|---|
| `cer` | CER 0,693 % | plus bas |
| `exact_match` | Exact match 88,53 % | plus haut |

## PP-OCRv6 Bubble Line

- Identifiant registre : `ppocrv6-line`
- Tâche : `bubble-line-ocr`
- Version : [`Remidesbois/poneglyph-ppocrv6-small-line-rec-fr@a6dddec384c76a1ac3c2125f92403e775a3929d7`](https://huggingface.co/Remidesbois/poneglyph-ppocrv6-small-line-rec-fr/tree/a6dddec384c76a1ac3c2125f92403e775a3929d7)
- Dataset : Poneglyph validated reference bubble crops reconstructed from production-detected text lines
- Split : historical test held out by page, previously evaluated and inspected
- Date : 2026-11-03
- Échantillons : 1 221
- Matériel : NVIDIA GeForce RTX 4090 24 GB, native PyTorch 2.8.0 CUDA FP32
- Protocole : Reference bubble crops; production YOLO line detection at 0.10, horizontal stitching, 48 px height with gray padding and dynamic width 960-3200, BGR normalization, PP-OCRv6 CTC, frozen train-derived lexicon/spacing/case rules. NFKC, straight apostrophes, expanded ellipses and collapsed whitespace; case and punctuation retained. Native corpus results; Chrome WebGPU validated separately on 100 validation crops. Not a full-page or blind benchmark.
- Preuve : [artefact figé](https://huggingface.co/Remidesbois/poneglyph-ppocrv6-small-line-rec-fr/blob/a6dddec384c76a1ac3c2125f92403e775a3929d7/metrics/retraining_20261103.json)

| Clé | Valeur | Sens favorable |
|---|---:|---|
| `cer` | CER 0,904 % | plus bas |
| `exact_match` | Exact match 85,01 % | plus haut |

## LightOnOCR Poneglyph

- Identifiant registre : `lighton-bubble`
- Tâche : `bubble-ocr`
- Version : [`Remidesbois/poneglyph-lightonocr2-1b-bubble-fr@3d5181ce138e7d92132a741f1e54c3a9e602e129`](https://huggingface.co/Remidesbois/poneglyph-lightonocr2-1b-bubble-fr/tree/3d5181ce138e7d92132a741f1e54c3a9e602e129)
- Dataset : Poneglyph validated single-bubble crops
- Split : test held-out by page
- Date : 2026-07-01
- Échantillons : 1 128
- Matériel : NVIDIA H100
- Protocole : Strict full-generation transcription with the published prompt; whitespace-normalized CER and WER, exact match, blank-rate and multiline-rate over every held-out sample.
- Preuve : [artefact figé](https://huggingface.co/Remidesbois/poneglyph-lightonocr2-1b-bubble-fr/blob/3d5181ce138e7d92132a741f1e54c3a9e602e129/benchmark_test.json)

| Clé | Valeur | Sens favorable |
|---|---:|---|
| `cer` | CER 0,424 % | plus bas |
| `wer` | WER 1,405 % | plus bas |
| `exact_match` | Exact match 92,55 % | plus haut |

## Surya OCR 2 Poneglyph

- Identifiant registre : `surya-bubble`
- Tâche : `bubble-ocr`
- Version : [`Remidesbois/poneglyph-surya-ocr2-bubble-fr@24a589633c9c4b57663bfc019b132f11b45f9eb8`](https://huggingface.co/Remidesbois/poneglyph-surya-ocr2-bubble-fr/tree/24a589633c9c4b57663bfc019b132f11b45f9eb8)
- Dataset : Poneglyph validated single-bubble crops
- Split : test held-out by page
- Date : 2026-10-30
- Échantillons : 1 691
- Matériel : NVIDIA RTX 5090 32 GB
- Protocole : Exhaustive generative evaluation with a 256-token budget, collapsed whitespace and explicit blank, hallucination and token-limit accounting.
- Preuve : [artefact figé](https://huggingface.co/Remidesbois/poneglyph-surya-ocr2-bubble-fr/blob/24a589633c9c4b57663bfc019b132f11b45f9eb8/benchmark_test.json)

| Clé | Valeur | Sens favorable |
|---|---:|---|
| `cer` | CER 0,465 % | plus bas |
| `wer` | WER 1,823 % | plus bas |
| `exact_match` | Exact match 91,19 % | plus haut |
| `token_limit_rate` | Token limit 0,00 % | plus bas |

## Surya OCR 2 Poneglyph BBox

- Identifiant registre : `surya-bbox`
- Tâche : `page-ocr-bbox`
- Version : [`Remidesbois/poneglyph-surya-ocr2-page-fr@671cfe63672286ccfe629079a8d57f7ed967f3d5`](https://huggingface.co/Remidesbois/poneglyph-surya-ocr2-page-fr/tree/671cfe63672286ccfe629079a8d57f7ed967f3d5)
- Dataset : Poneglyph validated full pages with text-zone bounding boxes
- Split : test held-out by page
- Date : 2026-09-09
- Échantillons : 166
- Matériel : NVIDIA GeForce RTX 5090 32 GB
- Protocole : Full-page multimodal generation of one exact text zone per line as Texte exact [x1,y1,x2,y2], with normalized integer coordinates in [0,1000]; OCR text and bbox localization scored jointly on the held-out page split.
- Preuve : [artefact figé](https://huggingface.co/Remidesbois/poneglyph-surya-ocr2-page-fr/blob/671cfe63672286ccfe629079a8d57f7ed967f3d5/benchmark_surya_bbox.json)

| Clé | Valeur | Sens favorable |
|---|---:|---|
| `cer` | CER 1,49 % | plus bas |
| `wer` | WER 3,44 % | plus bas |
| `mean_iou` | Mean IoU 92,36 % | plus haut |
| `detection_rate` | Detection rate 98,38 % | plus haut |
| `f1_iou_0_5` | F1@IoU 0.5 98,36 % | plus haut |
| `f1_iou_0_75` | F1@IoU 0.75 96,67 % | plus haut |
| `combined_score` | Combined score 97,220 % | plus haut |
| `avg_inference_time` | Avg inference 2,75 | plus bas |

## LightOnOCR 2 Poneglyph BBox

- Identifiant registre : `lighton-bbox`
- Tâche : `page-ocr-bbox`
- Version : [`Remidesbois/poneglyph-lightonocr2-1b-page-fr@fb35b7f4f99b282d5c2867d5cf23e66df0d03925`](https://huggingface.co/Remidesbois/poneglyph-lightonocr2-1b-page-fr/tree/fb35b7f4f99b282d5c2867d5cf23e66df0d03925)
- Dataset : Poneglyph validated full pages with text-zone bounding boxes
- Split : test held-out by page
- Date : 2026-09-09
- Échantillons : 221
- Matériel : NVIDIA GeForce RTX 5090 32 GB
- Protocole : Full-page image-only LightOnOCR generation of one exact text zone per line as Texte exact [x1,y1,x2,y2], with normalized integer coordinates in [0,1000]. Publication metrics use full-page CER, one-to-one global IoU assignment including unmatched GT zones at IoU 0, and micro-aggregated detection metrics over the complete held-out test split.
- Preuve : [artefact figé](https://huggingface.co/Remidesbois/poneglyph-lightonocr2-1b-page-fr/blob/fb35b7f4f99b282d5c2867d5cf23e66df0d03925/benchmark_lighton_bbox_corrected.json)

| Clé | Valeur | Sens favorable |
|---|---:|---|
| `page_cer` | Page CER 5,61 % | plus bas |
| `mean_iou` | Global mean IoU 65,00 % | plus haut |
| `f1_iou_0_3` | F1@IoU 0.3 91,29 % | plus haut |
| `f1_iou_0_5` | F1@IoU 0.5 79,62 % | plus haut |
| `f1_iou_0_75` | F1@IoU 0.75 41,75 % | plus haut |
| `exact_bubble_text` | Exact bubble text 90,63 % | plus haut |
| `bubble_text_cer` | Bubble-text CER 1,15 % | plus bas |
| `combined_score` | Corrected combined score 82,571 % | plus haut |
| `avg_inference_time` | Avg inference 6,18 | plus bas |

## ReaderNet Panel Detector

- Identifiant registre : `readernet-panel-detector`
- Tâche : `panel-detection`
- Version : [`Remidesbois/poneglyph-readernet@d97d4cd2903a7ebe49276a5269c4f3b7df608be7`](https://huggingface.co/Remidesbois/poneglyph-readernet/tree/d97d4cd2903a7ebe49276a5269c4f3b7df608be7)
- Dataset : Poneglyph weighted polygon panel dataset
- Split : validation held out by page
- Date : 2026-08-21
- Échantillons : 257
- Matériel : NVIDIA RTX PRO 6000 Blackwell Server Edition MIG 1g.24gb
- Protocole : Ultralytics YOLO11n-seg validation at 1504 px with box and mask metrics over polygon panel annotations.
- Preuve : [artefact figé](https://huggingface.co/Remidesbois/poneglyph-readernet/blob/d97d4cd2903a7ebe49276a5269c4f3b7df608be7/metrics/panel_detector_metrics.json)

| Clé | Valeur | Sens favorable |
|---|---:|---|
| `map50` | mAP50 99,44 % | plus haut |
| `map50_95` | mAP50-95 98,39 % | plus haut |

## Poneglyph ReaderNet

- Identifiant registre : `readernet-reading-order`
- Tâche : `reading-order`
- Version : [`Remidesbois/poneglyph-readernet@0f3cc90737d90d8c3810b7397c923a2fc7be24e9`](https://huggingface.co/Remidesbois/poneglyph-readernet/tree/0f3cc90737d90d8c3810b7397c923a2fc7be24e9)
- Dataset : Poneglyph polygon panels with bubbles from the shared YOLO26n detector
- Split : validation held out by page
- Date : 2026-08-27
- Échantillons : 138
- Matériel : CPU offline ONNX scoring
- Protocole : Shared bubble detections and annotated panels; pairwise Borda ranking independently inside each panel, with no global bubble sorter. Historical ordering benchmark inherited unchanged. Active detector weights retained; confidence calibrated to 0.25 on 2026-11-03. Fresh detector/text results are separate in metrics/retraining_20261103.json.
- Preuve : [artefact figé](https://huggingface.co/Remidesbois/poneglyph-readernet/blob/0f3cc90737d90d8c3810b7397c923a2fc7be24e9/metrics/shared_detector_comparison.json)

| Clé | Valeur | Sens favorable |
|---|---:|---|
| `exact_panel_match` | Exact panel 95,65 % | plus haut |
| `bubble_position_accuracy` | Bubble position accuracy 96,62 % | plus haut |
| `assignment_accuracy` | Bubble assignment accuracy 100,00 % | plus haut |

## LightOnOCR 3 Poneglyph BBox

- Identifiant registre : `lighton3-bbox`
- Tâche : `page-ocr-bbox`
- Version : [`Remidesbois/poneglyph-lightonocr3-page-fr@41570a243115f8ed723c8fc8b761a5aa7735aa03`](https://huggingface.co/Remidesbois/poneglyph-lightonocr3-page-fr/tree/41570a243115f8ed723c8fc8b761a5aa7735aa03)
- Dataset : Poneglyph validated full pages with text-zone bounding boxes
- Split : frozen test, previously evaluated and inspected
- Date : 2026-10-12
- Échantillons : 189
- Matériel : NVIDIA GeForce RTX 5090 32 GB
- Protocole : Native Transformers 5.14.1 BF16 CUDA, grounding prompt, thinking disabled, greedy 1280 tokens, long edge <=2048 px; NFC and normalized whitespace with case and punctuation preserved; one-to-one spatial assignment at IoU >= 0.1, missed/extra zones penalized. Native results, not ONNX/WebGPU results.
- Preuve : [artefact figé](https://huggingface.co/Remidesbois/poneglyph-lightonocr3-page-fr/blob/41570a243115f8ed723c8fc8b761a5aa7735aa03/benchmark_native.json)

| Clé | Valeur | Sens favorable |
|---|---:|---|
| `cer` | Native CER 1,07 % | plus bas |
| `wer` | Native WER 2,22 % | plus bas |
| `exact_bubble_text` | Exact bubble text 90,22 % | plus haut |
| `page_text_exact` | Exact page text 40,21 % | plus haut |
| `f1_iou_0_5` | F1@IoU 0.5 98,75 % | plus haut |
