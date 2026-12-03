"""Início automático com o Windows: um atalho na pasta Inicializar do usuário.

Não mexe no registro nem pede permissão de administrador; desativar é só apagar o atalho.
"""
import os
import shutil
import subprocess
import sys
from pathlib import Path

SHORTCUT_NAME = "TimeTrack.lnk"
PROJECT_DIR = Path(__file__).resolve().parent.parent
CREATE_NO_WINDOW = 0x08000000  # não pisca janela de console ao rodar o PowerShell


def shortcut_path() -> Path:
    base = os.environ.get("TIMETRACK_STARTUP_DIR")  # usado nos testes
    if base:
        return Path(base) / SHORTCUT_NAME
    return (Path(os.environ["APPDATA"]) / "Microsoft" / "Windows" / "Start Menu"
            / "Programs" / "Startup" / SHORTCUT_NAME)


def is_enabled() -> bool:
    return shortcut_path().exists()


def _pythonw() -> str:
    pyw = Path(sys.executable).with_name("pythonw.exe")
    if pyw.exists():
        return str(pyw)
    return shutil.which("pythonw") or shutil.which("pyw") or "pythonw"


def enable() -> Path:
    """Cria o atalho (abre o TimeTrack sem console e sem abrir o painel)."""
    lnk = shortcut_path()
    lnk.parent.mkdir(parents=True, exist_ok=True)
    ps = (
        "$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:TT_LNK);"
        "$s.TargetPath=$env:TT_TARGET;$s.Arguments='-m timetrack --no-browser';"
        "$s.WorkingDirectory=$env:TT_DIR;$s.Description='TimeTrack - gestão de tempo local';"
        "$s.Save()"
    )
    env = {**os.environ, "TT_LNK": str(lnk), "TT_TARGET": _pythonw(), "TT_DIR": str(PROJECT_DIR)}
    subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", ps],
                   check=True, env=env, capture_output=True, timeout=30,
                   creationflags=CREATE_NO_WINDOW if sys.platform == "win32" else 0)
    if not lnk.exists():
        raise OSError("Não foi possível criar o atalho de inicialização.")
    return lnk


def disable() -> None:
    lnk = shortcut_path()
    if lnk.exists():
        lnk.unlink()


def set_enabled(enabled: bool) -> bool:
    if enabled:
        enable()
    else:
        disable()
    return is_enabled()
