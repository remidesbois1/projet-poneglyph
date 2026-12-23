@echo off
setlocal
rem Build the LightOnOCR 2 bubble training image.
rem docker_guard refuses pages, datasets, weights and .env files before and after the build.
if "%IMAGE%"=="" set IMAGE=lighton-ocr-finetune:latest
python "%~dp0..\common_training\docker_guard.py" --dockerfile "%~dp0Dockerfile" --context "%~dp0..\.." --tag "%IMAGE%"
exit /b %ERRORLEVEL%
