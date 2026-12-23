"""Shared builders and synthetic sample content. No real people, servers or files appear here."""
from kit import *
import kit

def at(n, x, y):
    if n["t"] == "inst": n["xy"] = (x, y)
    else: n["p"]["x"], n["p"]["y"] = x, y
    return n
def B(label, kind="Primary", size="md", icon=None, link=None, w=None, state=None):
    c = f"Button/{kind}/{size}" + (f"/{state}" if state else "") + ("/icon" if icon else "")
    return I(c, Label=label, link=link, w=w, **({"Icon": icon} if icon else {}))
def IB(icon, kind="Ghost", link=None): return I("IconButton/" + kind, Icon=icon, link=link)
def badge(t, tone="neutral"): return I("Badge/" + tone, Label=t)
def av(i, s=32, link=None): return I(f"Avatar/{s}", Initials=i, link=link)
def field(label, value, hint="", state="Default", w="fill"): return I("Input/" + state, Label=label, Value=value, Hint=hint, w=w)
def sel(label, value, w=240): return I("Select", Label=label, Value=value, w=w)
def alert(tone, msg, action=None, link=None, w="fill"):
    return I("Alert/" + tone, Message=msg, w=w, link=link, **({"Action": action} if action else {"Show_action": False}))
def card(*ch, title=None, action=None, w="fill", gap=12, pad=16, h="hug", link=None):
    head = [H(T(title, "title", w="fill"), T(action, "label", "accent/default", link=link) if action else None, w="fill", gap=8)] if title else []
    return V(*head, *ch, w=w, h=h, gap=gap, pad=pad, fill="bg/surface", stroke="border/subtle", r=10, name=title or "Card")
def panel(*ch, w=360, title=None, close=None, gap=16, pad=20):
    head = [H(T(title, "title", w="fill"), IB("close", link=close), w="fill")] if title else []
    return V(*head, *ch, w=w, h="fill", gap=gap, pad=pad, fill="bg/surface", stroke="border/subtle", sides=[False, False, False, True], name=title or "Panel")
def head(title, sub=None, *actions):
    return H(V(T(title, "display"), T(sub, "body", "text/secondary", w="fill") if sub else None, w="fill", gap=4, name="Title"), *actions, w="fill", gap=8, name="Page header")
def kv(k, v, mono=False): return H(T(k, "body", "text/secondary", w=112), T(v, "mono" if mono else "body", w="fill"), w="fill", gap=8, cross="min", name=k)
def table(cols, rows, link=None):
    """cols: [(label, width or 'fill')]. A cell is a string or a node."""
    def r(cells, hd=False, i=0):
        return H(*[c if isinstance(c, dict) and w == "hug" else H(c if isinstance(c, dict) else T(c, "caption-strong" if hd else "body", "text/muted" if hd else "text/primary", w="fill"), w=w, name="Cell") for c, (_, w) in zip(cells, cols)],
                 w="fill", h=36 if hd else 52, gap=16, pad=[0, 16, 0, 16], fill="bg/subtle" if hd else None, stroke="border/subtle", sides=[False, False, True, False], link=link if i == 1 else None, name="Header" if hd else "Row")
    return V(r([c for c, _ in cols], True), *[r(x, i=i + 1) for i, x in enumerate(rows)], w="fill", fill="bg/surface", stroke="border/subtle", r=10, clip=True, name="Table")
def seg(*items, on=0): return H(*[I("Segment/" + ("Active" if i == on else "Default"), Label=t) for i, t in enumerate(items)], pad=4, r=8, fill="bg/hover", name="Segmented control")
def tabs(*items, on=0): return H(*[I("Tab/" + ("Active" if i == on else "Default"), Label=t) for i, t in enumerate(items)], w="fill", stroke="border/subtle", sides=[False, False, True, False], name="Tabs")
def crumbs(*p, link=None): return H(*[I("Crumb/" + ("Current" if i == len(p) - 1 else "Link"), Label=t, link=link if i == 0 else None) for i, t in enumerate(p)], gap=4, name="Breadcrumbs")
def bars(vals, labels, w, h=120, hot=None):
    m = max(vals); bw = (w - 8 * (len(vals) - 1)) // len(vals)
    return H(*[V(T(str(v), "caption", "text/secondary", w="fill", align="center"), box(d=None, w=bw, h=max(3, round((h - 44) * v / m)), r=3, fill="accent/default" if i != hot else "warning/default", name="Bar"), T(l, "caption", "text/muted", w="fill", align="center"), w=bw, gap=4, name=l) for i, (v, l) in enumerate(zip(vals, labels))], gap=8, h=h, cross="max", name="Bar chart")
def scrim(root, dialog, w, h, dw, dh=None, y=None):
    """A dialog layer over a screen. The page below stays a real, editable frame."""
    x = (w - dw) // 2
    return Z(at(root, 0, 0), at(box(d=None, w=w, h=h, fill="#0b1220", op=0.5, name="Scrim"), 0, 0), at(dialog, x, y if y is not None else 120), w=w, h=h, clip=True, fill="bg/canvas")
def modal(*ch, w=520, title=None, close="back", gap=16):
    return V(H(T(title, "heading", w="fill"), IB("close", link=close), w="fill"), *ch, w=w, gap=gap, pad=24, r=14, fill="bg/surface", stroke="border/subtle", shadow=True, name="Dialog: " + title)
def actions(*b): return H(spacer(), *b, w="fill", gap=8, name="Actions")

FILES = [  # icon, name, access, size, modified
 ("folder", "Client projects", "4 people", "1.8 GB", "Today 09:14"), ("folder", "Design handover", "Only you", "412 MB", "Yesterday"), ("folder", "Invoices 2026", "2 people", "96 MB", "18 Dec"),
 ("filetext", "Proposal draft v4.docx", "3 people", "1.2 MB", "Today 10:58"), ("sheet", "Budget 2027.xlsx", "2 people", "840 KB", "Today 08:40"), ("file", "Site survey.pdf", "Link", "6.4 MB", "17 Dec"),
 ("image", "Workshop photo 12.jpg", "Only you", "3.1 MB", "16 Dec"), ("note", "Kick-off notes.md", "4 people", "12 KB", "15 Dec"), ("video", "Site walkthrough.mp4", "Only you", "214 MB", "12 Dec"), ("archive", "Old drawings.zip", "Only you", "88 MB", "2 Dec")]
PEOPLE = [("MN", "Meera Nair"), ("TO", "Tom Okafor"), ("LS", "Lena Sato"), ("PR", "Paulo Reis"), ("AK", "Anna Koval")]
def rows(n=8, on=(), link=None, w="fill"):
    return [I("FileRow/" + ("Selected" if i in on else "Default"), w=w, Icon=f[0], Name=f[1], Access=f[2], Size=f[3], Modified=f[4], link=link if i == 3 else None, name="File: " + f[1]) for i, f in enumerate(FILES[:n])]
def cards(n, on=(), link=None, w=200): return [I("FileCard/" + ("Selected" if i in on else "Default"), w=w, Icon=f[0], Name=f[1], Meta=f"{f[3]}, {f[4]}", link=link if i == 3 else None, name="File: " + f[1]) for i, f in enumerate(FILES[:n])]
CHAT = [("Them", "Tom Okafor, 09:41", "The survey is in Client projects. Can you check page 3 before noon?"), ("Me", "You, 09:44", "Looking now. The access road is missing from the drawing."),
        ("Them", "Lena Sato, 09:47", "I can add it. Is the width still 4.5 m?"), ("Me", "You, 09:49", "Yes, 4.5 m. I will move the call to 11:30 so we can finish it.")]
def thread(w=420, n=4, fillw=False):
    return [H(*( [spacer()] if s == "Me" else []), I("Bubble/" + s, Name=a, Message=m, w=w), w="fill", name="Message row") for s, a, m in CHAT[:n]]
def entry(ph): return H(T(ph, "body", "text/muted", w="fill"), w="fill", h=44, pad=[0, 12, 0, 12], r=8, fill="bg/surface", stroke="border/control", name="Message field")
def composer(ph="Message Project team"): return H(IB("attach"), entry(ph), IB("send", "Primary"), w="fill", gap=8, pad=12, fill="bg/surface", stroke="border/subtle", sides=[True, False, False, False], name="Composer")
def mosaic(cols, rws, s, gap=4, link=None):
    t = "abcdbdacacbd"; return V(*[H(*[pic(s, s, t[(r * 5 + c * 3) % 12], r=4, link=link if r == c == 0 else None) for c in range(cols)], gap=gap, name="Photo row") for r in range(rws)], gap=gap, name="Photo grid")
ANSWER = "November invoices total 4,180.00 across 6 documents. The largest is Northwind Print at 1,620.00. One invoice, from Halden Supply, has no due date."
def answer(w="fill", link=None, stack=False, short=False):
    ci = [I("Citation", Number=str(i + 1), Source=s, h=kit.LINK_H if kit.LINK_H > 24 else None, link=link if i == 0 else None) for i, s in enumerate(("Northwind Print 1107.pdf, p. 1", "Halden Supply 221.pdf, p. 2"))]
    return V(H(ico("ai", 20, "accent/default"), T("Assistant", "label"), T("Local model", "caption", "text/muted"), gap=8), T("November invoices total 4,180.00 across 6 documents. Halden Supply has no due date." if short else ANSWER, w="fill"), (V if stack else H)(*ci, gap=8, name="Sources"), w=w, gap=12, pad=16, r=10, fill="bg/surface", stroke="border/subtle", name="Answer")
MOVES = [("Halden Supply 221.pdf", "Unpaid"), ("Orla Freight 88.pdf", "Unpaid"), ("Northwind Print 1107.pdf", "Paid")]
def proposal(w="fill", approve="WEB-AI-006", wide=True):
    z = "lg" if kit.LINK_H > 24 else "md"
    return V(H(ico("hand", 20, "warning/default"), T("Approval needed", "label", w="fill"), badge("Changes files", "warning"), w="fill", gap=8), T("Move 3 files out of /Invoices 2026:", w="fill"),
             V(*[H(I("Checkbox/On", Label="", w=20), V(T(a, "body", w="fill", lines=1), T(f"to /Invoices 2026/{b}", "caption", "text/secondary", w="fill"), w="fill"), w="fill", gap=12, h=44, name=a) for a, b in MOVES], w="fill", pad=[4, 12, 4, 12], r=8, fill="bg/subtle", name="Exact changes"),
             T("Nothing is deleted or shared. This request ends in 15 minutes.", "caption", "text/secondary", w="fill"),
             H(B("Approve 3 moves", size=z, link=approve, w=None if wide else "fill"), B("Reject", "Secondary", z, link="back", w=None if wide else "fill"), w="fill", gap=8),
             w=w, gap=12, pad=16, r=10, fill="bg/surface", stroke="warning/default", name="Action proposal")
def moved(files, w="fill"):
    """Result of an approved action, with one item that failed."""
    z = "lg" if kit.LINK_H > 24 else "md"
    ok = [("checkc", "success/default", "Moved to /Invoices 2026/" + b) for _, b in MOVES[:2]] + [("alert", "danger/default", "Not moved: changed after you approved")]
    return V(H(ico("info", 20, "accent/default"), T("2 of 3 files moved", "label", w="fill"), w="fill", gap=8), V(*[H(ico(i, 20, c), V(T(a, "body", w="fill", lines=1), T(t, "caption", "text/secondary", w="fill"), w="fill"), w="fill", gap=12, h=44, name=a) for (a, _), (i, c, t) in zip(MOVES, ok)], w="fill", pad=[4, 12, 4, 12], r=8, fill="bg/subtle", name="Result per file"),
             T("Undo works for 30 days, unless a file changes first. Recorded in the audit log.", "caption", "text/secondary", w="fill"), H(B("Open folder", size=z, link=files), B("Undo 2 moves", "Secondary", z), w="fill", gap=8), w=w, gap=12, pad=16, r=10, fill="bg/surface", stroke="border/subtle", name="Action result")
def versions_compare(w="fill", vertical=False, here="On this device"):
    def side(t, who, when, size, extra): return V(H(ico("filetext", 20, "accent/default"), T(t, "label"), gap=8), kv("Changed by", who), kv("When", when), kv("Size", size), T(extra, "body", "text/secondary", w="fill"), B("Open this version", "Secondary", "sm"), w="fill", gap=8, pad=16, r=10, stroke="border/control", name=t)
    return (V if vertical else H)(side(here, "You", "Today 11:02", "1.2 MB", "Adds section 4, Access road."), side("On the server", "Lena Sato", "Today 10:58", "1.1 MB", "Changes the totals in section 2."), w=w, gap=16, cross="min", name="Comparison")
