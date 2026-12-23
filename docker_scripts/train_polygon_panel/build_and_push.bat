@echo off
setlocal
rem Build and push the polygon panel training image. Mount the dataset at run time.
rem docker_guard refuses pages, datasets, weights and .env files before and after the build.
if "%IMAGE%"=="" set IMAGE=remidesbois/yolo11-seg-panel-poneglyph:latest
python "%~dp0..\common_training\docker_guard.py" --dockerfile "%~dp0Dockerfile" --context "%~dp0..\.." --tag "%IMAGE%" --push
exit /b %ERRORLEVEL%
