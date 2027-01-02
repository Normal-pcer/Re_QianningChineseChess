@echo off
rem Build the portable package: tsc -> stamp -> publish shell -> assemble -> zip
rem Only ASCII inside this file on purpose (cmd codepage would garble non-ASCII paths).
setlocal enabledelayedexpansion
cd /d "%~dp0.."

echo [1/5] tsc
call tsc
if errorlevel 1 goto fail

echo [2/5] stamp version
python pre.py
if errorlevel 1 goto fail
set /p VER=<build-version.txt
if "%VER%"=="" goto fail
set OUT=build\QianningChess
set PAYLOAD=%OUT%\payload\%VER%
echo       version=%VER%

echo [3/5] publish shell (self-contained, win-x64)
dotnet publish shell\play.csproj -c Release -o build\shell --nologo
if errorlevel 1 goto fail

echo [4/6] assemble %OUT%
if exist "%OUT%" rmdir /s /q "%OUT%"
mkdir "%PAYLOAD%\dist" 2>nul
mkdir "%OUT%\saves\kv" 2>nul
mkdir "%OUT%\cache" 2>nul

copy /y build\shell\play.exe "%OUT%\" >nul || goto fail
for %%f in (index.html ai.html multiplayer.html tutorial.html style.css skin.css gameboard.png bgm.ogg) do (
  copy /y "%%f" "%PAYLOAD%\" >nul || goto fail
)
for %%f in (dist\*.js dist\*.map) do (
  copy /y "%%f" "%PAYLOAD%\dist\" >nul || goto fail
)
rem redirect first: "echo <ver>>file" would be parsed as redirection of handle N
> "%OUT%\payload\current.txt" echo %VER%

(
echo # port: preferred port on 127.0.0.1; falls forward if busy
echo port=1919
echo # browser: default = system default browser, normal window.
echo #         full path picks a specific browser; "none" opens nothing.
echo # update: auto by default. "off" disables the background check;
echo #         a full URL replaces the update source, e.g. a mirror.
echo # update=off
echo # update=https://example.com/qn/updates/
echo # proxy: only needed when github.io is unreachable directly.
echo # proxy=http://127.0.0.1:7890
) > "%OUT%\config.ini"

echo [5/6] pack real zip
if exist "build\QianningChess-%VER%.zip" del "build\QianningChess-%VER%.zip"
rem Do NOT use "tar -a -cf x.zip": the bundled bsdtar silently writes a TAR archive
rem (no PK signature, 10240-byte padding) that Explorer cannot open.
build\shell\play.exe --pack-zip build\QianningChess "build\QianningChess-%VER%.zip"
if errorlevel 1 goto fail

echo [6/6] feed for auto-update
node tools\make-feed.mjs %VER%
if errorlevel 1 goto fail

echo.
echo done: %OUT%
echo zip : build\QianningChess-%VER%.zip
echo feed: build\feed\updates\  (push this folder to the gh-pages/updates path)
exit /b 0

:fail
echo.
echo BUILD FAILED
exit /b 1
