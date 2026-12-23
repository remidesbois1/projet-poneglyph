# Build context: repository root.
# 1. Reproducible Ampere image for RTX 3090 (24 GB, BF16/TF32)
FROM pytorch/pytorch:2.7.0-cuda12.8-cudnn9-devel

# 2. Stable environment setup
ENV CUDA_HOME=/usr/local/cuda
ENV PATH=${CUDA_HOME}/bin:${PATH}
ENV LD_LIBRARY_PATH=${CUDA_HOME}/lib64:${LD_LIBRARY_PATH}
ENV PIP_EXTRA_INDEX_URL=https://download.pytorch.org/whl/cu128
# Force unbuffered Python output for real-time RunPod logs
ENV PYTHONUNBUFFERED=1
ENV LIGHTON_IMAGE_LONGEST_EDGE=700
ENV LIGHTON_AUTO_BATCH=1

# 3. System dependencies (Stable layer)
RUN apt-get update && apt-get install -y \
    build-essential cmake git wget curl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# 4. Pre-install Python tools (Stable layer)
RUN pip install --no-cache-dir --upgrade pip setuptools wheel

# 5. Dependency management (Cached layer)
COPY docker_scripts/finetune_lighton_ocr/requirements.txt docker_scripts/finetune_lighton_ocr/constraints.txt ./
RUN pip install --no-cache-dir -r requirements.txt -c constraints.txt

# 6. Final application code (Fastest changing layer)
ARG PONEGLYPH_GIT_SHA=unknown
ENV PONEGLYPH_GIT_SHA=${PONEGLYPH_GIT_SHA}
ENV PONEGLYPH_PROMPTS_FILE=/app/packages/shared/src/llm-prompts.json
COPY docker_scripts/common_training /app/common_training
COPY packages/shared/src/llm-prompts.json /app/packages/shared/src/llm-prompts.json
COPY docker_scripts/finetune_lighton_ocr /app/finetune_lighton_ocr
WORKDIR /app/finetune_lighton_ocr

CMD ["python", "run_pipeline.py"]
