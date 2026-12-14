@echo off
setlocal
cd /d "%~dp0"
for /f "usebackq tokens=*" %%a in (`"%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath`) do set "VSROOT=%%a"
if not defined VSROOT exit /b 1
call "%VSROOT%\VC\Auxiliary\Build\vcvars64.bat" || exit /b 1
cl /nologo /O2 /LD /GS- /Zl bond_native.cpp /Fo"%TEMP%\bond_native.obj" /link /NOENTRY /NODEFAULTLIB /OUT:bond_native.dll /IMPLIB:"%TEMP%\bond_native.lib"
