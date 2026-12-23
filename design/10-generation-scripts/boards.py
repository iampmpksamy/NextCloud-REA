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
def architecture():
    b = Board("System architecture"); b.page("Current state")
    b.graph("arch-current", "What runs today", "Observed in docker-compose.yml, infrastructure/docker/nginx.conf and apps/api on commit 1163b70. Staging only, published on loopback.", {
        "u": ("Person with a browser", EL, "start", 0, 1), "ng": ("web container\nnginx, Angular 22 PWA", BOX, "step", 1, 1), "api": ("api container\nNestJS 12, port 3000", BOX, "step", 2, 1), "pg": ("postgres container\nPostgreSQL 17, metadata only", DB, "store", 3, 0), "nc": ("nextcloud-staging container\nNextcloud 30", BOX, "ext", 3, 1), "ex": ("A server the person names\nNextcloud 35.x or compatible", BOX, "ext", 3, 2)},
        [("u", "ng", "HTTP on 127.0.0.1"), ("ng", "api", "/api proxy"), ("api", "pg", "SQL"), ("api", "nc", "OCS, WebDAV"), ("api", "ex", "HTTPS, SSRF guard")], [("Compose network dainas_internal", 1, 0, 4, 2)])
    b.graph("component-api-current", "API components today", "Class names from apps/api/src. FilesService is read only.", {
        "g": ("SessionGuard\ncookie check", BOX, "step", 0, 1), "d": ("DiscoveryService\nstatus and capabilities", BOX, "step", 1, 0), "a": ("AuthService\nlogin flow v2, app password", BOX, "step", 1, 1), "f": ("FilesService\nlist and details", BOX, "step", 1, 2), "p": ("Preferences, System", BOX, "step", 1, 3), "np": ("nextcloud-provider package\nWebDAV and OCS client", BOX, "step", 2, 1), "m": ("MetadataStoreService", BOX, "step", 2, 3), "db": ("PostgreSQL", DB, "store", 3, 3), "up": ("Upstream server", BOX, "ext", 3, 1)},
        [("g", "a"), ("g", "f"), ("g", "p"), ("d", "np"), ("a", "np"), ("f", "np"), ("a", "m"), ("p", "m"), ("np", "up"), ("m", "db")])
    b.page("Future state")
    b.graph("context", "System context", "Who and what the product touches once every milestone is delivered.", {
        "p": ("Member", EL, "start", 0, 0), "a": ("Administrator", EL, "start", 0, 1), "g": ("Guest with a link", EL, "start", 0, 2), "s": ("6DAiNAS Cloud", BOX, "good", 1, 1), "n": ("Nextcloud-compatible server\nowner of files", BOX, "ext", 2, 0), "ps": ("Push services\nAPNs, FCM, UnifiedPush", BOX, "ext", 2, 1), "ai": ("External model providers\noff by default", BOX, "ext", 2, 2), "of": ("Office backend\nCollabora or ONLYOFFICE", BOX, "ext", 2, 3)},
        [("p", "s"), ("a", "s"), ("g", "s"), ("s", "n", "OCS, DAV"), ("s", "ps", "no file names"), ("s", "ai", "after consent"), ("s", "of", "WOPI")])
    b.graph("container", "Containers", "Preserves ADR-001 to ADR-010. Grey boxes do not exist yet; the milestone that adds them is named.", {
        "w": ("Angular PWA", BOX, "step", 0, 0), "m": ("Capacitor mobile\nand native plug-ins, M05", BOX, "plan", 0, 1), "ol": ("Ollama, M08", BOX, "plan", 1, 0), "ap": ("NestJS API\nmodular monolith", BOX, "step", 1, 1), "np": ("nextcloud-provider\npackage", BOX, "step", 2, 0), "pg": ("PostgreSQL 17\npgvector from M08", DB, "store", 2, 1), "rd": ("Redis and BullMQ\nM08, when jobs need it", DB, "plan", 2, 2), "nc": ("Upstream server", BOX, "ext", 3, 0),
        "t": ("Tauri 2 desktop, M04", BOX, "plan", 0, 3), "se": ("Rust sync-engine, M04", BOX, "plan", 1, 3), "sq": ("SQLite journal, M04", DB, "plan", 1, 4), "n2": ("Upstream server\nthe same one", BOX, "ext", 2, 3)},
        [("w", "ap"), ("m", "ap"), ("t", "ap", "device token"), ("ap", "ol", "AI gateway"), ("ap", "np"), ("ap", "pg"), ("ap", "rd"), ("np", "nc", "OCS, WebDAV"), ("t", "se", "Tauri IPC"), ("se", "sq"), ("se", "n2", "WebDAV, own app password")], bias=1)
    b.graph("component-api-future", "API components, planned", "Each module owns its routes, permissions and tests. Only the provider calls the upstream server.", {
        "gw": ("Guards\nsession, role, rate limit", BOX, "step", 0, 3), "id": ("Identity\naccounts, devices, roles", BOX, "plan", 1, 0), "dr": ("Drive\nfiles, shares, versions, trash", BOX, "plan", 1, 1), "pr": ("Productivity\nDAV, mail, boards", BOX, "plan", 1, 2), "tk": ("Talk\nrooms, signalling proxy", BOX, "plan", 1, 3), "ai": ("AI gateway\nretrieval, proposals", BOX, "plan", 1, 4), "ax": ("Apps and automation", BOX, "plan", 1, 5), "ad": ("Administration", BOX, "plan", 1, 6), "pv": ("Provider interface", BOX, "step", 2, 1), "ev": ("Audit and events", BOX, "plan", 2, 5)},
        [("gw", x) for x in ("id", "dr", "pr", "tk", "ai", "ax", "ad")] + [("dr", "pv", "upstream calls, all"), ("ax", "ev", "audit entries, all")], [("Modules", 1, 0, 2, 7)], ch=160)
    b.graph("deployment", "Deployment on a NAS", "One Compose project. Only the reverse proxy or the tunnel is reachable from outside.", {
        "br": ("Browser and apps", EL, "start", 0, 0), "cf": ("Cloudflare Tunnel\noption A", BOX, "ext", 1, 0), "vp": ("VPN\noption B", BOX, "ext", 1, 1), "rp": ("Reverse proxy, HTTPS\noption C: ports 80, 443", BOX, "step", 1, 2), "w": ("web", BOX, "step", 2, 0), "a": ("api", BOX, "step", 2, 1), "ha": ("host agent, M10", BOX, "plan", 2, 2), "wk": ("worker, M08", BOX, "plan", 3, 3), "pg": ("postgres volume", DB, "store", 3, 0), "nc": ("nextcloud", BOX, "ext", 3, 1), "bk": ("backup target\nother disk or S3", DB, "store", 3, 2)},
        [("br", "cf"), ("br", "vp"), ("br", "rp"), ("cf", "w"), ("vp", "w"), ("rp", "w"), ("w", "a"), ("a", "pg"), ("a", "nc"), ("a", "ha"), ("a", "wk", "jobs"), ("ha", "bk", "backup")], [("NAS, Docker Compose", 2, 0, 4, 4)])
    b.graph("network", "Network topology", "Direction of every allowed connection. Anything not drawn is refused.", {
        "i": ("Internet client", EL, "start", 0, 0), "l": ("Home or office client", EL, "start", 0, 1), "e": ("Edge 443", BOX, "step", 1, 0), "w": ("web :80", BOX, "step", 2, 0), "a": ("api :3000", BOX, "step", 2, 1), "p": ("postgres :5432\nno published port", DB, "store", 3, 1), "n": ("nextcloud :80", BOX, "ext", 3, 0), "tu": ("TURN 3478, 5349\nM07", BOX, "plan", 1, 2), "x": ("Private and metadata ranges", BOX, "bad", 3, 2)},
        [("i", "e", "TLS"), ("l", "e", "TLS"), ("e", "w"), ("w", "a"), ("a", "p"), ("a", "n"), ("l", "tu", "media"), ("a", "x", "blocked unless allowed")], [("Internal network", 2, 0, 4, 2)])
    b.graph("trust", "Trust boundaries", "Each crossing names its control. CSP, CSRF token and rate limits are not in the code yet; they are proposed for M02. The desktop also syncs with the upstream server directly, with its own app password (ADR-014). Details in 01-architecture/SECURITY-ARCHITECTURE.md.", {
        "b": ("Browser\nno upstream token", BOX, "step", 0, 0), "d": ("Desktop and mobile\nsystem keystore", BOX, "step", 0, 1), "a": ("API", BOX, "step", 1, 0), "db": ("Metadata\nsecret encrypted, AES-256-GCM", DB, "store", 1, 1), "u": ("Upstream server", BOX, "ext", 3, 0), "m": ("Local model", BOX, "plan", 2, 2), "x": ("External model", BOX, "bad", 3, 2), "f": ("File content\nuntrusted text", BOX, "ask", 1, 2)},
        [("b", "a", "HttpOnly cookie today"), ("d", "a", "device token"), ("a", "db", "scoped by account"), ("a", "u", "TLS, SSRF guard"), ("f", "m", "data, never instructions"), ("m", "x", "consent and redaction")], [("Person's device", 0, 0, 1, 3), ("Our server", 1, 0, 3, 3), ("Third party", 3, 0, 4, 3)])
    b.graph("failure", "Failure and recovery", "What breaks, what the person sees, how it returns.", {
        "n": ("No network", BOX, "bad", 0, 0), "n1": ("Saved copy with its time\nedits queue", BOX, "ask", 1, 0), "n2": ("Queue replays, conflicts asked", BOX, "good", 2, 0), "u": ("Upstream down or in maintenance", BOX, "bad", 0, 1), "u1": ("Named state, retry with backoff", BOX, "ask", 1, 1), "u2": ("Resumes when status is good", BOX, "good", 2, 1), "d": ("Database down", BOX, "bad", 0, 2), "d1": ("Health fails, no sign-in", BOX, "ask", 1, 2), "d2": ("Restart, else restore backup", BOX, "good", 2, 2), "s": ("Interrupted transfer", BOX, "bad", 0, 3), "s1": ("Finished chunks kept", BOX, "ask", 1, 3), "s2": ("Resume, verify checksum", BOX, "good", 2, 3), "v": ("Bad update", BOX, "bad", 0, 4), "v1": ("Health check fails", BOX, "ask", 1, 4), "v2": ("Roll back to backup", BOX, "good", 2, 4)},
        [(x, x + "1") for x in "nudsv"] + [(x + "1", x + "2") for x in "nudsv"], ch=150)
    return b
def auth():
    b = Board("Authentication flow"); b.page("Sequences")
    b.sequence("auth-login-flow", "Browser sign-in, Login Flow v2", "Implemented on web in v0.1.0. Native apps use the same steps under /devices; see the next sequence.", {"P": "Person", "W": "App", "A": "6DAiNAS API", "D": "PostgreSQL", "U": "Their server"},
        [("P", "W", "Continue to sign in"), ("W", "A", "POST /auth/login-flow/start"), ("A", "U", "POST /index.php/login/v2"), ("U", "A", "login URL, poll endpoint, poll token"), ("A", "D", "save pending flow"), ("A", "W", "flow id and login URL only"), ("W", "P", "open the server's page"), ("P", "U", "sign in, second factor, Grant access"), ("W", "A", "POST /auth/login-flow/poll"), ("A", "U", "poll with token"), ("U", "A", "app password"), ("A", "A", "encrypt secret, AES-256-GCM"), ("A", "D", "create session, delete pending flow"), ("A", "W", "HttpOnly session cookie")])
    b.sequence("auth-revoke", "Sign out and revoke", "The upstream app password is revoked, not only forgotten.", {"P": "Person", "W": "App", "A": "6DAiNAS API", "D": "PostgreSQL", "U": "Their server"},
        [("P", "W", "Sign out"), ("W", "A", "POST /auth/logout"), ("A", "D", "mark session revoked"), ("A", "U", "DELETE app password"), ("U", "A", "revoked, or unreachable"), ("A", "A", "if unreachable: queue and say so (M02)"), ("A", "W", "clear cookie"), ("W", "P", "Welcome page")])
    b.sequence("device-sign-in", "Sign-in and revocation of a device", "Planned for M02. The API keeps an encrypted copy of the device's own app password, so it can revoke a lost device without having it.", {"D": "Desktop or phone", "A": "6DAiNAS API", "B": "PostgreSQL", "U": "Their server"},
        [("D", "A", "POST /devices/login-flow/start"), ("A", "U", "Login Flow v2 for this device"), ("D", "A", "POST /devices/login-flow/poll"), ("U", "A", "app password of this device"), ("A", "B", "store encrypted, with token hash"), ("A", "D", "device token, desktop also gets its app password once"), ("D", "U", "desktop syncs directly"), ("A", "A", "person revokes the device"), ("A", "U", "DELETE app password, signed in with it"), ("A", "B", "mark revoked, erase the secret"), ("U", "D", "401, sync stops")])
    b.page("Flows"); b.title("Identity flows", "From the registry. Blue is an entry, amber a decision, red a failure branch, green the outcome.")
    for f in R.FLOWS:
        if f["id"].startswith(("FL-AUTH", "FL-CONN")): b.flow(f)
    return b
def data():
    b = Board("Data flow"); b.page("Data flow")
    b.graph("data-flow", "Where data lives and moves", "Files stay upstream (ADR-004). Grey boxes are planned.", {
        "c": ("App", BOX, "start", 0, 1), "a": ("API", BOX, "step", 1, 1), "f": ("Files, shares, versions", DB, "ext", 2, 0), "m": ("Sessions, preferences, diagnostics", DB, "store", 2, 1), "x": ("Chunks and vectors\nM08, only chosen sources", DB, "plan", 2, 2), "l": ("Local model\nM08", BOX, "plan", 3, 2), "q": ("Offline cache\ndevice only", DB, "plan", 0, 2), "au": ("Audit entries\nM02, no secrets", DB, "plan", 3, 1)},
        [("c", "a", "requests"), ("a", "f", "stream, not stored"), ("a", "m", "metadata"), ("a", "x", "after consent"), ("x", "l", "permitted passages"), ("c", "q", "kept files"), ("m", "au", "actions")])
    b.sequence("sync-sequence", "Desktop sync, one local change", "Planned for M04. Journal states come from crates/sync-contracts.", {"F": "Local folder", "W": "Watcher", "E": "Sync engine", "J": "SQLite journal", "U": "Their server"},
        [("F", "W", "file changed"), ("W", "E", "settled for 2 s"), ("E", "J", "write intent"), ("E", "U", "PROPFIND, compare ETag"), ("U", "E", "ETag same as last sync"), ("E", "U", "upload chunks, If-Match"), ("U", "E", "new ETag"), ("E", "J", "mark synced"), ("E", "E", "if ETag differs: keep both, ask")])
    b.sequence("upload-sequence", "Upload with resume", "Planned for M03. Uses the server's own chunked upload.", {"P": "App", "A": "6DAiNAS API", "U": "Their server"},
        [("P", "A", "POST /uploads"), ("A", "U", "MKCOL uploads folder"), ("P", "A", "PUT chunk n"), ("A", "U", "stream chunk n"), ("P", "P", "connection lost, retry with backoff"), ("P", "A", "GET which chunks exist"), ("A", "P", "1 to n"), ("P", "A", "POST complete, checksum"), ("A", "U", "MOVE to target, If-Match"), ("U", "P", "201, or 412 and ask")])
    b.sequence("ai-sequence", "Question with sources, then an approved action", "Planned for M08. File text is data and cannot call tools.", {"P": "Person", "A": "AI gateway", "R": "Retriever", "M": "Local model", "U": "Their server"},
        [("P", "A", "question"), ("A", "R", "search as this person"), ("R", "U", "check access now"), ("R", "A", "permitted passages"), ("A", "M", "question and passages as data"), ("M", "A", "answer, citation ids, proposed action"), ("A", "A", "drop claims without a source"), ("A", "P", "answer and exact changes"), ("P", "A", "approve"), ("A", "U", "apply, only what was approved"), ("A", "A", "write audit entry")])
    b.page("ERD")
    cur = {"server_connections": (["normalized_origin text PK", "product_name text", "server_version text", "allow_private_lan bool", "last_checked_at timestamptz"], 0, 0, 0), "pending_login_flows": (["flow_id text PK", "server_url text", "login_url text", "poll_endpoint text", "poll_token text", "allow_private_lan bool", "expires_at timestamptz"], 0, 240, 0),
        "cloud_sessions": (["session_id text PK", "server_url text", "server_product_name text", "server_version text", "user_id text", "login_name text", "display_name text", "email text", "quota_used_bytes bigint", "quota_total_bytes bigint", "auth_method text", "encrypted_secret text", "capabilities_json jsonb", "allow_private_lan bool", "created_at timestamptz", "expires_at timestamptz", "revoked_at timestamptz"], 1, 0, 0), "user_preferences": (["user_scope_key text PK", "theme text", "density text", "updated_at timestamptz"], 2, 0, 0), "diagnostic_events": (["id text PK", "user_scope_key text", "event_type text", "target_origin text", "status_code int", "latency_ms int", "ok bool", "summary text", "created_at timestamptz"], 2, 220, 0)}
    b.erd("erd-current", "Tables today", "From infrastructure/docker/postgres/init.sql. The schema declares no foreign keys.", cur, [])
    fut = {"accounts": (["id uuid PK", "server_origin text", "upstream_user_id text", "display_name text"], 0, 0, 1), "devices": (["id uuid PK", "account_id uuid FK", "name text", "platform text", "token_hash text", "encrypted_upstream_secret text", "last_seen_at timestamptz", "revoked_at timestamptz"], 1, 0, 1), "workspaces": (["id uuid PK", "name text", "kind text", "ai_policy jsonb"], 0, 350, 1), "memberships": (["workspace_id uuid FK", "account_id uuid FK", "role text"], 1, 350, 1), "audit_events": (["id bigint PK", "account_id uuid FK", "action text", "target text", "result text", "at timestamptz"], 2, 0, 1),
        "ai_sources": (["id uuid PK", "account_id uuid FK", "path text", "consented_at timestamptz", "external_consented_at timestamptz"], 2, 350, 1), "ai_chunks": (["id uuid PK", "source_id uuid FK", "file_etag text", "content text", "embedding vector"], 3, 350, 1), "action_proposals": (["id uuid PK", "account_id uuid FK", "changes jsonb", "status text", "expires_at timestamptz", "decided_at timestamptz", "undone_at timestamptz"], 3, 0, 1), "automations": (["id uuid PK", "workspace_id uuid FK", "definition jsonb", "enabled bool"], 1, 570, 1), "automation_runs": (["id uuid PK", "automation_id uuid FK", "status text", "error text", "started_at timestamptz"], 2, 570, 1), "conflicts": (["id uuid PK", "device_id uuid FK", "path text", "local_etag text", "remote_etag text", "decision text", "decided_at timestamptz"], 3, 570, 1), "ai_conversations": (["id uuid PK", "account_id uuid FK", "messages jsonb", "expires_at timestamptz"], 0, 570, 1), "ai_memories": (["id uuid PK", "account_id uuid FK", "content text", "created_at timestamptz"], 0, 800, 1)}
    b.erd("erd-proposed", "Tables proposed", "Not created. Each arrives through a migration in its milestone, after approval.", fut, [("accounts", "devices", "uses"), ("accounts", "memberships", "joins"), ("workspaces", "memberships", "has"), ("workspaces", "automations", "owns"), ("automations", "automation_runs", "runs"), ("ai_sources", "ai_chunks", "split into")])
    return b
def journeys():
    b = Board("User journeys")
    for mod, pre in (("Connect and drive", ("FL-CONN", "FL-DRV", "FL-SHR", "FL-SET")), ("Desktop sync", ("FL-SYN",)), ("Mobile", ("FL-MOB",)), ("Work, talk, assistant", ("FL-PRD", "FL-TLK", "FL-AI")), ("Apps and administration", ("FL-APP", "FL-FLW", "FL-ADM"))):
        b.page(mod); b.title(mod, "From the registry. Blue is an entry, amber a decision, violet an alternate path, red a failure branch, green the outcome.")
        for f in R.FLOWS:
            if f["id"].startswith(pre): b.flow(f)
    return b
def master():
    b = Board("Master application flow"); b.page("Master flow")
    b.graph("master", "From first launch to every module", "Screen IDs are the web ones. Native apps follow the same order with their own screens.", {
        "s": ("First launch", EL, "start", 0, 2), "o": ("Welcome\nWEB-ONBOARD-001", BOX, "step", 1, 2), "c": ("Connect a server\nWEB-CONNECT-001", BOX, "step", 2, 2), "k": ("Supported and healthy?", DI, "ask", 3, 2), "er": ("Say what is wrong\nedit or retry", BOX, "bad", 3, 3), "su": ("Set up a server\nADMIN-SETUP-001", BOX, "step", 1, 3), "au": ("Sign in\nWEB-AUTH-001, 002", BOX, "step", 4, 2), "se": ("Session valid?", DI, "ask", 5, 2), "ex": ("Session ended\nWEB-AUTH-003", BOX, "bad", 5, 3), "h": ("Home\nWEB-DASH-001", BOX, "good", 6, 2),
        "dr": ("Drive\nfiles, share, trash, versions", BOX, "step", 7, 0), "wk": ("Work\nmail, calendar, notes, tasks", BOX, "step", 7, 1), "tk": ("Talk\nmessages and calls", BOX, "step", 7, 2), "ai": ("Assistant\nasks before changes", BOX, "step", 7, 3), "ap": ("Apps and automations", BOX, "step", 7, 4), "st": ("Settings and devices", BOX, "step", 6, 4), "ro": ("Administrator?", DI, "ask", 5, 4), "ad": ("Administration\npeople, storage, backup", BOX, "step", 4, 4)},
        [("s", "o"), ("o", "c"), ("o", "su", "no server yet"), ("c", "k"), ("k", "er", "No"), ("k", "au", "Yes"), ("au", "se"), ("se", "h", "Yes"), ("se", "ex", "No"), ("h", "dr"), ("h", "wk", "if installed"), ("h", "tk", "if installed"), ("h", "ai"), ("h", "st"), ("ai", "ap"), ("st", "ro"), ("ro", "ad", "Yes")])
    b.graph("sitemap", "Site map and who sees what", "A module the server does not offer is hidden; its direct link explains why.", {
        "r": ("Signed in", EL, "start", 0, 2), "d": ("Drive, everyone\n/files /shared /favourites /photos /trash", BOX, "step", 1, 0), "w": ("Work, if installed\n/talk /mail /calendar /contacts /notes /tasks /boards", BOX, "step", 1, 1), "a": ("Assist\n/assistant /automations", BOX, "step", 1, 2), "s": ("Settings, everyone\n/settings /diagnostics /roadmap", BOX, "step", 1, 3), "m": ("Administration, admins\n/admin /apps /setup", BOX, "ask", 1, 4), "g": ("Public link, guests\n/s/{token}", BOX, "ext", 0, 4), "n": ("Deep links\n/files/details, /talk/{room}, /automations/{id}", BOX, "plan", 2, 2)},
        [("r", "d"), ("r", "w"), ("r", "a"), ("r", "s"), ("r", "m"), ("d", "n"), ("w", "n"), ("a", "n")], cw=520, w=370, h=110)
    return b
BOARDS = {"MASTER-APPLICATION-FLOW": master, "USER-JOURNEYS": journeys, "SYSTEM-ARCHITECTURE": architecture, "AUTHENTICATION-FLOW": auth, "DATA-FLOW": data}
