@echo off
setlocal
rem Build the PP-OCRv6 training image.
rem docker_guard refuses pages, datasets, weights and .env files before and after the build.
if "%IMAGE%"=="" set IMAGE=paddleocr-line-rec-finetune:latest
python "%~dp0..\common_training\docker_guard.py" --dockerfile "%~dp0Dockerfile" --context "%~dp0..\.." --tag "%IMAGE%"
exit /b %ERRORLEVEL%
