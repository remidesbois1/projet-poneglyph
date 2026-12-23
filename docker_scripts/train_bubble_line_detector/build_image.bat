@echo off
setlocal
rem Build the bubble line detector training image.
rem docker_guard refuses pages, datasets, weights and .env files before and after the build.
if "%IMAGE%"=="" set IMAGE=bubble-line-detector-train:latest
python "%~dp0..\common_training\docker_guard.py" --dockerfile "%~dp0Dockerfile" --context "%~dp0." --tag "%IMAGE%"
exit /b %ERRORLEVEL%
