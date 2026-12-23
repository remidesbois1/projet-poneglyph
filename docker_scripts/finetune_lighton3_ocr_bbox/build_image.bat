@echo off
setlocal
rem Rebuild the LightOnOCR 3 images from the pinned Surya training image:
rem surya-ocr-bbox-finetune (digest) -> poneglyph/surya-onnx -> poneglyph/lighton3-bbox.
set GUARD=%~dp0..\common_training\docker_guard.py
python "%GUARD%" --dockerfile "%~dp0..\export_surya_ocr_onnx\Dockerfile" --context "%~dp0..\export_surya_ocr_onnx" --tag poneglyph/surya-onnx:20261005 || exit /b 1
python "%GUARD%" --dockerfile "%~dp0Dockerfile" --context "%~dp0..\.." --tag poneglyph/lighton3-bbox:5090
exit /b %ERRORLEVEL%
