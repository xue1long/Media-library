@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title Atlas 素材库

if "%PORT%"=="" set "PORT=7788"
set "URL=http://127.0.0.1:%PORT%"

rem node:sqlite 免开关需要 Node 23.4+，低于这个版本的报错完全看不懂，先拦一次
node -e "require('node:sqlite')" 2>nul
if errorlevel 1 goto no_node

rem 只在依赖真的不可用时装（首次克隆或换机才会走到）
node -e "require('sharp')" 2>nul
if not errorlevel 1 goto deps_ok
echo 正在安装依赖 sharp ...
call npm install
if errorlevel 1 goto install_failed
:deps_ok

rem 已经有 Atlas 在跑就只开浏览器；光看端口不够，别的本地服务也会占 7788
node tools/is-running.mjs %URL%
if not errorlevel 1 goto already

echo 启动中：%URL%
rem ATLAS_OPEN：服务监听成功后自己开浏览器，不用猜启动要多久
set "ATLAS_OPEN=1"
node server/index.mjs
if errorlevel 1 goto start_failed
exit /b 0

:already
echo 服务已在运行，直接打开浏览器：%URL%
start "" "%URL%"
exit /b 0

:no_node
echo [x] 需要 Node.js 23.4 或更高版本（内置 node:sqlite）。当前版本：
node -v
goto fail

:install_failed
echo [x] 依赖安装失败，看上面 npm 的报错。
goto fail

:start_failed
echo.
echo [x] 服务没起来。若提示端口被占用，换一个再运行：set PORT=7789 后重开 run.bat
goto fail

:fail
echo.
pause
exit /b 1
