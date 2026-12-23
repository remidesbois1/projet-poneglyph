# Third-party notices and licensing scope

The MIT License in [`LICENSE`](LICENSE) applies only to original source code and
documentation for which Poneglyph contributors hold the necessary rights. It
does not relicense third-party material included, downloaded, processed, or
referenced by this project.

Unless a separate license explicitly says otherwise, the following are not
covered by the Poneglyph MIT License:

- manga, comic, and book scans, page images, extracts, and related metadata;
- imported or generated datasets and annotations derived from protected works;
- third-party machine-learning models, configuration files, tokenizers, and
  model weights;
- third-party fonts, artwork, icons, logos, and other brand assets; and
- product names, character names, company names, and trademarks belonging to
  their respective owners.

Users and distributors are responsible for obtaining any rights required for
those materials and for complying with the terms attached to each source.

## Software dependencies

Poneglyph uses third-party open-source packages. Each package remains subject
to its own license and copyright notices. The authoritative dependency lists
and resolved versions are recorded in:

- `package-lock.json` at the repository root, for the web client, the API and
  the shared package;
- `frontend/src-tauri/Cargo.toml` and `frontend/src-tauri/Cargo.lock` for the
  desktop shell; and
- the repository's Python `requirements.txt` files for local inference and
  training tools.

The ONNX Runtime Web files copied to `frontend/public/onnx/` at build time are a
third-party component from Microsoft. Its license and notices are available in
the upstream ONNX Runtime distribution:
<https://github.com/microsoft/onnxruntime>.

Binary distributions must retain every license or notice required by their
included dependencies. Package metadata and upstream distributions take
precedence over this summary if they differ.

## Machine-learning models

Model artifacts are downloaded separately and are not distributed under the
Poneglyph MIT License. This table is generated from
`packages/shared/src/model-registry.json` and lists every model the application
downloads, plus Gemini. The hosted services (Google, OpenAI, DeepSeek, Mistral
and Voyage AI) are governed by their providers' terms.

<!-- model-registry:start -->
| Model | Repository | Base | License | Status in the application |
|---|---|---|---|---|
| LightOnOCR 3 Poneglyph · WebGPU | [`Remidesbois/poneglyph-lightonocr3-bubble-fr`](https://huggingface.co/Remidesbois/poneglyph-lightonocr3-bubble-fr) | lightonai/LightOnOCR-3-0.8B | Apache-2.0 | alternative |
| Indra OCR Poneglyph Bubble | [`Remidesbois/poneglyph-indra-ocr-bubble-fr`](https://huggingface.co/Remidesbois/poneglyph-indra-ocr-bubble-fr) | datalab-to/indra-ocr | OpenRAIL-M (modified, Datalab) | default |
| PP-OCRv6 Bubble Line | [`Remidesbois/poneglyph-ppocrv6-small-line-rec-fr`](https://huggingface.co/Remidesbois/poneglyph-ppocrv6-small-line-rec-fr) | PaddlePaddle PP-OCRv6 small rec, Ultralytics YOLO26n | Apache-2.0 (recognizer) and AGPL-3.0 (Ultralytics YOLO26n line detector) | alternative |
| LightOnOCR Poneglyph | [`Remidesbois/poneglyph-lightonocr2-1b-bubble-fr`](https://huggingface.co/Remidesbois/poneglyph-lightonocr2-1b-bubble-fr) | lightonai/LightOnOCR-2-1B-base | Apache-2.0 | alternative |
| Surya OCR 2 Poneglyph | [`Remidesbois/poneglyph-surya-ocr2-bubble-fr`](https://huggingface.co/Remidesbois/poneglyph-surya-ocr2-bubble-fr) | datalab-to/surya-ocr-2 | OpenRAIL-M (Datalab) | alternative |
| Surya OCR 2 Poneglyph BBox | [`Remidesbois/poneglyph-surya-ocr2-page-fr`](https://huggingface.co/Remidesbois/poneglyph-surya-ocr2-page-fr) | datalab-to/surya-ocr-2 | OpenRAIL-M (Datalab) | alternative |
| LightOnOCR 2 Poneglyph BBox | [`Remidesbois/poneglyph-lightonocr2-1b-page-fr`](https://huggingface.co/Remidesbois/poneglyph-lightonocr2-1b-page-fr) | lightonai/LightOnOCR-2-1B-bbox-base | Apache-2.0 | alternative |
| ReaderNet Panel Detector | [`Remidesbois/poneglyph-readernet`](https://huggingface.co/Remidesbois/poneglyph-readernet) | Ultralytics YOLO11n-seg | AGPL-3.0 | default |
| Poneglyph ReaderNet | [`Remidesbois/poneglyph-readernet`](https://huggingface.co/Remidesbois/poneglyph-readernet) | Ultralytics YOLO26n and YOLO11n-seg, project ordering network | AGPL-3.0 | default |
| Gemini 3.1 Flash Lite | [`google/gemini-3.1-flash-lite`](https://ai.google.dev/gemini-api/docs/models) | google/gemini-3.1-flash-lite | Provider terms | alternative |
| LightOnOCR 3 Poneglyph BBox | [`Remidesbois/poneglyph-lightonocr3-page-fr`](https://huggingface.co/Remidesbois/poneglyph-lightonocr3-page-fr) | lightonai/LightOnOCR-3-0.8B | Apache-2.0 | alternative |
| Surya · WebGPU | [`Remidesbois/poneglyph-surya-ocr2-bubble-fr`](https://huggingface.co/Remidesbois/poneglyph-surya-ocr2-bubble-fr) | datalab-to/surya-ocr-2 | OpenRAIL-M (Datalab) | alternative |
| Falcon-OCR | [`Remidesbois/poneglyph-falcon-ocr-bubble-fr`](https://huggingface.co/Remidesbois/poneglyph-falcon-ocr-bubble-fr) | tiiuae/Falcon-OCR | Apache-2.0 | experimental |
| ReaderNet Bubble Detector | [`Remidesbois/poneglyph-readernet`](https://huggingface.co/Remidesbois/poneglyph-readernet) | Ultralytics YOLO26n | AGPL-3.0 | default |
| Poneglyph MobileNetV3 · type de page | [`Remidesbois/poneglyph-mobilenetv3-page-classifier`](https://huggingface.co/Remidesbois/poneglyph-mobilenetv3-page-classifier) | timm mobilenetv3_large_100.ra_in1k | MIT | default |
| F2LLM v2 160M Poneglyph | [`Remidesbois/poneglyph-f2llm-v2-160m-retrieval`](https://huggingface.co/Remidesbois/poneglyph-f2llm-v2-160m-retrieval) | codefuse-ai/F2LLM-v2-160M | Apache-2.0 (base model); the fine-tune states no license of its own | experimental |
<!-- model-registry:end -->

### Ultralytics YOLO (AGPL-3.0)

The bubble, panel and text-line detectors are trained with
[Ultralytics](https://github.com/ultralytics/ultralytics) YOLO11 and YOLO26.
Their weights and ONNX exports are published under AGPL-3.0, including
`bubble_line_detector_yolo26n.onnx`, which ships inside the PP-OCRv6 repository
whose recognizer is Apache-2.0. The AGPL can impose obligations on anyone who
offers a network service built on these models. The MIT License of the Poneglyph
source code does not remove them. Ultralytics sells a separate license for
other uses.

### Datalab models (OpenRAIL-M)

`Remidesbois/poneglyph-indra-ocr-bubble-fr` is a fine-tune of Datalab's
[Indra OCR](https://huggingface.co/datalab-to/indra-ocr) and keeps its modified
OpenRAIL-M license, shipped in that repository, including its use restrictions
(free for research, personal use and organizations under the stated funding or
revenue threshold; no use competing with Datalab's API).

The Surya models are fine-tunes of
[Surya OCR 2](https://huggingface.co/datalab-to/surya-ocr-2), published under an
OpenRAIL license. Read the `LICENSE` file of the base repository for its use
restrictions.

### Apache-2.0 and MIT models

LightOnOCR 2 and 3 (LightOn), Falcon-OCR (Technology Innovation Institute),
PP-OCRv6 (PaddlePaddle), F2LLM (CodeFuse) and MobileNetV3 (timm weights) are
published by their authors under Apache-2.0. The fine-tunes keep that license
unless the table says otherwise.

The license, acceptable-use terms, and notices shown on each model repository
and on its base model govern use of those artifacts. A Poneglyph source-code
license does not grant rights to a base model or its weights.

## Project assets and user-provided content

The Poneglyph name and project-specific branding are not granted as trademarks
by the MIT License.

The origin and license of these files are **not documented**. They are not
MIT-licensed. Do not reuse them, and assume that a rights holder may ask for
their removal:

- `frontend/public/fonts/poneglyph.woff2`, a decorative font;
- `frontend/public/landing/`, background illustrations that show or evoke the
  *One Piece* universe;
- the site icons under `frontend/public/`.

*One Piece* and its characters belong to Eiichiro Oda, Shueisha and their
licensees. This project is not affiliated with them.

The Geist fonts, loaded through `next/font`, are published by Vercel under the
SIL Open Font License 1.1. User-provided content keeps the license of its
source.

This notice is intended to make the licensing boundary explicit; it is not a
substitute for the license text and attribution files shipped by third parties.
