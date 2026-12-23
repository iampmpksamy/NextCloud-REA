"""Flowcharts and architecture boards. One data definition gives a native FigCraft board and a Mermaid source."""
import re, json, os
from kit import Doc
import registry as R
INK = "#0f172a"
C = {"start": "#cfe8fb", "step": "#ffffff", "ask": "#fdecc8", "bad": "#fbd9d9", "good": "#d3efdf", "ext": "#e4e0f7", "store": "#dfe7f1", "plan": "#dddcd4"}
def esc(s): return s.replace('"', "'").replace("\n", "<br/>")
class Board:
    def __init__(s, title): s.d = Doc(title, board=True); s.mm = {}
    def page(s, n): s.d.page(n); s.y = 0
    def text(s, t, x, y, size=16, w=None, bold=False):
        p = {"fontFamily": "Inter", "fontSize": size, "fontWeight": 600 if bold else 400, "fill": INK}
        if w: p.update(width=w, sizingH="fixed", textAutoResize="height")
        s.d.do("node.create", select=False, type="text", name=t[:40], text=t, x=x, y=y, props=p)
    def title(s, t, sub, x=0): s.text(t, x, s.y, 40, bold=True); s.text(sub, x, s.y + 60, 18, 1400); s.y += 130
    def shape(s, t, kind, x, y, w=220, h=96, color="step", fs=16):
        a = s.d.do("board.shape", shape=kind, x=x, y=y, width=w, height=h, text=t, color=C.get(color, color))
        s.d.do("board.setStyle", ids=[s.d.ref(a)], fontSize=fs); return s.d.ref(a)
    def join(s, a, b, label=None, fs=None, ts=None, style="elbow"):
        p = {"from": a, "to": b, "style": style}
        if label: p["label"] = label
        if fs: p["fromSide"] = fs
        if ts: p["toSide"] = ts
        s.d.do("board.connector", **p)
    def group(s, t, x, y, w, h, color="#eef3f9"):
        s.d.do("node.create", select=False, type="frame", name="Boundary: " + t, x=x, y=y, width=w, height=h, props={"fill": color, "stroke": "#74859b", "strokeWeight": 2, "cornerRadius": 14, "clip": False})
        s.text(t, x + 20, y + 14, 18, bold=True)

    def graph(s, key, title, sub, nodes, edges, groups=(), cw=430, ch=190, w=240, h=100, bias=9):
        """nodes: {id: (label, kind, color, col, row)}; groups: (label, x0, y0, x1, y1 in cells)."""
        s.title(title, sub); y0 = s.y + 30; ref = {}
        for g, a, b, c, d in groups: s.group(g, a * cw - 30, y0 + b * ch - 56, (c - a) * cw - 30, (d - b) * ch - ch + h + 80)
        for i, (l, k, c, x, y) in nodes.items(): ref[i] = s.shape(l, k, x * cw, y0 + y * ch, w, h, c)
        for e in sorted(edges, key=lambda e: (len(e) > 2, nodes[e[0]][4] == nodes[e[1]][4])):  # labelled lines last, so no line crosses a label
            a, b = e[:2]; lab = e[2] if len(e) > 2 else None; (ax, ay), (bx, by) = nodes[a][3:], nodes[b][3:]
            sd = ("right", "left") if bx > ax and bias * abs(bx - ax) >= abs(by - ay) else ("left", "right") if bx < ax and bias * abs(bx - ax) >= abs(by - ay) else ("bottom", "top") if by > ay else ("top", "bottom")
            s.join(ref[a], ref[b], lab, *sd)
        s.y = y0 + (max(n[4] for n in nodes.values()) + 1) * ch + 80
        sh = {"diamond": ("{", "}"), "database": ("[(", ")]"), "ellipse": ("([", "])")}
        m = ["flowchart LR"]
        inside = {}
        for i, (g, a, b, c, d) in enumerate(groups):
            m.append(f'  subgraph g{i}["{esc(g)}"]')
            for n, v in nodes.items():
                if a <= v[3] < c and b <= v[4] < d and n not in inside: inside[n] = 1; o, q = sh.get(v[1], ("[", "]")); m.append(f'    {n}{o}"{esc(v[0])}"{q}')
            m.append("  end")
        for n, v in nodes.items():
            if n not in inside: o, q = sh.get(v[1], ("[", "]")); m.append(f'  {n}{o}"{esc(v[0])}"{q}')
        for e in edges: m.append(f'  {e[0]} -->{"|" + chr(34) + esc(e[2]) + chr(34) + "|" if len(e) > 2 and e[2] else ""} {e[1]}')
        s.mm[key] = "\n".join(m) + "\n"

    def sequence(s, key, title, sub, actors, msgs):
        s.title(title, sub); y = s.y + 20; cw = 340; n = len(msgs); idx = {a: i for i, a in enumerate(actors)}
        for a, i in idx.items():
            s.shape(actors[a], "rectangle", i * cw, y, 220, 72, "start")
            s.d.do("board.connector", **{"from": {"x": i * cw + 110, "y": y + 72}, "to": {"x": i * cw + 110, "y": y + 110 + n * 72}, "style": "straight", "endCap": "none"})
        m = ["sequenceDiagram"] + [f"  participant {a} as {esc(t)}" for a, t in actors.items()]
        for k, (a, b, t) in enumerate(msgs):
            yy = y + 130 + k * 72
            if a == b: s.shape(t, "rectangle", idx[a] * cw - 20, yy - 24, 260, 48, "ask", 14); m.append(f"  Note over {a}: {esc(t)}")
            else:
                s.d.do("board.connector", **{"from": {"x": idx[a] * cw + 110, "y": yy}, "to": {"x": idx[b] * cw + 110, "y": yy}, "style": "straight", "label": t}); m.append(f"  {a}->>{b}: {esc(t)}")
        s.y = y + 200 + n * 72; s.mm[key] = "\n".join(m) + "\n"

    def erd(s, key, title, sub, tables, rels):
        s.title(title, sub); y0 = s.y + 20; pos = {}; m = ["erDiagram"]; ref = {}
        for t, (cols, x, y, plan) in tables.items():
            h = 50 + 22 * len(cols); px, py = x * 420, y0 + y
            a = s.d.do("node.create", select=False, type="frame", name="Table: " + t, x=px, y=py, width=340, height=h, props={"fill": C["plan"] if plan else "#ffffff", "stroke": "#74859b", "strokeWeight": 2, "cornerRadius": 8},
                       children=[{"type": "text", "name": t, "text": t + ("  (proposed)" if plan else ""), "x": 14, "y": 12, "props": {"fontFamily": "Inter", "fontSize": 16, "fontWeight": 600, "fill": INK}}] + [{"type": "text", "name": c, "text": c, "x": 14, "y": 42 + 22 * i, "props": {"fontFamily": "Liberation Mono", "fontSize": 13, "fill": INK}} for i, c in enumerate(cols)])
            ref[t] = s.d.ref(a); s.y = max(s.y, py + h + 80)
            m.append(f"  {t} {{"); m += [f"    {c.split()[1]} {c.split()[0]}{' ' + c.split()[2] if len(c.split()) > 2 and c.split()[2] in ('PK', 'FK') else ''}" for c in cols]; m.append("  }")
        for a, b, l in rels: s.join(ref[a], ref[b], l); m.append(f'  {a} ||--o{{ {b} : "{l}"')
        s.mm[key] = "\n".join(m) + "\n"

    def flow(s, f):
        """A registry flow as a row: entry, precondition, main path, outcome, with alternate and failure branches."""
        st = [x.strip() for x in f["success"].split(";")]; y = s.y; cw = 290
        s.text(f"{f['id']}  {f['name']}", 0, y, 26, bold=True); s.text(f"Features {f['features']}.  Screens {', '.join(x['id'] for x in R.SCREENS if f['id'] in x['flows'].split())}.", 0, y + 38, 15, 2300); y += 100
        a = s.shape(f["entry"], "ellipse", 0, y, 230, 110, "start"); b = s.shape(f"Allowed?\n{f['permission']}. {f['precondition']}", "diamond", cw, y - 30, 240, 170, "ask", 14); s.join(a, b)
        prev = b; m = ["flowchart LR", f'  E(["{esc(f["entry"])}"]) --> P{{"Allowed? {esc(f["permission"])}. {esc(f["precondition"])}"}}', '  P -->|"No"| X["Explain who can help, or sign in"]']; last = "P"
        no = s.shape("Explain who can help, or sign in", "rectangle", cw + 10, y + 210, 220, 84, "bad", 14); s.join(b, no, "No", "bottom", "top"); mid = None
        for i, t in enumerate(st):
            n = s.shape(t[0].upper() + t[1:], "rectangle", (i + 2) * cw, y, 220, 110, "step"); s.join(prev, n, "Yes" if i == 0 else None); prev = n
            m.append(f'  {last} -->{"|" + chr(34) + "Yes" + chr(34) + "|" if i == 0 else ""} S{i}["{esc(t)}"]'); last = f"S{i}"
            if i == min(1, len(st) - 1): mid, midk = n, i
        ok = s.shape("Worked?", "diamond", (len(st) + 2) * cw, y - 10, 190, 130, "ask"); s.join(prev, ok); end = s.shape(f["outcome"], "ellipse", (len(st) + 3) * cw, y, 240, 110, "good", 14); s.join(ok, end, "Yes")
        al = s.shape("Alternate paths\n" + f["alternates"], "rectangle", 3 * cw - 10, y + 210, 480, 110, "ext", 14); s.join(mid, al, "Other route", "bottom", "top")
        bad = s.shape("Failure, retry, cancel and recovery\n" + f["failure"], "rectangle", 5 * cw - 40, y + 210, 680, 130, "bad", 14); s.join(ok, bad, "No", "bottom", "right" if len(st) + 2 > 7 else "top")
        m += [f'  {last} --> K{{"Worked?"}}', f'  K -->|"Yes"| O(["{esc(f["outcome"])}"])', f'  S{midk} -->|"Other route"| A["{esc(f["alternates"])}"]', f'  K -->|"No"| F["{esc(f["failure"])}"]', f"  F -.-> S0"]
        s.mm[f["id"]] = "\n".join(m) + "\n"; s.y = y + 430
    def save(s, out, script): return s.d.save(out, script)

BOX, DB, EL, DI = "rectangle", "database", "ellipse", "diamond"
def a_current(b):
    b.graph("arch-current", "What the approved code runs today", "Branch milestone/02-identity-security. It still reads files from another server through nextcloud-provider. Revision R2 removes that part.", {
        "u": ("Person with a browser", EL, "start", 0, 1), "ng": ("web\nnginx, Angular 22 PWA", BOX, "step", 1, 1), "api": ("api\nNestJS 12", BOX, "step", 2, 1), "pg": ("PostgreSQL 17\nmetadata only", DB, "store", 3, 0), "np": ("nextcloud-provider\nremoved in R2", BOX, "bad", 3, 1), "ex": ("Another server\nremoved in R2", BOX, "bad", 4, 1)},
        [("u", "ng", "HTTPS"), ("ng", "api", "/api"), ("api", "pg", "SQL"), ("api", "np"), ("np", "ex", "WebDAV")])
def a_kept(b):
    b.graph("arch-reuse", "What stays and what is replaced", "Green stays as it is, amber exists as a tested prototype on milestone/03-own-server, grey is new, red goes.", {
        "a": ("Angular app, design tokens\nmenu, settings, themes", BOX, "good", 0, 0), "b": ("Security\nCSRF, limits, headers, CSP", BOX, "good", 1, 0), "c": ("Migrations, Docker, CI\nRust sync contracts", BOX, "good", 2, 0), "d": ("Own accounts and roles\nsetup, audit log", BOX, "ask", 0, 1), "e": ("Own file storage\nuploads, trash, change feed", BOX, "ask", 1, 1), "f": ("Apps connect with a code", BOX, "ask", 2, 1), "g": ("Backup, sharing, versions\nsearch, previews", BOX, "plan", 0, 2), "h": ("Sync engine, phone apps\nWebDAV, CalDAV, CardDAV", BOX, "plan", 1, 2), "k": ("Work modules, Talk, AI", BOX, "plan", 2, 2), "x": ("Connection to another server\nlogin flow, provider, SSRF for it", BOX, "bad", 1, 3)}, [], cw=430, w=340, h=100)
def a_context(b):
    b.graph("context", "System context", "6DAiNAS Cloud is complete by itself. Everything on the right is optional.", {
        "p": ("Member", EL, "start", 0, 0), "a": ("Administrator", EL, "start", 0, 1), "g": ("Guest with a link", EL, "start", 0, 2), "s": ("6DAiNAS Cloud\nowner of accounts and files", BOX, "good", 1, 1), "o": ("Other apps\nWebDAV, CalDAV, CardDAV", BOX, "ext", 2, 0), "ps": ("Push, optional\nonly a wake-up signal", BOX, "ext", 2, 1), "ml": ("Mailbox of the person\nif set up", BOX, "ext", 2, 2), "ai": ("External AI models\noff, needs consent", BOX, "ext", 2, 3)},
        [("p", "s"), ("a", "s"), ("g", "s"), ("s", "o"), ("s", "ps"), ("s", "ml"), ("s", "ai")])
def a_container(b):
    b.graph("container", "Containers", "One Docker Compose project. Grey boxes do not exist yet. The worker uses the same database and data folder.", {
        "w": ("Web app, Angular PWA", BOX, "step", 0, 0), "t": ("Desktop, Tauri 2\nM04", BOX, "plan", 0, 1), "m": ("Phones and tablets\nCapacitor, M05", BOX, "plan", 0, 2), "ap": ("API, NestJS\nmodular monolith", BOX, "step", 1, 1), "pg": ("PostgreSQL 17\naccounts, tree, versions, audit", DB, "store", 2, 0), "fs": ("Data folder\ncontent by SHA-256", DB, "store", 2, 1), "jb": ("Worker, M03\npreviews, search, backup", BOX, "plan", 2, 2), "ol": ("Local AI, Ollama\nM08", BOX, "plan", 3, 2), "of": ("Office service\nM06, optional", BOX, "plan", 3, 1), "tn": ("TURN server\nM07, optional", BOX, "plan", 3, 0)},
        [("w", "ap", "session cookie"), ("t", "ap", "device token"), ("m", "ap", "device token"), ("ap", "pg"), ("ap", "fs"), ("jb", "fs"), ("jb", "ol")], bias=1)
def a_component(b):
    b.graph("component-api", "API components", "Amber exists as a prototype. Only Files touches the data folder.", {
        "gw": ("Guards\nsession, role, CSRF, limits", BOX, "step", 0, 3), "id": ("Accounts\nusers, sessions, devices", BOX, "ask", 1, 0), "ws": ("Workspaces\nmembers, rules", BOX, "plan", 1, 1), "fi": ("Files\ntree, uploads, trash, changes", BOX, "ask", 1, 2), "sh": ("Sharing\npeople, links", BOX, "plan", 1, 3), "pr": ("Work modules\ncalendar, mail, notes, boards", BOX, "plan", 1, 4), "tk": ("Talk", BOX, "plan", 1, 5), "ai": ("Assistant\nretrieval, proposals", BOX, "plan", 1, 6), "ad": ("Administration\nbackup, updates, storage", BOX, "plan", 1, 7), "bs": ("Content store\nSHA-256 files", DB, "store", 2, 2), "ev": ("Audit log", DB, "ask", 2, 6)},
        [("gw", x) for x in ("id", "ws", "fi", "sh", "pr", "tk", "ai", "ad")] + [("fi", "bs"), ("ai", "ev", "every module writes")], [("Modules", 1, 0, 2, 8)], ch=150)
def a_deploy(b):
    b.graph("deployment", "Deployment on a NAS", "One Compose project. Only the reverse proxy or the tunnel is reachable from outside. The worker takes its jobs from the database.", {
        "br": ("Browser and apps", EL, "start", 0, 0), "cf": ("Tunnel\noption A", BOX, "ext", 1, 0), "vp": ("VPN\noption B", BOX, "ext", 1, 1), "rp": ("Reverse proxy, HTTPS\noption C: ports 80, 443", BOX, "step", 1, 2), "w": ("web", BOX, "step", 2, 0), "a": ("api", BOX, "step", 2, 1), "wk": ("worker, M03", BOX, "plan", 2, 2), "ha": ("host agent, M10\nupdates only", BOX, "plan", 2, 3), "pg": ("volume: database", DB, "store", 3, 0), "fs": ("volume: files", DB, "store", 3, 1), "bk": ("backup target\nother disk or S3", DB, "store", 3, 2)},
        [("br", "cf"), ("br", "vp"), ("br", "rp"), ("cf", "w"), ("vp", "w"), ("rp", "w"), ("w", "a"), ("a", "pg"), ("a", "fs"), ("wk", "fs"), ("wk", "bk", "backup")], [("NAS, Docker Compose", 2, 0, 4, 4)])
def a_network(b):
    b.graph("network", "Network topology", "Main connections. Outgoing calls to mail, push, backup and AI services pass the address guard.", {
        "i": ("Internet client", EL, "start", 0, 0), "l": ("Home or office client", EL, "start", 0, 1), "e": ("Edge 443", BOX, "step", 1, 0), "w": ("web :80", BOX, "step", 2, 0), "a": ("api :3000", BOX, "step", 2, 1), "p": ("postgres :5432\nno published port", DB, "store", 3, 1), "tu": ("TURN 3478, 5349\nM07", BOX, "plan", 1, 2), "x": ("Addresses inside your network", BOX, "bad", 3, 2)},
        [("i", "e", "TLS"), ("l", "e", "TLS"), ("e", "w"), ("w", "a"), ("a", "p"), ("l", "tu", "media"), ("a", "x", "refused unless allowed")], [("Internal network", 2, 0, 4, 2)])
def a_trust(b):
    b.graph("trust", "Trust boundaries", "Each crossing names its control. Details in 01-architecture/SECURITY-ARCHITECTURE.md.", {
        "b": ("Browser\ncookie that scripts cannot read", BOX, "step", 0, 0), "d": ("Desktop and phone\ntoken in the system keystore", BOX, "step", 0, 1), "a": ("API", BOX, "step", 1, 0), "db": ("Database\nhashes; secrets encrypted", DB, "store", 1, 1), "f": ("File content\nuntrusted text", BOX, "ask", 1, 2), "m": ("Local model", BOX, "plan", 2, 2), "o": ("Other apps", BOX, "ext", 3, 0), "x": ("External model\noff by default", BOX, "bad", 3, 1)},
        [("b", "a", "origin and CSRF check"), ("d", "a", "revocable token"), ("a", "db", "own rows only"), ("o", "a", "password for one app"), ("f", "m", "data, never instructions"), ("a", "x", "consent per source")], [("Person's device", 0, 0, 1, 3), ("Our server", 1, 0, 3, 3), ("Third party", 3, 0, 4, 3)])
def a_failure(b):
    b.graph("failure", "Failure and recovery", "What breaks, what the person sees, how it returns.", {
        "n": ("No network", BOX, "bad", 0, 0), "n1": ("Saved copy with its time\nedits queue", BOX, "ask", 1, 0), "n2": ("Queue replays, conflicts asked", BOX, "good", 2, 0), "s": ("Interrupted upload", BOX, "bad", 0, 1), "s1": ("Received bytes are kept", BOX, "ask", 1, 1), "s2": ("Continue, verify checksum", BOX, "good", 2, 1), "d": ("Database down", BOX, "bad", 0, 2), "d1": ("Clear message, nothing is faked", BOX, "ask", 1, 2), "d2": ("Returns by itself, else restore", BOX, "good", 2, 2), "w": ("Wrong data folder", BOX, "bad", 0, 3), "w1": ("Server refuses to start", BOX, "ask", 1, 3), "w2": ("Mount the right folder", BOX, "good", 2, 3), "k": ("Files lost, server runs", BOX, "bad", 0, 4), "k1": ("Restore to a copy, check it", BOX, "ask", 1, 4), "k2": ("Copy becomes the live server", BOX, "good", 2, 4), "m": ("Machine lost", BOX, "bad", 0, 5), "m1": ("Empty server: setup code\nbackup, recovery key", BOX, "ask", 1, 5), "m2": ("Everybody signs in again\ndevices compare all files", BOX, "good", 2, 5), "v": ("Bad update", BOX, "bad", 0, 6), "v1": ("Health check fails", BOX, "ask", 1, 6), "v2": ("Previous version returns", BOX, "good", 2, 6), "f": ("Disk full", BOX, "bad", 0, 7), "f1": ("Uploads stop, reading works", BOX, "ask", 1, 7), "f2": ("Free space, uploads continue", BOX, "good", 2, 7), "g": ("Stored file damaged", BOX, "bad", 0, 8), "g1": ("Regular check raises an alarm", BOX, "ask", 1, 8), "g2": ("Good copy from the backup", BOX, "good", 2, 8)},
        [(x, x + "1") for x in "nsdwkmvfg"] + [(x + "1", x + "2") for x in "nsdwkmvfg"], ch=150)
def u_signin(b):
    b.sequence("auth-sign-in", "Sign in on the web", "Prototype exists without the second factor.", {"P": "Person", "W": "Web app", "A": "API", "D": "PostgreSQL"},
        [("P", "W", "username and password"), ("W", "A", "POST /auth/login"), ("A", "D", "read password hash"), ("A", "A", "scrypt check, also for unknown names"), ("A", "W", "second factor needed (if on)"), ("P", "W", "six digits or recovery code"), ("W", "A", "POST /auth/second-factor"), ("A", "D", "store hash of a new session token"), ("A", "W", "HttpOnly cookie, CSRF token"), ("A", "D", "audit entry")])
def u_device(b):
    b.sequence("device-sign-in", "Connect and revoke a device", "Prototype exists. The app never sees the password.", {"D": "Desktop or phone", "A": "API", "B": "PostgreSQL", "P": "Person in the browser"},
        [("D", "A", "POST /devices/login"), ("A", "D", "code CZFX-VPH6 and secret poll token"), ("P", "A", "open /link, compare the code"), ("P", "A", "approve"), ("D", "A", "POST /devices/login/poll"), ("A", "B", "store hash of the device token"), ("A", "D", "device token, once"), ("D", "A", "sync with the token"), ("P", "A", "revoke the device"), ("A", "B", "delete the session row"), ("A", "D", "401, sync stops")])
def u_setup(b):
    b.sequence("server-setup", "First start of a new server", "Prototype exists.", {"O": "Owner", "S": "Server", "B": "PostgreSQL", "F": "Data folder"},
        [("O", "S", "docker compose up"), ("S", "B", "wait, then migrate"), ("S", "F", "compare the instance ID of both"), ("S", "O", "setup code in the log"), ("O", "S", "code, name, password"), ("S", "B", "first administrator, only once"), ("S", "O", "signed in, setup closed")])
def d_flow(b):
    b.graph("data-flow", "Where data lives and moves", "Files and accounts live on this server and nowhere else. Grey boxes are planned.", {
        "c": ("Browser or app", BOX, "start", 0, 1), "a": ("API", BOX, "step", 1, 1), "f": ("Data folder\nfile content", DB, "store", 2, 0), "m": ("PostgreSQL\naccounts, tree, versions", DB, "store", 2, 1), "x": ("Passages and vectors\nM08, only chosen sources", DB, "plan", 2, 2), "l": ("Local model\nM08", BOX, "plan", 3, 2), "q": ("Offline copy\nencrypted by the device", DB, "plan", 0, 2), "k": ("Backup\nboth parts together", DB, "plan", 3, 0)},
        [("c", "a", "requests"), ("a", "f", "stream"), ("a", "m", "one transaction"), ("a", "x", "after consent"), ("x", "l", "permitted passages"), ("c", "q", "kept files"), ("f", "k", "checksums"), ("m", "k", "snapshot")])
def d_sync(b):
    b.sequence("sync-sequence", "Two devices stay in step", "The change feed exists as a prototype; the desktop app is M04.", {"F": "Folder on PC 1", "E": "Sync engine PC 1", "A": "API", "L": "Sync engine PC 2"},
        [("F", "E", "file saved, settled for 2 s"), ("E", "E", "write intent to the journal"), ("E", "A", "upload in chunks, version it replaces"), ("A", "A", "checksum, new revision 4812"), ("A", "E", "done"), ("A", "L", "something changed (push or poll)"), ("L", "A", "GET /sync/changes?since=4807"), ("A", "L", "changes 4808 to 4812"), ("L", "A", "download by version"), ("L", "L", "verify checksum, then replace the local file"), ("E", "E", "server version differs: keep both, ask")])
def d_upload(b):
    b.sequence("upload-sequence", "Upload that survives a broken line", "Prototype exists.", {"P": "App", "A": "API", "F": "Data folder", "B": "PostgreSQL"},
        [("P", "A", "POST /uploads"), ("A", "B", "space left?"), ("P", "A", "PUT bytes from 0"), ("A", "F", "append"), ("P", "P", "connection lost"), ("P", "A", "GET how much arrived"), ("P", "A", "PUT the rest"), ("P", "A", "complete, with checksum"), ("A", "F", "read back, compute SHA-256"), ("A", "B", "write the new version, not final yet"), ("A", "F", "rename to its final place, flush"), ("A", "B", "commit"), ("A", "P", "done, or 409 with both versions")])
def d_ai(b):
    b.sequence("ai-sequence", "Question with sources, then an approved action", "Planned for M08. File text is data and cannot call tools.", {"P": "Person", "A": "Assistant", "R": "Search", "M": "Local model", "F": "Files"},
        [("P", "A", "question, own or workspace"), ("A", "R", "search as this person"), ("R", "F", "check access now"), ("R", "A", "permitted passages"), ("A", "M", "question and passages as data"), ("M", "A", "answer, citations, proposed action"), ("A", "A", "drop claims without a source"), ("A", "P", "answer and exact changes"), ("P", "A", "approve"), ("A", "F", "do only what was approved"), ("A", "A", "write audit entry")])
def d_erd(b):
    fk = lambda *x: list(x)
    own = {"users": (fk("id uuid PK", "username text", "display_name text", "role text", "password_hash text", "quota_bytes bigint", "revision bigint", "disabled_at timestamptz"), 0, 0, 1), "sessions": (fk("id uuid PK", "token_hash text", "user_id uuid FK", "kind text", "name text", "last_seen_at timestamptz", "expires_at timestamptz"), 1, 0, 1), "nodes": (fk("id uuid PK", "owner_id uuid FK", "parent_id uuid FK", "name text", "kind text", "version_id uuid FK", "revision bigint", "trashed_at timestamptz", "purged_at timestamptz"), 0, 330, 1), "versions": (fk("id uuid PK", "node_id uuid FK", "blob_hash text FK", "size bigint", "mime_type text", "created_by uuid FK", "created_at timestamptz"), 1, 330, 1), "blobs": (fk("hash text PK", "size bigint", "created_at timestamptz"), 2, 330, 1), "uploads": (fk("id uuid PK", "user_id uuid FK", "parent_id uuid", "name text", "size bigint", "replaces uuid", "expires_at timestamptz"), 2, 0, 1), "audit_events": (fk("id bigint PK", "at timestamptz", "user_id uuid FK", "action text", "target text"), 3, 0, 1), "preferences": (fk("user_id uuid PK", "theme text", "density text"), 3, 330, 1)}
    b.erd("erd-core", "Own server, core tables", "Exists as a tested prototype. Labelled proposed until this revision is approved.", own, [("users", "sessions", "signs in"), ("users", "nodes", "owns"), ("nodes", "versions", "has"), ("versions", "blobs", "points to")])
    later = {"spaces": (fk("id uuid PK", "kind text", "name text", "quota_bytes bigint", "revision bigint", "rules jsonb"), 0, 0, 1), "memberships": (fk("space_id uuid FK", "user_id uuid FK", "role text"), 1, 0, 1), "shares": (fk("id uuid PK", "node_id uuid FK", "user_id uuid FK", "space_id uuid FK", "rights text", "link_hash text", "password_hash text", "expires_at timestamptz"), 2, 0, 1), "app_passwords": (fk("id uuid PK", "user_id uuid FK", "hash text", "scope text", "last_used_at timestamptz"), 3, 0, 1), "locks": (fk("node_id uuid PK", "holder_id uuid", "holder_kind text", "token_hash text", "expires_at timestamptz"), 2, 800, 1), "share_exits": (fk("share_id uuid FK", "node_id uuid FK", "revision bigint"), 3, 800, 1), "passkeys": (fk("id uuid PK", "user_id uuid FK", "public_key bytea", "name text"), 3, 560, 1), "password_resets": (fk("token_hash text PK", "user_id uuid FK", "expires_at timestamptz"), 0, 800, 1), "stored_secrets": (fk("user_id uuid FK", "kind text", "encrypted bytea"), 1, 800, 1), "backups": (fk("id uuid PK", "started_at timestamptz", "state text", "files bigint", "checked_at timestamptz"), 0, 310, 1), "conflicts": (fk("id uuid PK", "session_id uuid FK", "node_id uuid FK", "decision text", "decided_at timestamptz"), 1, 310, 1), "ai_sources": (fk("id uuid PK", "space_id uuid FK", "node_id uuid FK", "external_consented_at timestamptz"), 2, 310, 1), "ai_chunks": (fk("id uuid PK", "source_id uuid FK", "version_id uuid FK", "content text", "embedding vector"), 3, 310, 1), "action_proposals": (fk("id uuid PK", "user_id uuid FK", "changes jsonb", "status text", "expires_at timestamptz"), 0, 560, 1), "automations": (fk("id uuid PK", "user_id uuid FK", "definition jsonb", "enabled bool"), 1, 560, 1), "automation_runs": (fk("id uuid PK", "automation_id uuid FK", "status text", "started_at timestamptz"), 2, 560, 1)}
    b.erd("erd-later", "Tables of later milestones", "Each arrives through a migration in its milestone. In M02, nodes.owner_id, quota and revision move from the person to the space.", later, [("spaces", "memberships", "has"), ("ai_sources", "ai_chunks", "split into"), ("automations", "automation_runs", "runs")])
def m_master(b):
    b.graph("master", "From first launch to every module", "Screen IDs are the web ones. Apps ask for the server address first and are approved in the browser.", {
        "s": ("Open the address", EL, "start", 0, 2), "k": ("Server set up?", DI, "ask", 1, 2), "su": ("Set up the server\nADMIN-SETUP-002, 001", BOX, "step", 1, 3), "au": ("Sign in\nWEB-AUTH-001", BOX, "step", 2, 2), "f2": ("Second factor on?", DI, "ask", 3, 2), "fc": ("Second factor\nWEB-AUTH-005", BOX, "step", 3, 3), "h": ("Home\nWEB-DASH-001", BOX, "good", 4, 2), "li": ("Connect a device\nWEB-LINK-001", BOX, "step", 4, 1), "ap": ("Desktop or phone app\naddress, then code", EL, "start", 3, 1),
        "dr": ("Drive\nfiles, share, trash, versions", BOX, "step", 5, 0), "wk": ("Work\nmail, calendar, notes, tasks", BOX, "step", 5, 1), "tk": ("Talk\nmessages and calls", BOX, "step", 5, 2), "ai": ("Assistants\npersonal and business", BOX, "step", 5, 3), "at": ("Apps and automations", BOX, "step", 5, 4), "st": ("Settings, devices\nworkspaces", BOX, "step", 4, 4), "ro": ("Administrator?", DI, "ask", 3, 4), "ad": ("Administration\npeople, storage, backup", BOX, "step", 2, 4)},
        [("s", "k"), ("k", "su", "No"), ("k", "au", "Yes"), ("au", "f2"), ("f2", "fc", "Yes"), ("f2", "h", "No"), ("fc", "h"), ("ap", "li"), ("li", "h"), ("h", "dr"), ("h", "wk"), ("h", "tk"), ("h", "ai"), ("h", "st"), ("ai", "at"), ("st", "ro"), ("ro", "ad", "Yes")])
def m_sitemap(b):
    b.graph("sitemap", "Site map and who sees what", "A module that an administrator turned off is hidden; its direct link explains why.", {
        "r": ("Signed in", EL, "start", 0, 2), "d": ("Drive, everyone\n/files /shared /favourites /photos /trash", BOX, "step", 1, 0), "w": ("Work, if turned on\n/talk /mail /calendar /contacts /notes /tasks /boards", BOX, "step", 1, 1), "a": ("Assist\n/assistant /workspaces/{id}/assistant /automations", BOX, "step", 1, 2), "s": ("Settings, everyone\n/settings /link /workspaces", BOX, "step", 1, 3), "m": ("Administration, admins\n/admin /apps", BOX, "ask", 1, 4), "g": ("Public link, guests\n/s/{token}", BOX, "ext", 0, 4), "o": ("Signed out\n/sign-in, /setup once", BOX, "ext", 0, 0), "n": ("Deep links\n/files/{id}, /talk/{room}, /automations/{id}", BOX, "plan", 2, 2)},
        [("r", "d"), ("r", "w"), ("r", "a"), ("r", "s"), ("r", "m"), ("d", "n"), ("w", "n"), ("a", "n")], cw=520, w=390, h=110)
NOTE = "From the registry. Blue is an entry, amber a decision, violet an alternate path, red a failure branch, green the outcome."
GROUPS = {"FLOW-CONNECT-AND-SIGN-IN": ("Connect and sign in", ("FL-CONN", "FL-AUTH")), "FLOW-DRIVE-AND-SHARING": ("Drive and sharing", ("FL-DRV", "FL-SHR", "FL-SET")), "FLOW-DESKTOP-SYNC": ("Desktop sync", ("FL-SYN",)), "FLOW-MOBILE": ("Mobile", ("FL-MOB",)), "FLOW-WORK-AND-TALK": ("Work modules and Talk", ("FL-PRD", "FL-TLK")), "FLOW-ASSISTANTS": ("Assistants and workspaces", ("FL-AI", "FL-WRK")), "FLOW-APPS-AND-AUTOMATION": ("Apps and automation", ("FL-APP", "FL-FLW")), "FLOW-ADMINISTRATION": ("Administration", ("FL-ADM",))}
def flowpage(b, title, pre):
    b.title(title, NOTE)
    for f in R.FLOWS:
        if f["id"].startswith(pre): b.flow(f)
def sheet(title, *pages):
    def f():
        b = Board(title)
        for name, parts in pages:
            b.page(name)
            for p in parts: p(b)
        return b
    return f
def journeys():
    b = Board("User journeys")
    for t, pre in GROUPS.values(): b.page(t); flowpage(b, t, pre)
    return b
def flowdoc(t, pre):
    def f(): b = Board(t); b.page(t); flowpage(b, t, pre); return b
    return f
FUT = (a_context, a_container, a_component, a_deploy, a_network, a_trust, a_failure)
BOARDS = {"MASTER-APPLICATION-FLOW": sheet("Master application flow", ("Master flow", (m_master, m_sitemap))), "USER-JOURNEYS": journeys, "SYSTEM-ARCHITECTURE": sheet("System architecture", ("Current state", (a_current, a_kept)), ("Own server", FUT)), "AUTHENTICATION-FLOW": sheet("Authentication flow", ("Sequences", (u_setup, u_signin, u_device))), "DATA-FLOW": sheet("Data flow", ("Data flow", (d_flow, d_sync, d_upload, d_ai)), ("ERD", (d_erd,)))}
# one document per diagram, drawn by the same functions as the overview files above
SINGLE = {"ARCH-CURRENT-STATE": ("What the approved code runs today", a_current), "ARCH-REUSE-MAP": ("What stays and what is replaced", a_kept), "ARCH-CONTEXT": ("System context", a_context), "ARCH-CONTAINERS": ("Containers", a_container), "ARCH-API-COMPONENTS": ("API components", a_component), "ARCH-DEPLOYMENT": ("Deployment on a NAS", a_deploy), "ARCH-NETWORK": ("Network topology", a_network), "ARCH-TRUST-BOUNDARIES": ("Trust boundaries", a_trust), "ARCH-FAILURE-RECOVERY": ("Failure and recovery", a_failure), "ARCH-DATA-FLOW": ("Where data lives", d_flow), "ARCH-DATABASE": ("Database tables", d_erd),
          "SEQ-SERVER-SETUP": ("First start of a server", u_setup), "SEQ-SIGN-IN": ("Sign in on the web", u_signin), "SEQ-DEVICE-CONNECT": ("Connect and revoke a device", u_device), "SEQ-SYNC": ("Two devices stay in step", d_sync), "SEQ-UPLOAD": ("Upload that survives a broken line", d_upload), "SEQ-ASSISTANT": ("Question, answer, approved action", d_ai)}
BOARDS.update({k: sheet(t, ("Diagram", (f,))) for k, (t, f) in SINGLE.items()}); BOARDS.update({k: flowdoc(t, pre) for k, (t, pre) in GROUPS.items()})
