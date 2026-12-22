@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul
title DSH Toolkit
set "DESKTOP=%DSH_DESKTOP_DIR%"
if not defined DESKTOP set "DESKTOP=%LOCALAPPDATA%\Programs\DeepSeek Harness"
if not exist "%DESKTOP%\resources\app\dsh\package.json" if not defined DSH_DESKTOP_DIR set "DESKTOP=%ProgramFiles%\DeepSeek Harness"
if not exist "%DESKTOP%\resources\app\dsh\package.json" goto missing
set "DSH_KIT_APP=%DESKTOP%\resources\app\dsh"
set "RUNTIME=%DESKTOP%\resources\runtime\primary-runtime\dependencies\node\bin\node.exe"
if not exist "%RUNTIME%" goto missing
if not exist "%~dp0app\main.mjs" goto unzip
"%RUNTIME%" "%~dp0app\main.mjs" "%~1"
set "rc=%errorlevel%"
if "%~1"=="" if not "%rc%"=="0" pause
exit /b %rc%
:missing
echo 未找到 DSH 桌面版或它自带的 Node.js 环境。
echo 请先安装并启动 DeepSeek Harness。自定义目录请按说明设置 DSH_DESKTOP_DIR。
goto failed
:unzip
echo 请先完整解压 ZIP，再双击 Start.cmd。
:failed
if "%~1"=="" pause
exit /b 1
