"""The 17 shared states, each drawn once on web and once on a phone. Screens reference these by key."""
from common import *
import registry as R, screens_web as W, screens_mobile as M

def skel(n, small): return V(*[H(box(d=None, w=24, h=24, r=6, fill="bg/hover", name="Skeleton"), V(box(d=None, w=180 if small else 320, h=10, r=3, fill="bg/hover", name="Skeleton"), box(d=None, w=110 if small else 180, h=8, r=3, fill="bg/subtle", name="Skeleton"), w="fill", gap=8), w="fill", gap=12, h=56, pad=[0, 16, 0, 16]) for _ in range(n)], w="fill", fill="bg/surface", stroke="border/subtle", r=10, name="Loading list")
def big(b): b["comp"] = b["comp"].replace("/md", "/lg"); b["w"] = "fill"; return b  # 48 px touch height, full width
def _block(icon, title, body, *b, tone="accent/default", small=False): return V(ico(icon, 32, tone), T(title, "heading", w="fill", align="center"), T(body, "body", "text/secondary", w="fill", align="center"), (V(*[big(i) for i in b], w="fill", gap=8, name="Actions") if small else H(*b, gap=8)) if b else None, w="fill", gap=12, pad=[48, 24, 48, 24], cross="center", fill="bg/surface", stroke="border/subtle", r=10, name="State: " + title)
def files(n, small, on=(), sub=None): return V(*[I("ListItem/Menu", w="fill", Icon=f[0], Title=f[1], Subtitle=sub or f"{f[3]}, {f[4]}") for f in FILES[:n]], w="fill", fill="bg/surface", stroke="border/subtle", r=10, clip=True, name="File list")
def dlg(title, *ch): return ("dialog", title, ch)

def content(k, small):
    b = lambda *x: V(*[big(i) for i in x], w="fill", gap=8, name="Actions") if small else actions(*x)
    block = lambda *x, **k: _block(*x, small=small, **k)
    n = 5
    return {
        "loading": [T("Loading Projects", "caption", "text/muted"), skel(7, small)],
        "empty": [block("folder", "This folder is empty", "Upload files or create a folder. People with access to Projects will see them.", B("Upload", icon="upload"), B("New folder", "Secondary"))],
        "populated": [files(7, small)],
        "error": [alert("danger", "The list could not be refreshed. Showing what loaded at 10:58.", "Retry"), files(n, small)],
        "success": [files(n, small), H(ico("checkc", 20, "success/default"), T("Moved 3 files to Archive.", w="fill"), T("Undo", "label", "accent/default"), w="fill", gap=12, pad=16, r=10, fill="bg/surface", stroke="border/control", name="Toast")],
        "offline": [alert("warning", "You are offline. This is the copy saved at 10:58. Changes wait and send later."), files(n, small, sub="Saved on this device, 10:58")],
        "disconnected": [block("server", "cloud.example.com is not answering", "Your network works, but the server does not reply. Trying again in 20 seconds. Nothing you did was lost.", B("Try now"), B("See details", "Secondary"), tone="warning/default")],
        "denied": [block("lock", "You do not have access to this folder", "Ask the person who sent you the link, or your administrator.", B("Ask for access"), B("Back to files", "Secondary"), tone="warning/default")],
        "expired": dlg("Your session ended", T("Sign in again to continue. The comment you were writing is kept.", w="fill"), b(B("Sign in"), B("Not now", "Ghost"))),
        "disabled": [card(I("SettingRow/Off", w="fill", Title="Office documents", Body="Not available: this server has no office service. An administrator can add one."), I("SettingRow/On", w="fill", Title="File previews", Body="Images, PDF and text."), title="Features on this server"), alert("accent", "Unavailable controls stay visible and say why.")],
        "selected": [H(IB("close"), T("2 selected", "label", w="fill"), IB("share"), IB("move"), IB("trash"), w="fill", gap=8, h=48, pad=[0, 8, 0, 8], r=10, fill="accent/tint", name="Selection bar"), V(*[H(I("Checkbox/" + ("On" if i in (1, 3) else "Off"), Label=f[1]), w="fill", h=48, pad=[0, 16, 0, 16], fill="accent/tint" if i in (1, 3) else None, name="Row: " + f[1]) for i, f in enumerate(FILES[:6])], w="fill", fill="bg/surface", stroke="border/subtle", r=10, clip=True, name="File list")],
        "editing": [field("Rename file", "Proposal draft v5.docx", "Done saves. Back restores the old name." if small else "Enter saves. Escape restores the old name.", "Focus"), files(4, small)],
        "invalid": [alert("danger", "Fix 2 fields to continue."), field("Folder name", "Q4/Invoices", "A name cannot contain /", "Error"), field("Link password", "abc", "Use at least 10 characters", "Error"), b(B("Create"), B("Cancel", "Secondary"))],
        "confirm": dlg("Share with 12 people?", T("Everyone in Client team gets edit access to Projects and a notification now.", w="fill"), b(B("Cancel", "Secondary"), B("Share"))),
        "destructive": dlg("Delete 2 items for everyone?", T("Site survey.pdf and Old drawings.zip are shared with 3 people, who lose them too. You can restore both from Trash for 30 days.", w="fill"), b(B("Cancel", "Secondary"), B("Delete 2 items", "Danger"))),
        "recovery": [alert("accent", "An upload stopped when the app closed. 128 of 214 MB is already on the server.", "Resume"), alert("accent", "Unsaved text from Kick-off notes.md was found, from 10:41.", "Restore"), files(4, small)],
        "conflict": [alert("warning", "Proposal draft v4.docx changed here and on the server. Both copies are safe."), versions_compare(vertical=small), b(B("Keep both"), B("Choose one", "Secondary"))],
    }[k]

def web(k, w=1024, h=720):
    c = content(k, False); base = lambda *x: W.page("Files", crumbs("Files", "Projects"), *x, w=w, h=h, tone={"offline": ("Offline", "warning"), "disconnected": ("Server unreachable", "danger")}.get(k, ("Connected", "success")))
    return scrim(base(files(7, False)), modal(*c[2], title=c[1]), w, h, 520, y=200) if isinstance(c, tuple) else base(*c)
def phone(k): return M._touch(lambda: _phone(k), 48)()
def _phone(k):
    c = content(k, True); base = lambda *x: M.ph("AND", "Projects", *x, back="AND-FILES-001")
    return M.sheet("AND", base(files(7, True)), *c[2], h=340, title=c[1]) if isinstance(c, tuple) else base(*c)
