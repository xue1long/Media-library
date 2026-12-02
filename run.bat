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

rem 双击 = 重启：先结束本仓库已经在跑的 Atlas 实例（可能不止一个端口），把端口腾出来。
rem 认实例靠服务自己写的 library\.server-<port>.pid，不靠命令行（命令行里没有仓库路径）。
rem 退出码：0 可以起服务 / 1 端口被别的程序占着（没杀）/ 2 旧实例没杀掉。
node tools/restart.mjs %URL%
if errorlevel 2 goto restart_failed
if errorlevel 1 goto port_taken

echo 启动中：%URL%
rem ATLAS_OPEN：服务监听成功后自己开浏览器，不用猜启动要多久
set "ATLAS_OPEN=1"
node server/index.mjs
if errorlevel 1 goto start_failed
exit /b 0

:restart_failed
echo.
echo [!] 旧服务没结束（端口还占着），页面先开着——现在看到的是旧进程那一份。
start "" "%URL%"
exit /b 0

:port_taken
echo.
echo [x] 端口 %PORT% 上跑的不是 Atlas，没有动它。换一个端口：set PORT=7789 后重开 run.bat
goto fail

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
