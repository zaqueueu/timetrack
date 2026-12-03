"""Testes do TimeTrack: rode com  py -m unittest discover -s tests  na pasta do projeto."""
import json
import os
import tempfile
import threading
import unittest
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime
from pathlib import Path

_tmp = tempfile.mkdtemp()
os.environ["TIMETRACK_DB"] = str(Path(_tmp) / "test.db")
os.environ["TIMETRACK_STARTUP_DIR"] = str(Path(_tmp) / "Startup")  # nunca mexe no Windows real

from timetrack import db, insights, reports  # noqa: E402
from timetrack.classifier import PRIVATE_TITLE, classify, validate_rule  # noqa: E402
from timetrack.server import AppContext, make_server  # noqa: E402
from timetrack.tracker import Tracker  # noqa: E402


def fresh_conn():
    path = Path(tempfile.mkdtemp()) / "t.db"
    return db.connect(path)


T0 = datetime(2026, 12, 3, 9, 0, 0).timestamp()
EXCEL = ("excel.exe", "C:/x/excel.exe", "Outubro - G&A.xlsm - Excel")
CHROME = ("chrome.exe", "C:/x/chrome.exe", "Sienge - Contas a Pagar - Google Chrome")
OUTLOOK = ("outlook.exe", "C:/x/outlook.exe", "Caixa de Entrada - Outlook")


class ClassifierTests(unittest.TestCase):
    def setUp(self):
        self.rules = db.get_rules(fresh_conn(), only_active=True)

    def test_title_rule_beats_process_rule(self):
        self.assertEqual(classify(self.rules, *EXCEL[::2])[0], "Gestão de G&A")
        self.assertEqual(classify(self.rules, "excel.exe", "Pasta1 - Excel")[0], "Planilhas")

    def test_browser_title(self):
        self.assertEqual(classify(self.rules, CHROME[0], CHROME[2])[0], "Financeiro")
        self.assertEqual(classify(self.rules, "chrome.exe", "YouTube")[0], "Navegação")

    def test_regex_word_boundary(self):
        self.assertEqual(classify(self.rules, "code.exe", "PLF - Codex")[0], "Desenvolvimento PLF")
        self.assertEqual(classify(self.rules, "x.exe", "Controle DIST/DVAP")[0], "Controles intercompany")
        self.assertEqual(classify(self.rules, "x.exe", "DISTRIBUIDORA")[0], "Outros")

    def test_hide_title_from_any_matching_rule(self):
        rules = self.rules + [{"priority": 999, "field": "process", "match_type": "equals",
                               "pattern": "excel.exe", "category": "X", "hide_title": 1, "active": 1}]
        cat, hide = classify(rules, *EXCEL[::2])
        self.assertEqual(cat, "Gestão de G&A")
        self.assertTrue(hide)

    def test_validate_rule(self):
        with self.assertRaises(ValueError):
            validate_rule({"field": "title", "match_type": "regex", "pattern": "(", "category": "a"})
        with self.assertRaises(ValueError):
            validate_rule({"field": "x", "match_type": "contains", "pattern": "a", "category": "a"})
        r = validate_rule({"field": "title", "match_type": "contains", "pattern": " a ", "category": "b"})
        self.assertEqual(r["pattern"], "a")


class TrackerTests(unittest.TestCase):
    def setUp(self):
        self.conn = fresh_conn()
        self.t = Tracker(self.conn)

    def run_seq(self, seq, start=T0, step=2):
        """seq: lista de (janela_ou_None, ociosidade_s, quantidade_de_amostras)."""
        now = start
        for fg, idle, n in seq:
            for _ in range(n):
                self.t.tick(now, fg, idle)
                now += step
        return now

    def sessions(self):
        self.t.close_current()
        return [dict(r) for r in self.conn.execute("SELECT * FROM sessions ORDER BY start_ts")]

    def test_consolidates_same_window(self):
        self.run_seq([(EXCEL, 0, 30), (CHROME, 0, 10)])
        s = self.sessions()
        self.assertEqual(len(s), 2)
        self.assertEqual(s[0]["category"], "Gestão de G&A")
        self.assertAlmostEqual(s[0]["end_ts"] - s[0]["start_ts"], 60, delta=0.01)
        self.assertEqual(s[1]["app_name"], "Google Chrome")

    def test_idle_is_backdated_to_last_input(self):
        # 10 min no Excel; última entrada aos 5 min; limiar de 5 min (300 s).
        now = T0
        for i in range(150):  # 300 s de uso ativo
            self.t.tick(now, EXCEL, 0)
            now += 2
        for i in range(160):  # mais 320 s sem entrada
            self.t.tick(now, EXCEL, (i + 1) * 2)
            now += 2
        s = self.sessions()
        self.assertEqual([x["idle"] for x in s], [0, 1])
        self.assertAlmostEqual(s[0]["end_ts"], T0 + 298, delta=2.5)
        self.assertAlmostEqual(s[1]["start_ts"], s[0]["end_ts"], delta=0.01)

    def test_lock_screen_counts_as_idle(self):
        self.run_seq([(EXCEL, 0, 5), (("lockapp.exe", "", "Tela de bloqueio"), 0, 5), (None, 0, 5)])
        s = self.sessions()
        self.assertEqual([x["idle"] for x in s], [0, 1])

    def test_pause_stops_recording(self):
        now = self.run_seq([(EXCEL, 0, 5)])
        db.set_setting(self.conn, "paused", "1")
        self.t.request_reload()
        now = self.run_seq([(EXCEL, 0, 20)], start=now)
        db.set_setting(self.conn, "paused", "0")
        self.t.request_reload()
        self.run_seq([(EXCEL, 0, 5)], start=now)
        s = self.sessions()
        self.assertEqual(len(s), 2)
        total = sum(x["end_ts"] - x["start_ts"] for x in s)
        self.assertLess(total, 25)

    def test_sleep_gap_splits_session(self):
        now = self.run_seq([(EXCEL, 0, 5)])
        self.run_seq([(EXCEL, 0, 5)], start=now + 3600)  # PC suspenso por 1 h
        s = self.sessions()
        self.assertEqual(len(s), 2)
        self.assertLess(s[0]["end_ts"] - s[0]["start_ts"], 15)

    def test_private_title_not_stored(self):
        self.conn.execute("INSERT INTO rules(priority, field, match_type, pattern, category, hide_title) "
                          "VALUES (1,'title','contains','Banco','Pessoal',1)")
        self.conn.commit()
        self.t.request_reload()
        self.run_seq([(("chrome.exe", "", "Banco X - extrato"), 0, 3)])
        s = self.sessions()
        self.assertEqual(s[0]["title"], PRIVATE_TITLE)
        self.assertEqual(s[0]["category"], "Pessoal")


class ReportTests(unittest.TestCase):
    def setUp(self):
        self.conn = fresh_conn()
        t = Tracker(self.conn)
        now = T0
        seq = [(EXCEL, 0, 900), (OUTLOOK, 0, 20), (EXCEL, 0, 300), (CHROME, 0, 120)]
        for fg, idle, n in seq:
            for _ in range(n):
                t.tick(now, fg, idle)
                now += 2
        t.close_current()

    def test_day_summary(self):
        s = reports.summary(self.conn, "day", date(2026, 12, 3))
        k = s["kpis"]
        self.assertAlmostEqual(k["active_s"], (900 + 20 + 300 + 120) * 2 - 2, delta=4)
        self.assertEqual(k["switches"], 3)
        self.assertEqual(s["by_app"][0]["app_name"], "Microsoft Excel")
        self.assertEqual(s["by_category"][0]["category"], "Gestão de G&A")
        # Interrupção de 40 s no Outlook não quebra o bloco de concentração no G&A.
        self.assertEqual(k["longest_focus"]["category"], "Gestão de G&A")
        self.assertGreater(k["longest_focus"]["seconds"], 2400)
        self.assertEqual(len(s["series"]), 24)
        self.assertTrue(s["timeline"])

    def test_other_views(self):
        for view, n in (("week", 7), ("month", 31), ("year", 12)):
            s = reports.summary(self.conn, view, date(2026, 12, 3))
            self.assertEqual(len(s["series"]), n, view)
            self.assertGreater(s["kpis"]["active_s"], 0)
        empty = reports.summary(self.conn, "day", date(2026, 12, 4))
        self.assertEqual(empty["kpis"]["active_s"], 0)

    def test_reclassify_and_reapply_keep_manual(self):
        n = reports.reclassify(self.conn, OUTLOOK[0], OUTLOOK[2], "Reuniões")
        self.assertEqual(n, 1)
        self.conn.execute("UPDATE rules SET category='Mensagens' WHERE pattern='outlook.exe'")
        self.conn.execute("UPDATE rules SET category='Planilhas G&A' WHERE pattern='G&A'")
        self.conn.commit()
        changed = reports.reapply_rules(self.conn)
        self.assertGreaterEqual(changed, 2)
        cats = {r[0]: r[1] for r in self.conn.execute("SELECT process, category FROM sessions")}
        self.assertEqual(cats["outlook.exe"], "Reuniões")  # manual preservado
        self.assertEqual(cats["excel.exe"], "Planilhas G&A")

    def test_csv_export(self):
        d0, d1, *_ = reports.period_range("day", date(2026, 12, 3))
        data = reports.export_csv(self.conn, reports._ts(d0), reports._ts(d1)).decode("utf-8")
        self.assertTrue(data.startswith("\ufeffData;"))
        self.assertIn("Outubro - G&A.xlsm - Excel", data)

    def test_summary_compares_with_previous_period(self):
        s = reports.summary(self.conn, "day", date(2026, 12, 4))
        self.assertEqual(s["kpis"]["active_s"], 0)
        self.assertGreater(s["previous"]["active_s"], 2600)  # o dia 03 é o "dia anterior"


class InsightTests(ReportTests.__base__):
    setUp = ReportTests.setUp
    D = date(2026, 12, 3)

    def test_analysis(self):
        a = insights.analysis(self.conn, "week", self.D)
        self.assertEqual(len(a["heatmap"]), 7)
        self.assertGreater(a["heatmap"][3][9], 2600)          # quinta-feira, 9h
        self.assertEqual(len(a["days"]), 7)
        self.assertEqual(a["treemap"][0]["category"], "Gestão de G&A")
        self.assertEqual(a["treemap"][0]["windows"][0]["title"], EXCEL[2])
        frag = a["fragmentation"]
        self.assertEqual(frag["visits"], 4)                   # Excel, Outlook, Excel, Chrome
        self.assertEqual(sum(b["count"] for b in frag["buckets"]), 4)
        apps = {(f["from"], f["to"]): f["count"] for f in a["transitions"]["apps"]}
        self.assertEqual(apps[("Microsoft Excel", "Outlook")], 1)
        self.assertEqual(apps[("Microsoft Excel", "Google Chrome")], 1)
        only = insights.analysis(self.conn, "day", self.D, "Navegação")
        self.assertLess(only["active_s"], 300)
        self.assertEqual(only["transitions"]["apps"], [])

    def test_category_detail(self):
        c = insights.category_detail(self.conn, "Gestão de G&A", "day", self.D)
        k = c["kpis"]
        self.assertGreater(k["share"], 80)
        self.assertEqual(k["windows"], 1)
        self.assertEqual(k["focus_blocks"], 1)
        self.assertEqual(c["windows"][0]["visits"], 2)        # interrompida pelo Outlook
        self.assertGreater(c["hours"][9], 2300)
        self.assertTrue(any(r["pattern"] == "G&A" for r in c["rules"]))

    def test_window_detail(self):
        w = insights.window_detail(self.conn, EXCEL[0], EXCEL[2], "day", self.D)
        self.assertEqual(w["kpis"]["visits"], 2)
        self.assertEqual(w["category"], "Gestão de G&A")
        self.assertEqual([n["title"] for n in w["before"]], [OUTLOOK[2]])
        self.assertEqual({n["title"] for n in w["after"]}, {OUTLOOK[2], CHROME[2]})
        self.assertEqual(w["after"][0]["process"] in ("outlook.exe", "chrome.exe"), True)
        self.assertEqual(w["all_time"]["days"], 1)
        with self.assertRaises(KeyError):
            insights.window_detail(self.conn, "nada.exe", "x", "day", self.D)



class ServerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.httpd = make_server(AppContext(), 0)
        cls.port = cls.httpd.server_address[1]
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()

    def req(self, path, method="GET", body=None, headers=None):
        h = {"X-TimeTrack": "1"} if method != "GET" else {}
        h.update(headers or {})
        data = None
        if body is not None:
            data = json.dumps(body).encode()
            h["Content-Type"] = "application/json"
        r = urllib.request.Request(f"http://127.0.0.1:{self.port}{path}", data=data, method=method, headers=h)
        try:
            with urllib.request.urlopen(r) as resp:
                return resp.status, resp.read()
        except urllib.error.HTTPError as e:
            return e.code, e.read()

    def test_static_and_status(self):
        st, body = self.req("/")
        self.assertEqual(st, 200)
        self.assertIn(b"<title>TimeTrack</title>", body)
        self.assertEqual(self.req("/../timetrack/db.py")[0], 404)
        st, body = self.req("/api/status")
        self.assertEqual(json.loads(body)["app"], "TimeTrack")

    def test_csrf_and_host_protection(self):
        st, _ = self.req("/api/pause", "POST", {"paused": True}, headers={"X-TimeTrack": ""})
        self.assertEqual(st, 403)
        st, _ = self.req("/api/status", headers={"Host": "evil.example:80"})
        self.assertEqual(st, 403)

    def test_rules_crud_and_validation(self):
        st, body = self.req("/api/rules", "POST", {"field": "title", "match_type": "contains",
                                                   "pattern": "Power BI", "category": "Dados"})
        self.assertEqual(st, 201)
        rid = json.loads(body)["id"]
        st, body = self.req("/api/rules", "POST", {"field": "title", "match_type": "regex",
                                                   "pattern": "(", "category": "x"})
        self.assertEqual(st, 400)
        self.assertIn("inválida", json.loads(body)["error"])
        self.assertEqual(self.req(f"/api/rules/{rid}", "DELETE")[0], 200)

    def test_port_in_use_is_refused(self):
        # Outro programa na mesma porta (ex.: FINAN na 8765) deve impedir o início.
        with self.assertRaises(OSError):
            make_server(AppContext(), self.port)

    def test_startup_toggle(self):
        st, body = self.req("/api/startup")
        self.assertEqual((st, json.loads(body)["enabled"]), (200, False))
        st, body = self.req("/api/startup", "PUT", {"enabled": True})
        self.assertEqual((st, json.loads(body)["enabled"]), (200, True))
        lnk = Path(os.environ["TIMETRACK_STARTUP_DIR"]) / "TimeTrack.lnk"
        self.assertTrue(lnk.exists())
        st, body = self.req("/api/startup", "PUT", {"enabled": False})
        self.assertFalse(json.loads(body)["enabled"])
        self.assertFalse(lnk.exists())
        self.assertEqual(self.req("/api/startup", "PUT", {"enabled": True},
                                  headers={"X-TimeTrack": ""})[0], 403)

    def test_summary_and_export(self):
        st, body = self.req("/api/summary?view=week&date=2026-12-03")
        self.assertEqual(st, 200)
        self.assertIn("kpis", json.loads(body))
        self.assertEqual(self.req("/api/summary?view=xx")[0], 400)
        self.assertEqual(self.req("/api/export?view=day&date=2026-12-03")[0], 200)

    def test_detail_routes(self):
        st, body = self.req("/api/analysis?view=month&date=2026-12-03")
        self.assertEqual(st, 200)
        self.assertIn("heatmap", json.loads(body))
        st, body = self.req("/api/category?view=day&date=2026-12-03&name=" + urllib.parse.quote("Gestão de G&A"))
        self.assertEqual(st, 200)
        self.assertEqual(json.loads(body)["name"], "Gestão de G&A")
        self.assertEqual(self.req("/api/category?view=day")[0], 400)
        self.assertEqual(self.req("/api/window?view=day&process=nada.exe&title=x")[0], 404)
        self.assertEqual(self.req("/api/window?view=day")[0], 400)


if __name__ == "__main__":
    unittest.main()
