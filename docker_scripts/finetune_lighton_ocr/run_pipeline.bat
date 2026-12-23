@echo off
chcp 65001 >nul
echo ==========================================================
echo 🚀 Starting LightOnOCR-2-1B Fine-Tuning Pipeline
echo ==========================================================
echo.
echo Requis : .env avec SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, HF_TOKEN
echo.

docker run --gpus all --ipc=host --shm-size 16g --env-file ../../backend/.env --env-file ../../.env ^
    -v "%cd%\lighton_dataset:/app/finetune_lighton_ocr/lighton_dataset" ^
    -v "%cd%\outputs_lighton_manga:/app/finetune_lighton_ocr/outputs_lighton_manga" ^
    -v "%cd%\logs:/app/finetune_lighton_ocr/logs" ^
    lighton-ocr-finetune

if %ERRORLEVEL% NEQ 0 (
    echo.
    echo ❌ Pipeline execution failed or was interrupted!
    pause
    exit /b %ERRORLEVEL%
)

echo.
echo 🎉 JOB DONE! The model is in outputs_lighton_manga.
echo.
pause
