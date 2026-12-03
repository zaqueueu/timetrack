@echo off
rem Faz o TimeTrack iniciar junto com o Windows (atalho na pasta Inicializar).
cd /d "%~dp0"
py -m timetrack --install-startup
if errorlevel 1 (
    echo ERRO ao criar o atalho.
    pause
    exit /b 1
)
echo TimeTrack vai iniciar automaticamente com o Windows.
echo Para desfazer, rode REMOVER_INICIALIZACAO.bat.
pause
