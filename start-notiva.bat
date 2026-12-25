@echo off
title Notiva Convert - Launcher
cd /d "%~dp0"

if not exist "%USERPROFILE%\Desktop\Notiva Convert.lnk" (
    if exist "%~dp0notiva.ico" (
        powershell -NoProfile -Command "$ws = New-Object -ComObject WScript.Shell; $s = $ws.CreateShortcut('%USERPROFILE%\Desktop\Notiva Convert.lnk'); $s.TargetPath = '%~dp0start-notiva.bat'; $s.WorkingDirectory = '%~dp0'; $s.IconLocation = '%~dp0notiva.ico'; $s.Save()" >nul 2>&1
    )
)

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

echo Freeing ports 3000 and 3001 if in use...
taskkill /F /IM node.exe >nul 2>&1

echo Starting Notiva Convert (Backend + Frontend)...
start "Notiva Convert" cmd /k "pnpm dev"

echo Waiting for server on http://localhost:3000 ...
powershell -NoProfile -Command "for ($i=0; $i -lt 30; $i++) { try { $r = Invoke-WebRequest -Uri 'http://localhost:3000' -UseBasicParsing -TimeoutSec 2; if ($r.StatusCode -eq 200) { break } } catch {}; Start-Sleep -Seconds 1 }"
start http://localhost:3000

echo Notiva Convert is starting. Close the terminal window to stop it.
