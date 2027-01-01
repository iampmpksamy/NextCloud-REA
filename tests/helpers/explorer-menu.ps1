# The names in the menu that the Explorer makes for one file or folder, those of second menus with a "> " in front.
param([string]$Path)
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

[ComImport, Guid("000214E6-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IShellFolder {
  void ParseDisplayName(); void EnumObjects(); void BindToObject(); void BindToStorage(); void CompareIDs();
  void CreateViewObject(); void GetAttributesOf();
  [PreserveSig] int GetUIObjectOf(IntPtr owner, uint count, IntPtr[] items, ref Guid id, IntPtr none, out IntPtr found);
}
[ComImport, Guid("000214f4-0000-0000-c000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IContextMenu2 {
  [PreserveSig] int QueryContextMenu(IntPtr menu, uint at, uint first, uint last, uint flags);
  [PreserveSig] int InvokeCommand(IntPtr info);
  [PreserveSig] int GetCommandString(UIntPtr id, uint type, IntPtr none, IntPtr name, uint size);
  [PreserveSig] int HandleMenuMsg(uint message, IntPtr w, IntPtr l);
}
public static class Explorer {
  [DllImport("shell32", CharSet = CharSet.Unicode, PreserveSig = false)] static extern void SHParseDisplayName(string name, IntPtr bind, out IntPtr item, uint a, out uint b);
  [DllImport("shell32", PreserveSig = false)] static extern void SHBindToParent(IntPtr item, ref Guid id, out IntPtr folder, out IntPtr last);
  [DllImport("user32")] static extern IntPtr CreatePopupMenu();
  [DllImport("user32")] static extern int GetMenuItemCount(IntPtr menu);
  [DllImport("user32")] static extern IntPtr GetSubMenu(IntPtr menu, int at);
  [DllImport("user32", CharSet = CharSet.Unicode)] static extern int GetMenuStringW(IntPtr menu, uint at, StringBuilder text, int size, uint byPosition);

  static string Name(IntPtr menu, int at) {
    var text = new StringBuilder(260);
    GetMenuStringW(menu, (uint)at, text, 260, 0x400);
    return text.ToString();
  }
  public static List<string> Menu(string path) {
    IntPtr item, folder, last, found; uint none;
    SHParseDisplayName(path, IntPtr.Zero, out item, 0, out none);
    var shellFolder = new Guid("000214E6-0000-0000-C000-000000000046");
    SHBindToParent(item, ref shellFolder, out folder, out last);
    var menu2 = new Guid("000214f4-0000-0000-c000-000000000046");
    var from = (IShellFolder)Marshal.GetObjectForIUnknown(folder);
    Marshal.ThrowExceptionForHR(from.GetUIObjectOf(IntPtr.Zero, 1, new[] { last }, ref menu2, IntPtr.Zero, out found));
    var asked = (IContextMenu2)Marshal.GetObjectForIUnknown(found);
    var menu = CreatePopupMenu();
    Marshal.ThrowExceptionForHR(asked.QueryContextMenu(menu, 0, 1, 0x7fff, 0) & unchecked((int)0x80000000));
    var all = new List<string>();
    for (var i = 0; i < GetMenuItemCount(menu); i++) {
      var name = Name(menu, i);
      if (name.Length > 0) all.Add(name);
      var below = GetSubMenu(menu, i);
      if (below == IntPtr.Zero) continue;
      asked.HandleMenuMsg(0x117, below, (IntPtr)i); // It is filled when it opens
      for (var k = 0; k < GetMenuItemCount(below); k++) all.Add("> " + Name(below, k));
    }
    return all;
  }
}
'@
[Explorer]::Menu($Path)
