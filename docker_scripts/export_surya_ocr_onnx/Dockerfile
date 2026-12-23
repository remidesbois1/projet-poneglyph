# Image of the Surya page training (finetune_surya_ocr_bbox/Dockerfile), built on 2026-09-08.
FROM remidesbois/surya-ocr-bbox-finetune@sha256:2f2830afa52a8849114ff882ca83fe5695132ec14939f3cc0e9ce86574719b9b
WORKDIR /export
COPY requirements.txt .
RUN python -m pip install --no-cache-dir -r requirements.txt
COPY *.py ./
COPY README.md ./
ENTRYPOINT ["python", "-u", "export_onnx.py"]
