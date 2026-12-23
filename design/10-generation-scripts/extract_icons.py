"""Extract the icons used by the kit from an unpacked `lucide-static` npm package (ISC licence).
Usage: python3 -I extract_icons.py <package/icons> icons.json"""
import json,sys,os,re
import xml.etree.ElementTree as ET
src,out=sys.argv[1:3]
want=dict(home="house",files="folder",folder="folder",folderopen="folder-open",file="file",filetext="file-text",sheet="file-spreadsheet",image="image",video="video",music="music",archive="file-archive",share="share-2",users="users",user="user",star="star",tag="tag",trash="trash-2",history="history",search="search",bell="bell",settings="settings",menu="menu",plus="plus",upload="upload",download="download",more="ellipsis",morev="ellipsis-vertical",chevr="chevron-right",chevd="chevron-down",chevu="chevron-up",chevl="chevron-left",close="x",check="check",checkc="circle-check",warn="triangle-alert",alert="circle-alert",info="info",lock="lock",key="key-round",shield="shield-check",server="server",cloud="cloud",cloudoff="cloud-off",wifioff="wifi-off",sync="refresh-cw",pause="pause",play="play",skipf="skip-forward",skipb="skip-back",link="link",copy="copy",move="folder-input",edit="pencil",eye="eye",mail="mail",calendar="calendar",contact="contact",note="notebook-text",task="list-checks",board="square-kanban",talk="message-circle",phone="phone",phoneoff="phone-off",mic="mic",micoff="mic-off",screen="screen-share",hand="hand",ai="sparkles",flow="workflow",apps="layout-grid",list="list",grid="grid-2x2",activity="activity",monitor="monitor",mobile="smartphone",tablet="tablet",disk="hard-drive",database="database",backup="archive-restore",log="scroll-text",globe="globe",sun="sun",moon="moon",filter="list-filter",sort="arrow-up-down",arrowl="arrow-left",arrowr="arrow-right",send="send",attach="paperclip",clock="clock",pin="pin",finger="fingerprint-pattern",face="scan-face",camera="camera",battery="battery-medium",wifi="wifi",signal="signal",minus="minus",square="square",external="external-link",logout="log-out",zap="zap",webhook="webhook",office="file-pen-line",qr="qr-code",save="save",inbox="inbox",stop="circle-stop",bold="bold",italic="italic",underline="underline",alignl="text-align-start",tray="panel-top",puzzle="puzzle")
alt={"alignl":"align-left","finger":"fingerprint","ai":"sparkle"}
f=lambda v:("%.3f"%float(v)).rstrip("0").rstrip(".")
def conv(e):
    t=e.tag.split("}")[-1];a=e.attrib;g=lambda k,d=0:float(a.get(k,d))
    if t=="path":
        # A leading relative "m" is absolute only at the start of a path: make it absolute before joining subpaths.
        N=r"(-?(?:\d+\.\d+|\.\d+|\d+))";m=re.match(r"\s*m\s*"+N+r"[\s,]*"+N+r"[\s,]*(.*)$",a["d"],re.S)
        if not m:return a["d"]
        rest=m.group(3);return f"M{m.group(1)} {m.group(2)}"+("l" if rest[:1] in "-.0123456789" and rest else "")+rest
    if t in("circle","ellipse"):
        rx=g("r") if t=="circle" else g("rx");ry=g("r") if t=="circle" else g("ry");x,y=g("cx"),g("cy")
        return f"M{f(x-rx)} {f(y)}A{f(rx)} {f(ry)} 0 1 0 {f(x+rx)} {f(y)}A{f(rx)} {f(ry)} 0 1 0 {f(x-rx)} {f(y)}Z"
    if t=="line":return f"M{a['x1']} {a['y1']}L{a['x2']} {a['y2']}"
    if t in("polyline","polygon"):
        p=re.findall(r"[-\d.]+",a["points"]);return "M"+"L".join(f"{p[i]} {p[i+1]}" for i in range(0,len(p),2))+("Z" if t=="polygon" else "")
    if t=="rect":
        x,y,w,h=g("x"),g("y"),g("width"),g("height");r=float(a.get("rx",a.get("ry",0)))
        if not r:return f"M{f(x)} {f(y)}H{f(x+w)}V{f(y+h)}H{f(x)}Z"
        A=f"A{f(r)} {f(r)} 0 0 1 "
        return f"M{f(x+r)} {f(y)}H{f(x+w-r)}{A}{f(x+w)} {f(y+r)}V{f(y+h-r)}{A}{f(x+w-r)} {f(y+h)}H{f(x+r)}{A}{f(x)} {f(y+h-r)}V{f(y+r)}{A}{f(x+r)} {f(y)}Z"
    raise SystemExit("unhandled "+t)
o={};miss=[]
for k,n in want.items():
    for c in (n,alt.get(k)):
        p=os.path.join(src,(c or "_")+".svg")
        if os.path.exists(p):
            o[k]={"lucide":c,"d":" ".join(conv(e) for e in ET.parse(p).getroot())};break
    else: miss.append((k,n))
json.dump(o,open(out,"w"),indent=0);print(len(o),"icons; missing",miss)
