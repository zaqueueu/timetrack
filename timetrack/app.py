"""Ponto de entrada do TimeTrack: monitor + painel local + ícone na bandeja."""
import argparse
import json
import threading
import urllib.request
import webbrowser

from . import db, startup
from .server import APP_MARKER, AppContext, make_server
from .tracker import start_in_thread

DEFAULT_PORT = 8790


def already_running(port: int) -> bool:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/status", timeout=2) as r:
            return json.loads(r.read()).get("app") == APP_MARKER
    except Exception:
        return False


def _alert(msg: str):
    """Mostra o erro numa janela (com pythonw não há console para imprimir)."""
    print(msg)
    try:
        import ctypes
        ctypes.windll.user32.MessageBoxW(None, msg, "TimeTrack", 0x10)
    except Exception:
        pass


def _tray_image():
    from PIL import Image, ImageDraw
    img = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.ellipse((2, 2, 62, 62), fill=(37, 36, 35, 255))
    d.ellipse((10, 10, 54, 54), outline=(118, 211, 5, 255), width=6)
    d.line((32, 32, 32, 17), fill=(118, 211, 5, 255), width=5)
    d.line((32, 32, 43, 38), fill=(118, 211, 5, 255), width=5)
    return img


def main(argv=None):
    ap = argparse.ArgumentParser(description="TimeTrack — gestão de tempo local")
    ap.add_argument("--port", type=int, default=DEFAULT_PORT)
    ap.add_argument("--no-browser", action="store_true", help="não abre o painel ao iniciar")
    ap.add_argument("--no-tray", action="store_true", help="sem ícone na bandeja")
    ap.add_argument("--install-startup", action="store_true", help="iniciar com o Windows")
    ap.add_argument("--uninstall-startup", action="store_true", help="não iniciar com o Windows")
    args = ap.parse_args(argv)
    if args.install_startup:
        print(f"Atalho criado: {startup.enable()}")
        return
    if args.uninstall_startup:
        startup.disable()
        print("Início automático removido.")
        return
    url = f"http://127.0.0.1:{args.port}/"

    if already_running(args.port):
        if not args.no_browser:
            webbrowser.open(url)
        return

    ctx = AppContext()
    try:
        httpd = make_server(ctx, args.port)
    except OSError:
        _alert(f"A porta {args.port} já está sendo usada por outro programa.\n\n"
               f"Feche esse programa ou inicie o TimeTrack com --port <outra porta>.")
        return 1

    db.connect().close()  # cria o banco e as regras padrão
    tracker, tracker_thread = start_in_thread()
    stop_event = threading.Event()
    tray = {"icon": None}

    def shutdown():
        """Só sinaliza; o encerramento em si acontece na thread principal (ver finally)."""
        stop_event.set()
        if tray["icon"]:
            tray["icon"].stop()

    ctx.tracker = tracker
    ctx.on_shutdown = shutdown
    http_thread = threading.Thread(target=httpd.serve_forever, name="http", daemon=True)
    http_thread.start()

    if not args.no_browser:
        webbrowser.open(url)

    icon = None
    if not args.no_tray:
        try:
            import pystray
        except ImportError:
            pystray = None
        if pystray:
            def is_paused(_item):
                return tracker.paused

            def toggle_pause(_icon, _item):
                conn = db.connect()
                try:
                    now_paused = db.get_settings(conn).get("paused") == "1"
                    db.set_setting(conn, "paused", "0" if now_paused else "1")
                finally:
                    conn.close()
                tracker.request_reload()

            def toggle_startup(_icon, _item):
                try:
                    startup.set_enabled(not startup.is_enabled())
                except Exception as exc:
                    _alert(f"Não foi possível alterar o início automático:\n{exc}")

            icon = pystray.Icon(
                "TimeTrack", _tray_image(), "TimeTrack — monitoramento local",
                menu=pystray.Menu(
                    pystray.MenuItem("Abrir painel", lambda *_: webbrowser.open(url), default=True),
                    pystray.MenuItem("Pausar monitoramento", toggle_pause, checked=is_paused),
                    pystray.MenuItem("Iniciar com o Windows", toggle_startup,
                                     checked=lambda _item: startup.is_enabled()),
                    pystray.Menu.SEPARATOR,
                    pystray.MenuItem("Encerrar TimeTrack", lambda *_: shutdown()),
                ),
            )
            tray["icon"] = icon

    try:
        if icon:
            def setup(ic):
                ic.visible = True
                if stop_event.is_set():  # encerramento pedido antes de o ícone existir
                    ic.stop()
            icon.run(setup=setup)  # bloqueia até "Encerrar"
        else:
            while not stop_event.wait(1):
                pass
    except KeyboardInterrupt:
        pass
    finally:
        shutdown()
        tracker.stop()
        tracker_thread.join(timeout=5)   # grava o fim da sessão corrente
        httpd.shutdown()                 # espera o serve_forever terminar
        http_thread.join(timeout=5)
        httpd.server_close()


if __name__ == "__main__":
    main()
