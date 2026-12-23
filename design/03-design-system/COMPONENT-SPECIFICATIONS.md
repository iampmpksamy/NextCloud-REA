# Component specifications

The editable components are in `COMPONENT-LIBRARY.figcraft`; tokens are in [DESIGN-TOKENS.json](DESIGN-TOKENS.json). Components use meaning-based tokens, so light and dark need no separate variants.

## Behaviour that applies to all

| Topic | Rule |
|---|---|
| Focus | 2 px ring in `accent/ring`, never removed |
| Targets | 24 px or more on web and desktop, 44 pt on iOS, 48 dp on Android |
| Colour | Never the only signal; an icon or word goes with it |
| Motion | 150 ms change of screen; none when reduced motion is on |
| Disabled | Stays readable and says why nearby |
| Loading | Skeleton after 300 ms; the layout does not jump |

## Keyboard and screen reader

| Component | Keyboard | Announced as |
|---|---|---|
| Button, IconButton | Enter, Space | Button, with a name even when only an icon shows |
| Input, Textarea | Tab | Label, then hint or error through `aria-describedby` |
| Select | Arrows, type to find, Escape | Combobox |
| Checkbox, Toggle | Space | Checkbox or switch with its state |
| Radio, Segment | Arrows within the group | Radio group |
| Tab | Arrows, Home, End | Tab list |
| MenuItem | Arrows, Escape returns focus | Menu |
| FileRow | Arrows, Space selects, Enter opens | Grid row with name, type, size |
| Dialog | Focus stays inside, Escape closes, focus returns | Dialog with its title |
| Alert | none | `status`; `alert` for errors |
| Toast | Focusable action, pauses on focus | `status` |
| Bubble | none | Sender, time, text; new messages as a polite log |
| Citation | Enter opens the passage | Link with file and page |

A touch or keyboard alternative exists for every drag: Move dialog for files, "Move to" for cards, a time field for events.

## Variants and use

Zero in the last column means the component is in the library but no screen uses the instance yet: dialogs, progress bars, empty states and skeletons on screens are drawn from basic layers with the same tokens. See DI-05 in [DESIGN-ISSUES.md](../08-design-qa/DESIGN-ISSUES.md).

<!-- usage:start -->
| Component | Variants | Screens using it |
|---|---|---|
| Alert | accent, success, warning, danger | 68 |
| AppCard | one | 2 |
| Avatar | 24, 32, 40, 72 | 107 |
| Badge | neutral, accent, success, warning, danger | 84 |
| Bubble | Them, Me | 18 |
| Button | Primary/md, Primary/md/icon, Primary/sm, Primary/sm/icon, Primary/lg, Primary/lg/icon, Secondary/md, Secondary/md/icon, Secondary/sm, Secondary/sm/icon, Secondary/lg, Secondary/lg/icon, Ghost/md, Ghost/md/icon, Ghost/sm, Ghost/sm/icon, Ghost/lg, Ghost/lg/icon, Danger/md, Danger/md/icon, Danger/sm, Danger/sm/icon, Danger/lg, Danger/lg/icon, Primary/md/Hover, Primary/md/Focus, Primary/md/Disabled | 176 |
| Checkbox | Off, On, Mixed | 27 |
| Citation | one | 10 |
| Crumb | Link, Current | 16 |
| Dialog | Default, Destructive | 0 |
| EmptyState | one | 0 |
| Event | accent, success, warning, danger | 2 |
| FileCard | Default, Selected | 1 |
| FileHeader | one | 12 |
| FileRow | Default, Hover, Selected | 12 |
| IconButton | Ghost, Outline, Primary, Touch, Danger | 199 |
| Input | Default, Focus, Error, Disabled | 31 |
| ListItem | Menu, Chevron, Value, On, Off, Unread, None | 86 |
| MenuItem | Default, Hover, Danger | 4 |
| NavItem | Default, Hover, Active | 100 |
| Pagination | one | 2 |
| Progress | 0, 25, 60, 100 | 0 |
| Radio | Off, On | 20 |
| Search | md, lg | 84 |
| Segment | Default, Active | 26 |
| Select | one | 17 |
| SettingRow | On, Off, Button, Value | 13 |
| Skeleton | Row, Card | 0 |
| Stat | one | 6 |
| Step | Done, Current, Todo | 1 |
| Tab | Default, Active | 5 |
| TabItem | Default, Active | 40 |
| Textarea | one | 1 |
| Toast | one | 0 |
| Toggle | Off, On | 6 |
| Tooltip | one | 0 |
| Transfer | Active, Paused, Done, Failed | 7 |
<!-- usage:end -->
