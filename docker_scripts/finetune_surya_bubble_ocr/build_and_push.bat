@echo off
setlocal
rem Build and push the Surya bubble training image.
rem docker_guard refuses pages, datasets, weights and .env files before and after the build.
if "%IMAGE%"=="" set IMAGE=remidesbois/surya-bubble-ocr-finetune:latest
python "%~dp0..\common_training\docker_guard.py" --dockerfile "%~dp0Dockerfile" --context "%~dp0..\.." --tag "%IMAGE%" --push
exit /b %ERRORLEVEL%
