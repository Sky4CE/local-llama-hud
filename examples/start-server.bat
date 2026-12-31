@echo off
rem An example for Windows: llama-server with everything Local Llama HUD can show.
rem Change the paths, the key and the sizes to fit your computer.

rem Folder with llama-server.exe (https://github.com/ggml-org/llama.cpp/releases)
set "SERVER=C:\llm\llama.cpp\llama-server.exe"
rem The model is downloaded from Hugging Face at the first start (about 32 GB). For a file of your own use -m "C:\llm\models\model.gguf" below
set "MODEL=unsloth/Qwen4-35B-A3B-GGUF:UD-IQ4_XS"
rem Context shared by all slots. More if the GPU has room for it, less if it runs out of memory
set "CTX=131072"
rem How many requests run at the same time, such as a main chat and three agents. They share CTX
set "SLOTS=4"
rem RAM (MiB) for conversations that wait while others run
set "CACHE_RAM=8192"
rem Take a key of your own: everybody in your network who knows it can use the server. Letters, digits, - and _ only: other signs mean something to Windows, a comma would make two keys
set "KEY=change-me"
rem The server hands out everything in this folder to whoever has the key: keep nothing else in it
set "LOGDIR=C:\llm\log"
rem Optional, for the sensors: LibreHardwareMonitor with its web server turned on
set "MONITOR=C:\llm\LibreHardwareMonitor\LibreHardwareMonitor.exe"

if exist "%MONITOR%" start "" "%MONITOR%"

if not exist "%LOGDIR%" mkdir "%LOGDIR%"
if exist "%LOGDIR%\server.log" move /y "%LOGDIR%\server.log" "%LOGDIR%\server-old.log" >nul
if exist "%LOGDIR%\server.log" echo The server is still running. Close its window, then start this file again. & pause & exit /b 1
if exist "%LOGDIR%\start.txt" move /y "%LOGDIR%\start.txt" "%LOGDIR%\start-old.txt" >nul
rem A copy of this file: the dashboard reads the settings from it. It does not show the key
type "%~f0" > "%LOGDIR%\start.txt"

"%SERVER%" ^
  -hf "%MODEL%" --no-mmproj ^
  -ngl 999 ^
  -ot "per_layer_token_embd=CPU" ^
  -c %CTX% ^
  -np %SLOTS% --kv-unified ^
  --cache-ram %CACHE_RAM% ^
  -b 2048 -ub 512 ^
  -fa on ^
  -ctk q8_0 -ctv q8_0 ^
  --jinja ^
  --temp 1.0 --top-p 0.95 --top-k 20 --min-p 0.0 ^
  --metrics --slots ^
  --path "%LOGDIR%" --log-file "%LOGDIR%\server.log" ^
  --api-key "%KEY%" ^
  --host 0.0.0.0 --port 8080
pause
