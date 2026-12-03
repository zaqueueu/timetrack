"""Acesso mínimo à API do Windows via ctypes (sem pywin32/psutil).

Só lê: qual janela está em primeiro plano, o título dela, o executável do
processo e há quanto tempo não há entrada de teclado/mouse. Não lê conteúdo,
não captura tela e não registra teclas.
"""
import ctypes
import os
import sys
from ctypes import wintypes

IS_WINDOWS = sys.platform == "win32"

if IS_WINDOWS:
    user32 = ctypes.WinDLL("user32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

    class LASTINPUTINFO(ctypes.Structure):
        _fields_ = [("cbSize", wintypes.UINT), ("dwTime", wintypes.DWORD)]

    user32.GetForegroundWindow.restype = wintypes.HWND
    user32.GetWindowTextLengthW.argtypes = [wintypes.HWND]
    user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    user32.GetLastInputInfo.argtypes = [ctypes.POINTER(LASTINPUTINFO)]
    kernel32.GetTickCount64.restype = ctypes.c_ulonglong
    kernel32.OpenProcess.restype = wintypes.HANDLE
    kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel32.QueryFullProcessImageNameW.argtypes = [
        wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)]
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]

PROCESS_QUERY_LIMITED_INFORMATION = 0x1000

_exe_cache: dict[int, str] = {}


def idle_seconds() -> float:
    """Segundos desde a última entrada de teclado ou mouse."""
    if not IS_WINDOWS:
        return 0.0
    lii = LASTINPUTINFO()
    lii.cbSize = ctypes.sizeof(LASTINPUTINFO)
    if not user32.GetLastInputInfo(ctypes.byref(lii)):
        return 0.0
    # dwTime é 32 bits; compara só os 32 bits baixos do tick atual.
    now = kernel32.GetTickCount64() & 0xFFFFFFFF
    return ((now - lii.dwTime) & 0xFFFFFFFF) / 1000.0


def _exe_path(pid: int) -> str:
    h = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
    if not h:
        return ""
    try:
        size = wintypes.DWORD(1024)
        buf = ctypes.create_unicode_buffer(size.value)
        if kernel32.QueryFullProcessImageNameW(h, 0, buf, ctypes.byref(size)):
            return buf.value
        return ""
    finally:
        kernel32.CloseHandle(h)


def foreground_window():
    """Retorna (processo, caminho_exe, título) da janela ativa, ou None."""
    if not IS_WINDOWS:
        return None
    hwnd = user32.GetForegroundWindow()
    if not hwnd:
        return None
    length = user32.GetWindowTextLengthW(hwnd)
    buf = ctypes.create_unicode_buffer(length + 1)
    user32.GetWindowTextW(hwnd, buf, length + 1)
    title = buf.value.strip()
    pid = wintypes.DWORD()
    user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    path = _exe_cache.get(pid.value)
    if path is None:
        path = _exe_path(pid.value)
        if len(_exe_cache) > 500:
            _exe_cache.clear()
        _exe_cache[pid.value] = path
    process = os.path.basename(path).lower() if path else "desconhecido"
    return process, path, title


# Nomes amigáveis para executáveis comuns; o resto usa o nome do arquivo.
FRIENDLY = {
    "excel.exe": "Microsoft Excel",
    "winword.exe": "Microsoft Word",
    "powerpnt.exe": "Microsoft PowerPoint",
    "outlook.exe": "Outlook",
    "olk.exe": "Outlook",
    "ms-teams.exe": "Microsoft Teams",
    "teams.exe": "Microsoft Teams",
    "chrome.exe": "Google Chrome",
    "msedge.exe": "Microsoft Edge",
    "firefox.exe": "Firefox",
    "brave.exe": "Brave",
    "explorer.exe": "Explorador de Arquivos",
    "code.exe": "VS Code",
    "codex.exe": "Codex",
    "claude.exe": "Claude",
    "pbidesktop.exe": "Power BI Desktop",
    "windowsterminal.exe": "Terminal",
    "notepad.exe": "Bloco de Notas",
    "whatsapp.exe": "WhatsApp",
    "acrobat.exe": "Adobe Acrobat",
    "acrord32.exe": "Adobe Reader",
}

# Telas de bloqueio / sistema: tratadas como inatividade.
LOCK_PROCESSES = {"lockapp.exe", "logonui.exe"}


def friendly_name(process: str) -> str:
    if process in FRIENDLY:
        return FRIENDLY[process]
    stem = process[:-4] if process.endswith(".exe") else process
    return stem[:1].upper() + stem[1:] if stem else "Desconhecido"
