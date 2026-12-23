@echo off
setlocal
rem Train the panel detector on the dataset exported by scripts\polygon_case_annotator.
if "%IMAGE%"=="" set IMAGE=remidesbois/yolo11-seg-panel-poneglyph:latest
if "%POLYGON_DATASET%"=="" set POLYGON_DATASET=%~dp0..\..\scripts\polygon_case_annotator\dataset
if not exist "%POLYGON_DATASET%\data.yaml" (
    echo [ERREUR] Dataset introuvable : %POLYGON_DATASET%
    exit /b 1
)
if not exist "%~dp0outputs" mkdir "%~dp0outputs"
docker run --rm --gpus all --shm-size=16g -e TRAINING_PROVIDER=local -e POLYGON_SKIP_UPLOAD -e HF_TOKEN -e HF_REPO ^
    -v "%POLYGON_DATASET%:/workspace/dataset:ro" ^
    -v "%~dp0outputs:/workspace/outputs_polygon_panel" ^
    %IMAGE% python -u run_pipeline.py %*
exit /b %ERRORLEVEL%
