@echo off
title Notiva Convert - Launcher
cd /d "%~dp0"

where pnpm >nul 2>&1
if errorlevel 1 (
    echo Installing pnpm...
    call npm install -g pnpm
)

if not exist "node_modules" (
    echo Installing Node.js dependencies...
    call pnpm install
) else (
    echo Node.js dependencies already installed. Skipping...
)

python -c "import faster_whisper, edge_tts, rembg, pdf2docx, pptx, openpyxl, docx, pypdf, fitz" >nul 2>&1
if errorlevel 1 (
    echo Installing Python AI and document packages...
    pip install faster-whisper edge-tts rembg pillow pdf2docx pypdf openpyxl python-docx python-pptx PyMuPDF
) else (
    echo Python packages already installed. Skipping...
)

if not exist "backend\.env" (
    if exist "backend\.env.example" (
        echo Creating backend\.env from backend\.env.example...
        copy "backend\.env.example" "backend\.env" >nul
    )
)

echo Starting Notiva Convert Backend...
start "Notiva Backend" cmd /k "pnpm --filter backend dev"

echo Starting Notiva Convert Frontend...
start "Notiva Frontend" cmd /k "pnpm --filter frontend dev"

timeout /t 4 /nobreak >nul
start http://localhost:5173

echo Both servers are running. Close the terminal windows to stop them.
