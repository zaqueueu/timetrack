@echo off
rem Inicia o TimeTrack em segundo plano (sem janela de console) e abre o painel.
cd /d "%~dp0"
where pyw >nul 2>nul
if errorlevel 1 (
    echo ERRO: Python nao encontrado. Instale o Python 3.11+ de python.org.
    pause
    exit /b 1
)
start "" pyw -m timetrack
