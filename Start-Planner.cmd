@echo off
cd /d "%~dp0"
echo FGO Bond Planner: http://127.0.0.1:8766/
"%~dp0runtime\python.exe" -E -s -B -X utf8 "%~dp0bond_planner.py" --port 8766
if errorlevel 1 pause
