# Milestone report: M01-DESIGN, revision M01-R2

Final status: **PENDING_USER_APPROVAL**. Nothing was implemented, pushed or deployed for this revision. The approved M01-R1 stays in Git at `da8097b`.

1. **Classification.** EXISTING + REA.
2. **Reason for R2.** The owner wants an individual server without any Nextcloud connection, several clients syncing to it, and the gaps of an audit of R1 closed.
3. **Codebase.** Three states, described separately from the proposal: v0.1.0, the M02 branch, and a paused prototype of the own server. See [CODEBASE-AUDIT.md](../00-discovery/CODEBASE-AUDIT.md).
4. **Reference.** 12 files inventoried, none executed. No media, so visual comparison is BLOCKED.
5. **Architecture.** One server for accounts and files; ADR-017 to 020 are proposed.
6. **Features.** 84: 3 implemented, 8 as prototype, 13 partial, 5 contract only, 55 planned. Three are proposals beyond the brief.
7. **Flowcharts.** 30 flows. Five overview files, 17 single diagrams, 8 journey files, with Mermaid versions.
8. **Screens.** 265: web 82, Windows 18, Linux 18, Android 50, iPhone 50, Android tablet 24, iPad 23. Plus 17 shared states.
9. **Modules.** All 23 named by the owner are covered: folder sync on the desktop, the others on the web. Phones and tablets have the work modules. Desktop opens them in the web app, which is decision 6.
10. **Design system.** 28 colours, 11 sizes, 8 text styles, 37 component sets, 114 icons. Unchanged from R1.
11. **Native files.** 54 FigCraft files. Main file: `6DAiNAS-CLOUD-MASTER-DESIGN.figcraft`. Separate files for each platform's wireframes, design and prototype.
12. **Prototypes.** 2126 links, 1107 clicked in a browser, none wrong. They are clickable pictures without typing.
13. **Checks.** 34 of 34 automated checks PASS. The files were not opened in the FigCraft desktop app.
14. **Review.** Independent: 4 blockers, 17 major, 17 minor. All accepted and changed. A second look gave 18 smaller points, also changed but not reviewed again, see [DESIGN-ISSUES.md](DESIGN-ISSUES.md).
15. **Plan.** Existing work is mapped to keep, adopt, move or remove in [IMPLEMENTATION-PLAN.md](../07-implementation-plan/IMPLEMENTATION-PLAN.md). Backup moves to M03, before real files.
16. **GitHub.** No write access (BLOCKED). The local backlog replaces issues.
17. **Not tested.** Built screens, screen readers, real devices, usability, performance.
18. **Decisions.** Eight for this revision, in [DESIGN-APPROVAL.md](../DESIGN-APPROVAL.md).
19. **Location.** `design/`, branch `milestone/01-design-r2`, local only.
20. **Next.** After approval, M02 by a separate instruction.
