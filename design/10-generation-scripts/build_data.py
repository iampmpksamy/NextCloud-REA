#!/usr/bin/env python3
"""Writes every generated table and specification from registry.py, kit.py and plan_data.py."""
import csv, json, os, re, sys
import registry as R, kit, plan_data as P, adoption as AD, build_design as BD
from feature_specs import SPEC
OUT = BD.OUT; J = lambda *p: os.path.join(OUT, *p)
def w(path, text): os.makedirs(os.path.dirname(J(path)), exist_ok=True); open(J(path), "w").write(text)
def table(path, head, rows):
    with open(J(path), "w", newline="") as f: c = csv.writer(f, lineterminator="\n"); c.writerow(head); c.writerows(rows)
ST = {k: n for k, n, _ in R.STATES}
def walk(n):
    yield n
    for c in n["ch"]: yield from walk(c)
def parts(s):
    comps, links = {}, {}
    for n in walk(BD.ALL[s["id"]]()):
        if n["t"] == "inst" and not n["comp"].startswith("Icon/"): comps[n["comp"].split("/")[0]] = 1
        l = n.get("link")
        if l and l != "back": links[l] = 1
    return sorted(comps), sorted(links)
PART = {s["id"]: parts(s) for s in R.SCREENS}
apis = lambda s: [a.strip() for a in s["api"].split(";") if a.strip()]
def http(a): return bool(re.match(r"(GET|PUT|POST|PATCH|DELETE|WS) ", a))
A11Y = {"web": "Landmarks, skip link, visible focus, full keyboard use, 200% zoom", "windows": "Keyboard, Narrator names, high contrast", "linux": "Keyboard, Orca names through AT-SPI", "android": "48 dp targets, TalkBack order, font scale 200%", "ios": "44 pt targets, VoiceOver order, Dynamic Type", "android-tablet": "As Android, plus keyboard", "ipad": "As iOS, plus pointer and keyboard"}
FILE = {"web": "WEB", "windows": "WINDOWS", "linux": "LINUX", "android": "ANDROID", "ios": "IOS", "android-tablet": "ANDROID-TABLET", "ipad": "IPAD"}
CODE = {s["id"]: "prototype" for s in R.SCREENS if s["id"] in "WEB-AUTH-001 WEB-AUTH-003 WEB-LINK-001 WEB-DASH-001 WEB-FILES-001 WEB-FILES-004 WEB-FILES-007 WEB-FILES-011 WEB-FILES-015 WEB-SETTINGS-001 ADMIN-SETUP-002 ADMIN-USERS-001 ADMIN-USERS-002 ADMIN-AUDIT-001".split()}
CODE.update({k: "approved code" for k in ("WEB-SETTINGS-002", "WEB-SETTINGS-003", "WEB-ABOUT-001")}); CODE.update({"WEB-AUTH-004": "partly", "WEB-DIAG-001": "partly", "ADMIN-OVERVIEW-001": "partly", "WEB-FILES-003": "partly"})
def flows_of(f): return [x for x in R.FLOWS if f["id"] in x["features"].split()]
def screens_of(f): return [s for s in R.SCREENS if f["id"] in s["features"].split()]
def tasks_of(f): return [t for t, fs in P.TASK_F.items() if f in fs]

def main():
    TASKS = json.load(open(os.path.join(BD.HERE, "tasks.json")))
    reg = []
    for f in R.FEATURES:
        fl = flows_of(f); sc = screens_of(f)
        reg.append({"featureId": f["id"], "module": f["module"], "name": f["name"], "description": f["name"] + ". Takes " + ", ".join(SPEC[f["id"]][0]).lower() + "; gives " + ", ".join(SPEC[f["id"]][1]).lower() + ".", "role": f["role"], "permissions": sorted({x["permission"] for x in fl}), "platforms": [{"win": "windows", "lnx": "linux", "and": "android", "tab": "tablet"}.get(p, p) for p in f["platforms"].split()],
            "dependencies": f["depends"].split(), "inputs": SPEC[f["id"]][0], "outputs": SPEC[f["id"]][1], "businessRules": SPEC[f["id"]][2], "errors": SPEC[f["id"]][3], "acceptanceCriteria": f["acceptance"], "priority": f["priority"], "milestone": f["milestone"],
            "currentStatus": f["status"], "origin": f["origin"], "tasks": tasks_of(f["id"]), "flowIds": [x["id"] for x in fl], "screenIds": [s["id"] for s in sc], "endpoints": sorted({a.rstrip("*") for s in sc for a in apis(s) if http(a)})})
    w("07-implementation-plan/FEATURE-REGISTRY.json", json.dumps({"revision": BD.REV, "statusMeaning": {"IMPLEMENTED": "In the approved code on milestone/02-identity-security and kept", "PROTOTYPE": "Built and tested on milestone/03-own-server, to be reviewed before it is adopted", "PARTIAL": "Part of it is in one of these branches", "CONTRACT": "Only types or contracts exist", "PLANNED": "Not started"}, "originMeaning": {"APPROVED": "In the approved brief", "PROPOSED": "Added by this design, approved with M01-R2"}, "features": reg}, indent=1, ensure_ascii=False) + "\n")
    table("07-implementation-plan/SCREEN-INVENTORY.csv", "screen_id name platform module role milestone route_or_navigation feature_ids flow_ids components actions_to data_and_api states accessibility acceptance in_code wireframe high_fidelity prototype design_status".split(),
          [[s["id"], s["name"], s["platform"], s["module"], s["role"], s["milestone"], s["route"], s["features"], s["flows"], " ".join(PART[s["id"]][0]), " ".join(PART[s["id"]][1]), s["api"].replace("*", " (designed)"), ("populated " + s["states"]).strip(), A11Y[s["platform"]], s["acceptance"], CODE.get(s["id"], "no"), f"04-wireframes/{FILE[s['platform']]}-WIREFRAMES.figcraft", f"05-high-fidelity/{FILE[s['platform']]}-UI.figcraft", f"06-prototypes/{FILE[s['platform']]}-PROTOTYPE.figcraft", "DRAFT"] for s in R.SCREENS])
    now = lambda t: P.TASK_CHANGES[t][0] if t in P.TASK_CHANGES and P.TASK_CHANGES[t][0] != 'done' else t[:3]
    ps = ["web", "windows", "linux", "android", "ios", "android-tablet", "ipad"]
    def cell(f, p):
        n = [s["id"] for s in screens_of(f) if s["platform"] == p]
        if n: return " ".join(n)
        k = {"web": "web", "windows": "win", "linux": "lnx", "android": "and", "ios": "ios"}.get(p, "tab")
        if k not in f["platforms"].split(): return "opens in web" if p in ("windows", "linux") and "web" in f["platforms"].split() else "phone screens, adaptive" if p == "android-tablet" and "and" in f["platforms"].split() or p == "ipad" and "ios" in f["platforms"].split() else "opens in web" if p != "web" and "web" in f["platforms"].split() else "not planned"
        return {"android-tablet": "phone screens, adaptive", "ipad": "phone screens, adaptive"}.get(p, "no screen, system behaviour")
    table("07-implementation-plan/PLATFORM-MATRIX.csv", ["feature_id", "feature", "milestone", "status"] + ps, [[f["id"], f["name"], f["milestone"], f["status"]] + [cell(f, p) for p in ps] for f in R.FEATURES])
    rows = []
    for s in R.SCREENS:
        for a in apis(s):
            c = P.contract(a.split()[1].split("?")[0].rstrip("*")) if http(a) else None
            if http(a) and not c: sys.exit("no contract for " + a)
            rows.append([s["id"], s["name"], s["features"], s["flows"], a.rstrip("*"), "HTTP" if http(a) else "local or system", ("design" if a.endswith("*") else "prototype") if http(a) else "platform", *(c[1:] if c else ("device", "", "", "", "")), s["acceptance"]])
    table("07-implementation-plan/SCREEN-API-MAPPING.csv", "screen_id screen feature_ids flow_ids endpoint kind status permission request response kept_in state acceptance".split(), rows)
    req = []
    for t, n in TASKS.items():
        fs = P.TASK_F.get(t, [])
        if not fs: req.append([t, n, t[:3], "", "", "", "", "", "engineering task, no screen" if t[:3] in ("M01", "M11", "M12") or t in ("M05.14", "M09.06", "M10.01") else "GAP"])
        for f in fs: req.append([t, n, t[:3], now(t), f, " ".join(x["id"] for x in flows_of(R.F[f])), " ".join(s["id"] for s in screens_of(R.F[f])), " ".join(sorted({a.rstrip("*").replace(" ", ":") for s in screens_of(R.F[f]) for a in apis(s) if http(a)})), R.F[f]["acceptance"], R.F[f]["status"]])
    for f in R.FEATURES:
        if not tasks_of(f["id"]): req.append(["none", "Feature without its own task in the brief", f["milestone"], f["milestone"], f["id"], " ".join(x["id"] for x in flows_of(f)), " ".join(s["id"] for s in screens_of(f)), "", f["acceptance"], f["status"]])
    table("07-implementation-plan/TRACEABILITY-MATRIX.csv", "task_id task milestone now_in feature_id flow_ids screen_ids endpoints acceptance status".split(), req)
    ref = {"Connection": "status.php and capabilities", "Identity": "Login Flow v2, app passwords", "Drive": "WebDAV files, trash bin, versions, chunked uploads", "Sharing": "files_sharing", "Sync": "Desktop client with a local journal", "Mobile": "Client behaviour, not executed here", "Core": "Dashboard, notifications, activity", "Calendar": "CalDAV", "Contacts": "CardDAV", "Mail": "Mail app", "Notes": "Notes app", "Tasks": "CalDAV tasks", "Boards": "Deck app", "Photos": "Photos app", "Office": "Document editor by WOPI", "Talk": "Talk app", "Assistant": "taskprocessing", "Apps": "App store", "Automation": "Workflow engine, webhooks", "Administration": "Provisioning, server info, all-in-one"}
    cls = {"Connection": "OBSERVED", "Identity": "OBSERVED", "Drive": "OBSERVED", "Sharing": "DOCUMENTED", "Core": "OBSERVED", "Calendar": "DOCUMENTED", "Contacts": "DOCUMENTED", "Tasks": "DOCUMENTED", "Office": "DOCUMENTED", "Mail": "UNVERIFIED", "Notes": "UNVERIFIED", "Boards": "UNVERIFIED", "Talk": "UNVERIFIED"}
    table("00-discovery/FEATURE-PARITY.csv", "feature_id feature module what_the_reference_offers evidence_class our_own_answer our_status milestone".split(), [[f["id"], f["name"], f["module"], ref[f["module"]], cls.get(f["module"], "INFERRED"), "own server, " + ", ".join(sorted({P.contract(a.split()[1].split("?")[0].rstrip("*"))[4] for s in screens_of(f) for a in apis(s) if http(a)})[:3]), f["status"], f["milestone"]] for f in R.FEATURES])
    table("07-implementation-plan/TASK-CHANGES.csv", "task_id task was_planned_in now_in what_happens".split(), [[t, TASKS[t], t[:3], *P.TASK_CHANGES[t]] for t in P.TASK_CHANGES])

    tok = {"$description": f"6DAiNAS Cloud design tokens, {BD.REV}. Draft format follows the W3C design tokens community group layout.", "color": {}, "dimension": {k.replace("/", "-"): {"$type": "dimension", "$value": f"{v}px"} for k, v in kit.NUMBERS.items()}, "density": {"row-height-comfortable": {"$type": "dimension", "$value": "48px"}, "row-height-compact": {"$type": "dimension", "$value": "36px"}},
           "typography": {k: {"$type": "typography", "$value": {"fontFamily": v[3], "fontSize": f"{v[0]}px", "fontWeight": v[1], "lineHeight": f"{v[2]}px"}} for k, v in kit.TEXT.items()}, "motion": {"screen-change": {"$type": "duration", "$value": "150ms", "$description": "None when reduced motion is requested"}},
           "breakpoint": {"compact": {"$type": "dimension", "$value": "0px"}, "medium": {"$type": "dimension", "$value": "700px"}, "expanded": {"$type": "dimension", "$value": "1024px"}, "large": {"$type": "dimension", "$value": "1200px"}}, "$extensions": {"changesFromShippedCss": kit.TOKEN_CHANGES}}
    for k, (l, d, wf) in kit.COLORS.items():
        if k != "board/canvas": tok["color"][k.replace("/", "-")] = {"$type": "color", "$value": l, "$extensions": {"modes": {"light": l, "dark": d, "wireframe": wf}}}
    w("03-design-system/DESIGN-TOKENS.json", json.dumps(tok, indent=1, ensure_ascii=False) + "\n")

    gen = "<!-- Generated by 10-generation-scripts/build_data.py. Edit registry.py or plan_data.py, not this file. -->\n"
    o = [gen + f"# Screen specifications\n\nRevision {BD.REV}, draft. {len(R.SCREENS)} screens. State patterns are drawn once on the *Shared states* page of WEB-UI and WEB-WIREFRAMES.\n\n## Shared states\n\n| Key | State | Rule |\n|---|---|---|"] + [f"| {k} | {n} | {r} |" for k, n, r in R.STATES]
    for p in ps:
        o.append(f"\n## {BD.PNAME[p]}\n\nAccessibility for all of these: {A11Y[p]}.")
        for s in BD.of(p):
            c, l = PART[s["id"]]
            o.append(f"\n### {s['id']} {s['name']}\n\n- Route: `{s['route']}`. Role: {s['role']}. Milestone: {s['milestone']}.\n- Features: {s['features']}. Flows: {s['flows']}.\n- Data: {s['api'].replace('*', ' (proposed)')}\n- States: {', '.join(['Populated'] + [ST[x] for x in s['states'].split()])}\n- Components: {', '.join(c) or 'none from the library'}\n- Leads to: {', '.join(l) or 'nothing further'}\n- Accept when: {s['acceptance']}")
    w("07-implementation-plan/SCREEN-SPECIFICATIONS.md", "\n".join(o) + "\n")
    o = [gen + "# Task backlog\n\nLocal backlog, equal in content to what GitHub issues would hold. Task IDs and names are from the approved brief. Status is of the code, not of the design. Feature issues, tests, security work and decisions are separate types; no bug is listed here unless it was found in the code (see 08-design-qa/DESIGN-ISSUES.md)."]
    for m, (n, v) in R.MILESTONES.items():
        o.append(f"\n## {m} {n}, {v}\n\n| Task | Type | Work | Features | Accept when | Code status |\n|---|---|---|---|---|---|")
        for t, name in TASKS.items():
            if t[:3] == m:
                fs = P.TASK_F.get(t, []); o.append(f"| {t} | {'feature' if fs else 'engineering'} | {name}{'. ' + P.TASK_CHANGES[t][1] + (', now in ' + P.TASK_CHANGES[t][0] if P.TASK_CHANGES[t][0] not in (m, 'done') else '') if t in P.TASK_CHANGES else ''} | {' '.join(fs) or 'none'} | {' '.join(R.F[f]['acceptance'] for f in fs) or 'Evidence recorded for the task.'} | {' '.join(dict.fromkeys(R.F[f]['status'] for f in fs)) or ('done in v0.1.0 or in this design' if m == 'M01' else 'PLANNED') if t != 'M11.01' else 'decided with M01-R2'} |")
        o.append(f"| {m}.SEC | security | {P.M[m]['security']} | all | Each control has a failing-case test. | {'see docs' if m == 'M01' else 'PLANNED'} |\n| {m}.TEST | test | {P.M[m]['tests']} | all | Results recorded with commands and output. | {'see docs' if m == 'M01' else 'PLANNED'} |")
    w("07-implementation-plan/TASK-BACKLOG.md", "\n".join(o) + "\n")
    o = [gen + "# Master roadmap\n\nMilestones, versions and week ranges come from the approved brief. They are planning estimates for one developer working with AI, not promises. Progress is stated as facts, never as a percentage.\n\n| Milestone | Release | Weeks | Depends on |\n|---|---|---|---|"] + [f"| {m} {n} | {v} | {P.M[m]['weeks']} | {P.M[m]['depends']} |" for m, (n, v) in R.MILESTONES.items()]
    o.append("\n## Release stages\n\n| Stage | Contents | Entry condition |\n|---|---|---|\n| MVP | M02 and M03, web | Restore onto an empty machine passed. Before that: test files only |\n| Alpha | plus M04 and M05 | Two-client convergence proved on real devices |\n| Beta | plus M06 to M09 | Permission and injection tests pass |\n| Release candidate | plus M10 and M12 checks | Update and rollback proved |\n| Production | v1.0.0 | Every checklist item has evidence, signed builds |\n\nThe decision that M11 was meant to prepare is made in this revision (ADR-017); its storage work moved to M02 and M03. M11 now holds import and growth, and does not block 1.0.")
    for m, (n, v) in R.MILESTONES.items():
        d = P.M[m]; ff = [f["id"] for f in R.FEATURES if f["milestone"] == m]; ss = [s["id"] for s in R.SCREENS if s["milestone"] == m]
        o.append(f"\n## {m} {n}\n\n- Objective: {d['objective']}\n- Release: {v}. Depends on: {d['depends']}.\n- Features ({len(ff)}): {', '.join(ff) or 'none, engineering only'}\n- Screens ({len(ss)}): {', '.join(ss) or 'none'}\n- Development tasks: {', '.join(t for t in TASKS if now(t) == m or (t == 'M11.03' and m == 'M11')) or 'none'}\n- Tests: {d['tests']}.\n- Security: {d['security']}.\n- Deliverables: {d['deliverables']}.\n- Complete when: {d['done']}\n- Risks: {d['risks']}.\n- Rollback: {d['rollback']}.")
    w("07-implementation-plan/MASTER-ROADMAP.md", "\n".join(o) + "\n")
    eps = {}
    for s in R.SCREENS:
        for a in apis(s):
            if http(a): eps.setdefault(a, []).append(s)
    o = ["| Method and path | Milestone | Permission | Request | Response | Kept in | State |\n|---|---|---|---|---|---|---|"]
    key = lambda a: (next((m for q, m in P.LATER.items() if a.split()[1].startswith(q)), None) or min(s["milestone"] for s in eps[a]), a.split()[1])
    row = lambda a: (lambda c: f"| `{a.rstrip('*')}` | {key(a)[0]} | {c[1]} | {c[2]} | {c[3]} | {c[4]} | {c[5] if not a.endswith('*') or c[5] != 'prototype' else 'design'} |")(P.contract(a.split()[1].split('?')[0].rstrip('*')))
    done = [a for a in sorted(eps, key=key) if not a.endswith("*")]; prop = [a for a in sorted(eps, key=key) if a.endswith("*")]
    api = open(J("01-architecture/API-CONTRACTS.md")).read() if os.path.exists(J("01-architecture/API-CONTRACTS.md")) else "<!-- endpoints:start -->\n<!-- endpoints:end -->\n"
    body = "<!-- endpoints:start -->\n" + f"### Built and tested as a prototype ({len(done)})\n\n" + "\n".join(o + [row(a) for a in done]) + f"\n\n### Designed, not built ({len(prop)})\n\n" + "\n".join(o + [row(a) for a in prop]) + "\n<!-- endpoints:end -->"
    w("01-architecture/API-CONTRACTS.md", re.sub(r"<!-- endpoints:start -->.*<!-- endpoints:end -->", lambda _: body, api, flags=re.S))
    o = [gen.replace("registry.py or plan_data.py", "adoption.py") + f"# Adoption matrix\n\nRevision {BD.REV}. {len(AD.ROWS)} entries for {len({p for r in AD.ROWS for p in r['paths']})} files: every source, style, container and test file on both code branches. Package lists, build settings, icons and helper scripts are not listed one by one: they follow the entry of their package, and those of `nextcloud-provider` go with it. Nothing here has been carried out. Each file is read from the branch named with it; tests listed as passed are from the session that built the branch.\n\n| Decision | Entries |\n|---|---:|"] + [f"| {d} | {sum(r['decision'] == d for r in AD.ROWS)} |" for d in AD.DECISIONS]
    for d_ in AD.DECISIONS:
        o.append(f"\n## {d_}")
        for n_, r in enumerate([x for x in AD.ROWS if x["decision"] == d_], 1):
            o.append(f"\n### {d_.title()} {n_}: {r['today']}\n\n- Files on `{r['branch']}`: {', '.join('`' + p + '`' for p in r['paths'])}\n- In the own server: {r['target']}\n- Depends on: {r['depends']}\n- Security: {r['security']}\n- Required changes: {r['changes']}\n- Milestone: {r['milestone']}\n- Acceptance tests: {r['tests']}\n- Rollback: {r['rollback']}")
    w("07-implementation-plan/M01-R2-IMPLEMENTATION-ADOPTION-MATRIX.md", "\n".join(o) + "\n")
    used = {}
    for i, (c, _) in PART.items():
        for x in c: used.setdefault(x, []).append(i)
    spec = open(J("03-design-system/COMPONENT-SPECIFICATIONS.md")).read() if os.path.exists(J("03-design-system/COMPONENT-SPECIFICATIONS.md")) else "<!-- usage:start -->\n<!-- usage:end -->\n"
    d = kit.Doc("x"); d.page("c"); d.tokens(); comps = {}; kit.library(d)
    for k in d.comp:
        if not k.startswith("Icon/"): comps.setdefault(k.split("/")[0], []).append("/".join(k.split("/")[1:]))
    u = "<!-- usage:start -->\n| Component | Variants | Screens using it |\n|---|---|---|\n" + "\n".join(f"| {k} | {', '.join(x for x in v if x) or 'one'} | {len(used.get(k, []))} |" for k, v in sorted(comps.items())) + "\n<!-- usage:end -->"
    w("03-design-system/COMPONENT-SPECIFICATIONS.md", re.sub(r"<!-- usage:start -->.*<!-- usage:end -->", lambda _: u, spec, flags=re.S))
    print(json.dumps({"features": len(reg), "screens": len(R.SCREENS), "tasks": len(TASKS), "gaps": [r[0] for r in req if r[-1] == "GAP"], "implementedEndpointsUsed": len(done), "proposedEndpoints": len(prop), "componentSets": len(comps), "unusedComponents": [k for k in comps if k not in used], "noTask": [r[4] for r in req if r[0] == "none"], "deadEnds": [i for i, (_, l) in PART.items() if not l]}, indent=1))
main()
