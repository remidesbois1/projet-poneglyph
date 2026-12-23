@echo off
title Poneglyph - Annotateur de lignes de bulles
cd /d "%~dp0..\.."
python scripts\bubble_line_annotator\annotator.py %*
if errorlevel 1 (
    echo.
    echo [ERREUR] Verifiez que Python 3.11 ou plus recent est installe et accessible dans le PATH,
    echo puis lancez : python -m pip install -r scripts\bubble_line_annotator\requirements.txt
    pause
)
